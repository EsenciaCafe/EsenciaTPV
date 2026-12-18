import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createTpvBridge} from '../integrations/club/server/service.mjs';
import {cashierPermissions,provisionEmployee} from '../integrations/club/server/auth.mjs';

test('private directory: PIN, masked search, verified Club links, stale changes and no point awards',async()=>{
  const db=new PGlite(), sent=[];
  const sql=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
  try {
    await db.exec(`create role anon;create role authenticated;
      create table staff_profiles(id text primary key,display_name text,role text,pin_code text,active boolean);
      insert into staff_profiles values('a','Prueba','manager','5678',true);
      create table sales(id text primary key);create table fiscal_documents(id text primary key);`);
    for(const path of ['integrations/club/server/outbox.sql','integrations/club/server/tpv-schema.sql',
      'supabase/migrations/20261116072723_customer_invoices.sql','supabase/migrations/20261218143136_invoice_customer_directory.sql'])await db.exec(await sql(path));
    await db.exec('create table tpv_bridge_private.login_limit(id boolean primary key,attempts integer default 0,window_start timestamptz default now());insert into tpv_bridge_private.login_limit(id) values(true);');
    await provisionEmployee(db,'a',cashierPermissions);
    const add=async(n,taxId,name)=>{
      const id=randomUUID(),key=String(n),hash=key.repeat(64);
      const customer={taxId,name,address:'Calle privada 1',city:'Telde',province:'Las Palmas',postalCode:'35200',country:'ES'};
      await db.query('insert into sales values ($1)',[key]);
      await db.query('insert into fiscal_documents values ($1)',[key]);
      await db.query(`insert into tpv_bridge_private.customer_invoices(id,sale_id,original_document_id,series,number,hash,document)
        values ($1,$2,$2,'F2026',$3,$4,$5)`,[id,key,n,hash,JSON.stringify({documentType:'replacement_invoice',saleId:key,hash,customer})]);
      return id;
    };
    const first=await add(1,'12345678Z','Nombre antiguo'),second=await add(2,'B12345674','Otra empresa');
    const invoiceId=await add(3,'12345678Z','Café García');
    const qr='esencia-club:v1:'+randomUUID(),member={id:randomUUID(),name:'Socio de prueba',balance:0};
    const bridge=createTpvBridge({db,sourceProject:'test',send:async raw=>{
      const e=JSON.parse(raw);sent.push(e);
      return {status:200,body:{operation_id:e.operation_id,state:'applied',result:member}};
    }});
    const session=await bridge.call({p_action:'login',p_payload:{pin:'5678',staffId:'a'}});
    const call=(action,args)=>bridge.call({p_device:session.device,p_session:session.token,p_action:'invoice_customer_'+action,p_payload:{_expectedActor:session.actorId,...args}});
    for (const query of ['cafe','GARCÍA','12.345.678-z']) {
      const result=await call('search',{query});
      assert.deepEqual(result.customers,[{name:'Café García',taxSuffix:'678Z',city:'Telde',invoiceId,qrLinkId:null}]);
    }
    assert.deepEqual((await call('search',{query:'antiguo'})).customers,[]);
    await assert.rejects(call('search',{query:'%%'}),/dos caracteres/);
    await assert.rejects(call('search',{qr:'otro'}),/QR/);
    await assert.rejects(call('get',{invoiceId,_expectedActor:'other'}),/empleado/);
    assert.equal((await call('get',{invoiceId:first})).invoiceId,invoiceId);
    const link={invoiceId,qr,expectedMemberId:member.id};
    await db.exec("update staff_profiles set role='staff'");
    await assert.rejects(call('link',link),/encargado/);
    assert.equal(sent.length,0);
    await db.exec("update staff_profiles set role='manager'");
    await assert.rejects(call('link',{...link,expectedMemberId:randomUUID()}),/socio/);
    await assert.rejects(call('link',{...link,invoiceId:first}),/cambiado/);
    const linked=await call('link',link);
    assert.equal(linked.club.name,member.name);
    assert.deepEqual(await call('link',link),linked);
    const match=(await call('search',{qr})).customers[0];
    assert.equal(match.invoiceId,invoiceId);
    assert.equal(match.qrLinkId,linked.club.linkId);
    assert.deepEqual(await call('get',match),linked);
    await assert.rejects(call('link',{...link,invoiceId:second}),/otro vínculo/);
    const unlink={invoiceId,linkId:linked.club.linkId};
    assert.equal((await call('unlink',unlink)).club,null);
    await assert.rejects(call('get',match),/vínculo/);
    assert.deepEqual((await call('search',{qr})).customers,[]);
    const relinked=await call('link',link);
    await assert.rejects(call('unlink',unlink),/cambiado/);
    assert.deepEqual(await call('get',{invoiceId}),relinked);
    assert.ok(sent.every(e=>e.action==='member.lookup'&&JSON.stringify(e.payload)===JSON.stringify({qr})));
    await db.exec("update tpv_bridge_private.employees set permissions=array['lookup','invoice_get']");
    await assert.rejects(call('search',{query:'Garcia'}),/permiso/);
    await db.exec('grant usage on schema tpv_bridge_private to anon,authenticated');
    for (const role of ['anon','authenticated']) {
      await db.exec('set role '+role);
      for (const table of ['invoice_customer_directory','invoice_customer_links'])
        await assert.rejects(db.query('select * from tpv_bridge_private.'+table),/permission denied/);
      await db.exec('reset role');
    }
  }finally{await db.close();}
});
