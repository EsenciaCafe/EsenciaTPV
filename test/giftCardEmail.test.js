import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { giftMailOperation } from '../supabase/functions/gift-card-email/delivery.mjs';
import { GIFT_SENDER, giftCardMessage } from '../src/giftCardEmail.js';

test('correo de una tarjeta cobrada: permisos, envío, consulta y reenvío explícito', async () => {
  const db = await PGlite.create();
  const code = 'ES-0123-4567-89AB-CDEF-0123', cardId = crypto.randomUUID();
  const staff = { employeeId: 'ana', role: 'cashier' }, admin = { ...staff, role: 'admin' };
  const to = 'cliente@example.test';
  const request = { action:'send', code, orderId:'TX-test', to, requestId:crypto.randomUUID() };
  const messages = [];
  let fault;
  const mailer = {
    verify: async pass => assert.equal(pass,'abcdefghijklmnop'),
    send: async data => { if (fault) throw fault; messages.push(data); }
  };
  const run = (input,who=staff) => giftMailOperation(db,who,input,mailer);
  try {
    await db.exec(`create role anon; create role authenticated; create schema tpv_bridge_private; create schema vault;
      create table vault.secrets(id uuid default gen_random_uuid(),name text,secret text);
      create view vault.decrypted_secrets as select name,secret as decrypted_secret from vault.secrets;
      create function vault.create_secret(text,text) returns void language sql as $$insert into vault.secrets(name,secret) values ($2,$1)$$;
      create table tpv_bridge_private.pos_gift_card_issues(id uuid primary key,cents int,order_id text);
      create table tpv_bridge_private.pos_gift_cards(id uuid primary key,code text,staff_id text,balance int);`);
    const migration = new URL('../supabase/migrations/20261226211701_pos_gift_card_email.sql', import.meta.url);
    await db.exec(await readFile(migration, 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261226215728_pos_gift_card_voids.sql', import.meta.url), 'utf8'));
    await db.query("insert into tpv_bridge_private.pos_gift_card_issues values ($1,2500,'TX-test')",[cardId]);
    await db.query("insert into tpv_bridge_private.pos_gift_cards values ($1,$2,'ana',1700)",[cardId,code]);
    await assert.rejects(run(request),/Falta conectar/);
    await assert.rejects(run({action:'configure',password:'abcdefghijklmnop'}),/administrador/);
    assert.deepEqual(await run({action:'status'},admin),{connected:false});
    await assert.rejects(run({action:'configure',password:'xxxxxxxxxxxxxxxx'},admin),/conectar con Gmail/);
    await run({action:'configure',password:'abcd efgh ijkl mnop'},admin);
    assert.deepEqual(await run({action:'status'},admin),{connected:true});
    await assert.rejects(run({...request,to:'test@example.test\r\nBcc: spam@example.test'}),/destinatario/);
    await assert.rejects(run({...request,orderId:'otra venta'}),/PIN/);
    await assert.rejects(run(request,{employeeId:'otra',role:'cashier'}),/PIN/);
    const [a,b] = await Promise.all([run(request),run({...request,requestId:crypto.randomUUID()})]);
    assert.equal(messages.length,1);
    const sent = await run(request);
    assert.equal(sent.state,'sent');
    assert.equal(a.attemptId,b.attemptId);
    const msg = giftCardMessage(messages[0].card);
    assert.equal(messages[0].to,to);
    assert.equal(GIFT_SENDER,'esenciacafe.galletas@gmail.com');
    assert.ok(msg.text.includes(code) && msg.text.includes('25,00') && msg.html.includes('cid:tarjeta-regalo'));
    await run({...request,requestId:crypto.randomUUID(),repeatOf:sent.attemptId});
    assert.equal(messages.length,2);
    const another = {...request,to:'otra@example.test',requestId:crypto.randomUUID()};
    fault = Error('resultado desconocido');
    assert.equal((await run(another)).state,'unknown');
    fault = null;
    assert.equal((await run({...another,requestId:crypto.randomUUID()})).state,'unknown');
    assert.equal(messages.length,2);
    fault = Object.assign(Error(),{definiteFailure:true});
    const failed = {...request,to:'tres@example.test',requestId:crypto.randomUUID()};
    assert.equal((await run(failed)).state,'failed');
    fault = null;
    assert.equal((await run({...failed,requestId:crypto.randomUUID()})).state,'sent');
    assert.equal((await db.query('select balance from tpv_bridge_private.pos_gift_cards')).rows[0].balance,1700);
    await db.query("insert into tpv_bridge_private.pos_gift_card_voids(card_id,voided_cents,staff_id,terminal_id,reason) values ($1,1700,'ana','barra','test')",[cardId]);
    await assert.rejects(run({...request,requestId:crypto.randomUUID()},admin),/anulada/);
  } finally { await db.close(); }
});
