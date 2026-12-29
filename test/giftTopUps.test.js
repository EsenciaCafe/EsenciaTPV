import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {giftCardOperation} from '../supabase/functions/pos-gift-cards/cards.mjs';
import {giftMovements,openGift} from '../supabase/functions/gift-card-email/delivery.mjs';

async function setup(db) {
  await db.exec(`create role anon; create role authenticated; create schema tpv_bridge_private;
    create table sales(id text primary key, type text, parent_sale_id text, staff_id text, total_amount numeric, payload jsonb);
    create table fiscal_documents(sale_id text unique references sales(id), fiscal_number text, created_at timestamptz default clock_timestamp());
    create table menu_items(id text primary key,name text,price numeric);
    create table staff_profiles(id text primary key,display_name text);
    insert into staff_profiles values ('ada','Ada'),('bea','Bea');`);
  for (const migration of [
    '20261226180758_pos_gift_cards','20261226181133_private_gift_issue_reports','20261226183903_pos_gift_article_checkout',
    '20261226211701_pos_gift_card_email','20261226215728_pos_gift_card_voids','20261226220651_gift_card_email_recipient',
    '20261226223009_gift_card_designs','20261227002109_gift_card_menu_collection','20261229102506_pos_gift_card_topups'
  ]) await db.exec(await readFile(new URL('../supabase/migrations/' + migration + '.sql',import.meta.url),'utf8'));
}

test('recarga en caja, historial y enlace de la tarjeta original', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await setup(db);
  const staff = {employeeId:'ada',terminalId:'caja',role:'admin'};
  const run = (input,who=staff) => giftCardOperation(db,who,input);
  const cardId = crypto.randomUUID(), view = crypto.randomUUID();
  const {code} = await run({action:'issue',requestId:cardId,cents:1500,tender:'Efectivo'});
  const details = () => run({action:'card_details',cardId});
  const customer = () => giftMovements(db,view);
  const report = () => run({action:'report',from:new Date(Date.now()-86400000),to:new Date(Date.now()+86400000)});
  const top = {action:'top_up',cardId,requestId:crypto.randomUUID(),cents:1005,tender:'BBVA',expectedBalance:0,expectedVersion:2};
  await db.query(`insert into tpv_bridge_private.gift_card_email_attempts(id,card_id,recipient_key,staff_id,state,design,view_token)
    values(gen_random_uuid(),$1,'demo','ada','sent','pancakes',$2)`,[cardId,view]);
  const redeem = async (cents,ticket) => {
    const saleId = 'TX-' + crypto.randomUUID();
    const {activityId} = await run({action:'authorize',saleId,code,cents});
    const payload = {items:[{ticketItemId:saleId}],payments:[{provider:'Esencia',method:'Tarjeta Regalo',externalRef:activityId,amount:cents/100}]};
    await db.query("insert into sales values ($1,'sale',null,'ada',$2,$3)", [saleId,cents/100,JSON.stringify(payload)]);
    await db.query('insert into fiscal_documents(sale_id,fiscal_number) values ($1,$2)', [saleId,ticket]);
  };
  await t.test('el historial de cliente solo admite enlaces válidos de la propia tarjeta',async () => {
    const failed=crypto.randomUUID();
    await db.query(`insert into tpv_bridge_private.gift_card_email_attempts(id,card_id,recipient_key,staff_id,state,design,view_token)
      values(gen_random_uuid(),$1,'otro','ada','failed','pancakes',$2)`,[cardId,failed]);
    for (const invalid of [code,cardId,failed,crypto.randomUUID(),null,'',{},[view]]) {
      await assert.rejects(giftMovements(db,invalid),/enlace/);
    }
    // Summer time in the Canaries crosses midnight here.
    await db.query("update tpv_bridge_private.pos_gift_card_issues set created_at='2025-07-12T23:15:00Z' where id=$1",[cardId]);
    assert.deepEqual(await customer(),{state:'active',balance:1500,movements:[
      {kind:'issue',cents:1500,balanceAfter:1500,day:'2025-07-13'}
    ]});
    await db.query('update tpv_bridge_private.pos_gift_card_issues set created_at=clock_timestamp() where id=$1',[cardId]);
    await run({action:'authorize',saleId:'TX-'+crypto.randomUUID(),code,cents:100});
    assert.equal((await customer()).movements.length,1);
    assert.equal((await customer()).balance,1500);
  });
  await t.test('el servidor exige sesión de administrador y cobro válido',async () => {
    for (const role of ['staff','manager',undefined]) {
      for (const action of ['top_up','card_details']) {
        await assert.rejects(run({...top,action,role:'admin'}, {...staff,role}), /administrador/);
      }
    }
    await assert.rejects(run({action:'card_details',cardId:'otro'}), /seleccionar/);
    await assert.rejects(run({action:'card_details',cardId:crypto.randomUUID()}), /encontrada/);
    for (const change of [{cents:0},{cents:-1},{cents:1.55},{cents:'100'},{cents:2147483648},
      {cents:2147483647,expectedBalance:1},{expectedVersion:0},{expectedBalance:-1},{tender:'Invitación'},
      {tender:'Tarjeta Regalo'},{requestId:null},{cardId:null}]) {
      await assert.rejects(run({...top,...change}),/importe/);
    }
    await assert.rejects(run(top), /ha cambiado/);
    assert.equal((await details()).balance,1500);
    assert.equal((await report()).length,1);
  });
  await t.test('tarjeta agotada, reintento simultáneo y acceso con el mismo código y enlace', async () => {
    await redeem(1500,'F-01');
    assert.deepEqual(await openGift(db,view),{state:'spent'});
    const spent = await customer();
    assert.equal(spent.state,'spent');
    assert.equal(spent.balance,0);
    assert.deepEqual(spent.movements.map(m=>m.cents),[-1500,1500]);
    const [a,b] = await Promise.all([run(top),run(top)]);
    assert.equal(a.payment.id,b.payment.id);
    assert.deepEqual([a.alreadyApplied,b.alreadyApplied].sort(),[false,true]);
    assert.equal((await run({action:'lookup',code})).giftCard.balance,10.05);
    const opened = await openGift(db,view);
    assert.equal(opened.code,code);
    assert.equal(opened.balance,1005);
    assert.equal(opened.design,'pancakes');
    assert.equal((await run({action:'list_cards',filter:'spent'})).count,0);
    assert.equal((await run({action:'list_cards',filter:'available'})).outstanding,1005);
    assert.equal((await report()).length,2);
    for (const change of [{cents:200},{tender:'SumUp'},{expectedBalance:5},{expectedVersion:1},{cardId:crypto.randomUUID()}]) {
      await assert.rejects(run({...top,...change}), /otros datos/);
    }
    await assert.rejects(run(top,{...staff,terminalId:'otra'}), /otros datos/);
    await assert.rejects(run(top,{...staff,employeeId:'bea'}), /otros datos/);
    for (const privateValue of [view,code,top.requestId]) assert.ok(!JSON.stringify(a).includes(privateValue));
  });
  await t.test('dos cajas, mismo saldo tras otro canje y reintento tardío', async () => {
    const second = {...top,requestId:crypto.randomUUID(),expectedBalance:1005,expectedVersion:3,cents:500,tender:'Efectivo'};
    const parallel = await Promise.allSettled([run(second),run({...second,requestId:crypto.randomUUID()},{...staff,employeeId:'bea'})]);
    assert.equal(parallel.filter(r=>r.status==='fulfilled').length,1);
    assert.match(parallel.find(r=>r.status==='rejected').reason.message,/ha cambiado/);
    await redeem(500,'F-02');
    await assert.rejects(run({...second,requestId:crypto.randomUUID()}),/ha cambiado/);
    assert.equal((await run(top)).card.balance,1005);
    const card = await details();
    assert.deepEqual(card.movements.map(m=>[m.kind,m.cents,m.balanceAfter]),[
      ['redemption',-500,1005],['top_up',500,1505],['top_up',1005,1005],['redemption',-1500,0],['issue',1500,1500]
    ]);
    assert.equal(card.cents,1500);
    assert.equal(card.movements[0].ticket,'F-02');
    assert.equal(card.movements[2].staff,'Ada');
    const visible = await customer();
    assert.deepEqual(Object.keys(visible).sort(),['balance','movements','state']);
    assert.equal(visible.balance,card.balance);
    assert.deepEqual(visible.movements.map(m=>[m.kind,m.cents,m.balanceAfter]),
      card.movements.map(m=>[m.kind,m.cents,m.balanceAfter]));
    for (const movement of visible.movements) {
      assert.deepEqual(Object.keys(movement).sort(),['balanceAfter','cents','day','kind']);
      assert.match(movement.day,/^\d{4}-\d\d-\d\d$/);
    }
    assert.doesNotMatch(JSON.stringify(visible),/F-0|BBVA|Efectivo|SumUp|Ada|Bea|terminal|staff|recipient|ticket|token/);
    const rows = (await report()).filter(r=>r.is_topup);
    assert.deepEqual(rows.map(r=>[r.cents,r.tender,r.order_id]),[[1005,'BBVA',null],[500,'Efectivo',null]]);
    assert.ok(rows.every(r=>!r.card_id && !r.request_id));
  });
  await t.test('si el saldo no se puede actualizar tampoco hay cobro en el cierre', async () => {
    await db.exec(`alter table tpv_bridge_private.pos_gift_cards add constraint simulation check(balance<=1100)`);
    await assert.rejects(run({...top,requestId:crypto.randomUUID(),expectedVersion:5,expectedBalance:1005}),/simulation/);
    await db.exec('alter table tpv_bridge_private.pos_gift_cards drop constraint simulation');
    assert.equal((await report()).length,3);
    assert.equal((await details()).balance,1005);
  });
  await t.test('anular bloquea la recarga y no borra cobros ni reactiva copias antiguas',async () => {
    const anotherId=crypto.randomUUID(), anotherView=crypto.randomUUID();
    await run({action:'issue',requestId:anotherId,cents:3500,tender:'Efectivo'});
    await db.query(`insert into tpv_bridge_private.gift_card_email_attempts(id,card_id,recipient_key,staff_id,state,design,view_token)
      values(gen_random_uuid(),$1,'demo','ada','sent','negra',$2)`,[anotherId,anotherView]);
    const isolated=await giftMovements(db,anotherView);
    assert.equal(isolated.balance,3500);
    assert.deepEqual(isolated.movements.map(m=>m.cents),[3500]);
    assert.equal((await customer()).movements.length,5);
    const paymentsBeforeVoid=(await report()).length;
    await run({action:'void_test',cardId,last4:code.slice(-4),expectedBalance:1005});
    await assert.rejects(run({...top,requestId:crypto.randomUUID(),expectedVersion:6}),/anulada/);
    assert.equal((await run(top)).card.balance,0);
    assert.deepEqual(await openGift(db,view),{state:'voided'});
    assert.deepEqual(await customer(),{state:'voided'});
    assert.deepEqual(await giftMovements(db,anotherView),isolated);
    assert.equal((await details()).movements[0].kind,'void');
    assert.equal((await report()).length,paymentsBeforeVoid);
    for (const role of ['anon','authenticated']) {
      await db.exec('set role ' + role);
      await assert.rejects(db.query('select * from tpv_bridge_private.pos_gift_card_topups'), /permission/);
      await db.exec('reset role');
    }
  });
});
