import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { giftCardOperation } from '../supabase/functions/pos-gift-cards/cards.mjs';
import { normalizeGiftCode } from '../src/posGiftCards.js';

test('emisión única y canje atómico con el documento fiscal, también con dos cajas', async () => {
  const db = new PGlite();
  const staff = { employeeId: 'ana', terminalId: 'barra' };
  const issue = { action: 'issue', requestId: crypto.randomUUID(), cents: 2500, tender: 'SumUp' };
  const call = input => giftCardOperation(db, staff, input);
  try {
    await db.exec(`create role anon; create role authenticated; create schema tpv_bridge_private;
      create table sales(id text primary key, type text, parent_sale_id text, staff_id text, total_amount numeric, payload jsonb);
      create table fiscal_documents(sale_id text unique references sales(id));`);
    await db.exec(await readFile(new URL('../supabase/migrations/20261226180758_pos_gift_cards.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261226181133_private_gift_issue_reports.sql', import.meta.url), 'utf8'));
    const card = await call(issue);
    assert.equal((await call(issue)).code, card.code);
    assert.equal(normalizeGiftCode(card.code.toLowerCase().replaceAll('-', ' ')), card.code);
    assert.equal(normalizeGiftCode('sqgc://1234-5678'), '12345678');
    await assert.rejects(call({ ...issue, cents: 1000 }), /otros datos/);
    await assert.rejects(call({ ...issue, cents: 0 }), /importe/);
    await assert.rejects(giftCardOperation(db, { ...staff, terminalId: 'otra' }, issue), /otros datos/);
    const report = await call({action:'report',from:new Date(Date.now()-86400000),to:new Date(Date.now()+86400000)});
    assert.equal(report.length,1);
    assert.equal(report[0].tender, 'SumUp');
    assert.equal(report[0].cents, 2500);
    const balance = async () => (await call({ action: 'lookup', code: card.code })).giftCard.balance;
    async function prepare(amount, saleId) {
      const request = { action: 'authorize', code: card.code, cents: amount * 100, saleId };
      const claim = await call(request);
      assert.equal((await call(request)).activityId, claim.activityId);
      return { method: 'Tarjeta Regalo', provider: 'Esencia', amount, externalRef: claim.activityId };
    }
    async function sell(id, lineId, payment, fail = false) {
      await db.transaction(async tx => {
        await tx.query("insert into sales values ($1,'sale',null,'ana',$2,$3)", [id, payment.amount, JSON.stringify({
          items: [{ ticketItemId: lineId }], payments: [payment] })]);
        await tx.query('insert into fiscal_documents values ($1)', [id]);
        if (fail) throw Error('fallo fiscal');
      });
    }
    const saleA = 'TX-' + crypto.randomUUID(), saleB = 'TX-' + crypto.randomUUID();
    const a = await prepare(15, saleA), b = await prepare(12, saleB);
    assert.equal(await balance(), 25);
    await assert.rejects(sell(saleA, 'linea-1', a, true), /fallo fiscal/);
    assert.equal(await balance(), 25);
    await sell(saleA, 'linea-1', a);
    await db.query('insert into fiscal_documents values ($1) on conflict do nothing', [saleA]);
    assert.equal(await balance(), 10);
    await assert.rejects(sell(saleB, 'linea-2', b), /saldo/);
    const next = await prepare(10, saleB);
    await assert.rejects(sell(saleB, 'linea-1', next), /unique/);
    await assert.rejects(sell(saleB, 'linea-2', { ...next, amount: 1 }), /autorización/);
    await sell(saleB, 'linea-2', next);
    assert.equal(await balance(), 0);
    await db.exec('set role anon');
    await assert.rejects(db.query('select * from tpv_bridge_private.pos_gift_card_issues'), /permission/);
    await assert.rejects(db.query('select code from tpv_bridge_private.pos_gift_cards'), /permission/);
  } finally { await db.close(); }
});
