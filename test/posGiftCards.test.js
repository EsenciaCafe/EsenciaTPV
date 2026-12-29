import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { giftCardOperation } from '../supabase/functions/pos-gift-cards/cards.mjs';
import { normalizeGiftCode } from '../src/posGiftCards.js';
import { finalizeGiftOrder } from '../integrations/club/server/gift-checkout.mjs';
import { GIFT_ARTICLE_ID } from '../src/giftArticle.js';

test('emisión única y canje atómico con el documento fiscal, también con dos cajas', async () => {
  const db = new PGlite();
  const staff = { employeeId: 'ana', terminalId: 'barra' };
  const issue = { action: 'issue', requestId: crypto.randomUUID(), cents: 2500, tender: 'SumUp' };
  const call = input => giftCardOperation(db, staff, input);
  try {
    await db.exec(`create role anon; create role authenticated; create schema tpv_bridge_private;
      create table sales(id text primary key, type text, parent_sale_id text, staff_id text, total_amount numeric, payload jsonb);
      create table fiscal_documents(sale_id text unique references sales(id), fiscal_number text default 'F-123',
        created_at timestamptz not null default clock_timestamp());
      create table staff_profiles(id text primary key,display_name text);
      insert into staff_profiles values ('ana','Ana'),('responsable','Joel');
      create table menu_items(id text primary key,name text,price numeric);`);
    await db.exec(await readFile(new URL('../supabase/migrations/20261226180758_pos_gift_cards.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261226181133_private_gift_issue_reports.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261226183903_pos_gift_article_checkout.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261226211701_pos_gift_card_email.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261226215728_pos_gift_card_voids.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261226220651_gift_card_email_recipient.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261226223009_gift_card_designs.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/20261229102506_pos_gift_card_topups.sql', import.meta.url), 'utf8'));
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

    const gift = { id: GIFT_ARTICLE_ID, ticketItemId: 'regalo-a', qty: 2, price: 10, total: 20, grossTotal: 20 };
    const coffee = { id: 'cafe', ticketItemId: 'bebida-b', qty: 1, price: 3, total: 3, grossTotal: 3 };
    const order = { id: 'TX-' + crypto.randomUUID(), total: 23, totalCharged: 24, tipAmount: 1, items: [gift, coffee],
      payments: [{ method:'Efectivo',amount:12,saleAmount:12 },{ method:'Tarjeta',saleAmount:11,amount:12,tipAmount:1 }] };
    const run = (input, finish) => finalizeGiftOrder(db,staff,input,JSON.stringify(input),finish);
    await assert.rejects(run(order, async () => { throw Error('fallo fiscal'); }), /fallo fiscal/);
    const readCards = () => call({ action:'sale_cards', orderId:order.id });
    await assert.rejects(readCards(), /PIN/);
    let fiscalCalls = 0;
    const finalize = async (tx, retail) => {
      fiscalCalls++;
      assert.deepEqual(retail.items,[coffee]);
      assert.equal(retail.total, 3);
      assert.equal(retail.totalCharged, 4);
      assert.deepEqual(retail.payments,[{ method:'Tarjeta',saleAmount:3,amount:4,tipAmount:1 }]);
      await tx.query("insert into sales values ($1,'sale',null,'ana',3,$2)",[retail.id,JSON.stringify(retail)]);
      return { fiscal_number:'PRUEBA' };
    };
    const result = await run(order, finalize);
    assert.deepEqual(result.funding.map(p => [p.tender,p.cents]),[['Efectivo',1200],['BBVA',800]]);
    assert.equal((await run(order,finalize)).orderId, order.id);
    assert.equal(fiscalCalls,1);
    const issued = await readCards();
    assert.equal(issued.length,2);
    assert.notEqual(issued[0].code,issued[1].code);
    assert.equal((await call({action:'lookup',code:issued[0].code})).giftCard.balance,10);
    await assert.rejects(giftCardOperation(db,{employeeId:'otro'},{action:'sale_cards',orderId:order.id}), /PIN/);
    await assert.rejects(run({...order,id:'TX-'+crypto.randomUUID()},finalize), /unique/);
    await assert.rejects(db.query("insert into sales values ('antiguo','sale',null,'ana',23,$1)",[JSON.stringify(order)]), /Actualiza/);
    const solo = {...order,id:'TX-'+crypto.randomUUID(),items:[{...gift,ticketItemId:'regalo-solo'}],total:20,totalCharged:21,
      payments:[{method:'Tarjeta',saleAmount:20,amount:21,tipAmount:1}]};
    const onlyGift = await run(solo, () => {throw Error('venta de consumo inesperada');});
    assert.equal(onlyGift.retail,null);
    assert.equal(onlyGift.funding[0].tip_cents,100);
    const movementReport = await call({action:'report',from:new Date(Date.now()-86400000),to:new Date(Date.now()+86400000)});
    assert.equal(movementReport.reduce((sum,m)=>sum+m.cents,0),6500);

    const admin = { ...staff, role: 'admin' };
    const invitation = {
      id:'TX-'+crypto.randomUUID(), total:0, totalCharged:0, payments:[], paymentMethod:'Invitación',
      staff:admin, items:[{...gift,ticketItemId:'invitacion',discountPercent:100,discountAmount:20,total:0}]
    };
    const asAdmin = (input, finish) => finalizeGiftOrder(db,admin,input,JSON.stringify(input),finish);
    for (const role of ['staff','manager']) {
      await assert.rejects(finalizeGiftOrder(db,{...staff,role},invitation,'untrusted'), /administrador/);
    }
    const free = await asAdmin(invitation);
    assert.equal(free.retail,null);
    assert.equal(free.funding.length,0);
    assert.equal(free.invitation.value_cents,2000);
    assert.equal((await asAdmin(invitation)).invitation.id,free.invitation.id);
    const freeCards = await call({action:'sale_cards',orderId:invitation.id});
    assert.equal(freeCards.length,2);
    assert.notEqual(freeCards[0].code,freeCards[1].code);
    assert.equal((await call({action:'lookup',code:freeCards[1].code})).giftCard.balance,10);
    const payments = await db.query('select * from tpv_bridge_private.gift_order_payments where order_id=$1',[invitation.id]);
    assert.equal(payments.rows.length,0);

    const mixed = {
      id:'TX-'+crypto.randomUUID(), total:18.70, totalCharged:18.70,discountTotal:4.30,
      items:[{...gift,ticketItemId:'descuento',discountPercent:20,discountAmount:4,total:16},
        {...coffee,ticketItemId:'cafe-descuento',discountPercent:10,discountAmount:0.30,total:2.70}],
      payments:[{method:'Tarjeta',amount:18.70}]
    };
    await assert.rejects(run(mixed,finalize),/administrador/);
    for (const change of [{discountPercent:101},{discountPercent:-1},{discountPercent:25},{total:0},{discountAmount:0}]) {
      await assert.rejects(asAdmin({...mixed,items:[{...mixed.items[0],...change},mixed.items[1]]}),/descuento/);
    }
    const reduced = await asAdmin(mixed,async (tx,retail)=>{
      assert.equal(retail.items.length,1);
      assert.equal(retail.total,2.7);
      assert.equal(retail.discountTotal,0.30);
      assert.equal(retail.grossTotal,3);
      assert.equal(retail.payments[0].amount,2.70);
      return {fiscal_number:'SOLO-CAFE'};
    });
    assert.equal(reduced.funding[0].cents,1600);
    assert.equal(reduced.valueCents,2000);
    const reducedCards = await call({action:'sale_cards',orderId:mixed.id});
    assert.deepEqual(reducedCards.map(c=>c.cents),[1000,1000]);
    const withCoffee = {...invitation,id:'TX-'+crypto.randomUUID(),total:3,totalCharged:3,
      payments:[{method:'Efectivo',amount:3}],items:[{...invitation.items[0],ticketItemId:'invitacion-y-cafe'},coffee]};
    const coffeeOnly = await asAdmin(withCoffee,async (tx,retail)=>{
      assert.equal(retail.total,3);
      assert.equal(retail.discountTotal,0);
      assert.equal(retail.payments[0].amount,3);
      return {fiscal_number:'CAFE'};
    });
    assert.equal(coffeeOnly.funding.length,0);
    const history = await call({action:'report',from:new Date(Date.now()-86400000),to:new Date(Date.now()+86400000)});
    const logged = history.filter(m=>m.order_id===invitation.id);
    assert.equal(logged.length,1);
    assert.equal(logged[0].id,free.invitation.id);
    assert.equal(logged[0].tender,null);
    assert.equal(Number(logged[0].value_cents),2000);
    assert.equal(history.reduce((sum,m)=>sum+m.cents,0),8100);
    const otherStaff = await giftCardOperation(db,{employeeId:'otro',role:'manager'},
      {action:'report',from:new Date(Date.now()-86400000),to:new Date(Date.now()+86400000)});
    assert.ok(!otherStaff.some(row=>row.id === free.invitation.id));
    const rounded = {...invitation,id:'TX-'+crypto.randomUUID(),total:2.51,totalCharged:2.51,
      paymentMethod:'Efectivo',payments:[{method:'Efectivo',amount:2.51}],
      items:[{...gift,ticketItemId:'prueba-centimos',qty:1,price:5.03,grossTotal:5.03,discountPercent:50,discountAmount:2.52,total:2.51}]};
    const oddCents = await asAdmin(rounded);
    assert.equal(oddCents.funding[0].cents,251);
    assert.equal((await call({action:'sale_cards',orderId:rounded.id}))[0].cents,503);
    const manage = input => giftCardOperation(db, {...admin,employeeId:'responsable'}, input);
    const list = (options = {}) => manage({action:'list_cards',...options});
    const page = await list();
    assert.ok(!JSON.stringify(page).includes(freeCards[0].code));
    assert.equal(page.count,12);
    assert.equal(page.outstanding,10503);
    assert.equal((await list({filter:'spent'})).cards[0].id,issue.requestId);
    assert.equal((await list({filter:'invited'})).count,4);
    assert.equal((await list({search:reducedCards[0].code})).cards[0].discount,20);
    await assert.rejects(list({search:'%'}),/código/);
    await assert.rejects(list({page:-1}),/filtros/);
    const code = freeCards[0].code;
    const entry = (await list({search:code.toLowerCase()})).cards[0];
    assert.equal(entry.ending,code.slice(-9));
    const cancel = {action:'void_test',cardId:entry.id,last4:code.slice(-4),expectedBalance:1000};
    for (const role of ['cashier','manager']) {
      for (const input of [{action:'list_cards'},cancel]) {
        await assert.rejects(giftCardOperation(db,{...staff,role},{...input,role:'admin'}),/administrador/);
      }
    }
    await assert.rejects(manage({...cancel,last4:cancel.last4==='0000'?'ABCD':'0000'}),/coinciden/);
    await db.query("insert into tpv_bridge_private.gift_card_email_attempts(id,card_id,recipient_key,staff_id,state) values(gen_random_uuid(),$1,'prueba','ana','sending')",[entry.id]);
    await assert.rejects(manage(cancel),/enviando/);
    await db.exec("update tpv_bridge_private.gift_card_email_attempts set state='sent', recipient_email='Ana@example.test'");
    await db.query("insert into tpv_bridge_private.gift_card_email_attempts(id,card_id,recipient_key,staff_id,state,recipient_email) values(gen_random_uuid(),$1,'otro','ana','failed','otra@example.test')",[entry.id]);
    const addressBook = await list({search:'ana@EXAMPLE'});
    assert.equal(addressBook.count,1);
    assert.equal(addressBook.cards[0].id,entry.id);
    assert.deepEqual(addressBook.cards[0].deliveries.map(d=>[d.state,d.recipient]),[['failed','otra@example.test'],['sent','Ana@example.test']]);
    assert.ok(!JSON.stringify(addressBook).includes('recipient_key'));
    assert.ok(!JSON.stringify(addressBook).includes('view_token'));
    assert.ok(!(await call({action:'sale_cards',orderId:invitation.id})).some(c=>c.deliveries));
    assert.equal((await list({search:freeCards[1].code})).cards[0].deliveries.length,0);
    const debit = async saleId => ({method:'Tarjeta Regalo',provider:'Esencia',amount:3,externalRef:
      (await call({action:'authorize',saleId,code,cents:300})).activityId});
    const paidSale = 'TX-'+crypto.randomUUID(), pendingSale = 'TX-'+crypto.randomUUID();
    const pending = await debit(pendingSale);
    await sell(paidSale,'cafe-antes',await debit(paidSale));
    await assert.rejects(manage(cancel),/saldo ha cambiado/);
    cancel.expectedBalance = 700;
    const sumBefore = await call({action:'report',from:new Date(Date.now()-86400000),to:new Date(Date.now()+86400000)});
    assert.deepEqual(await manage(cancel),{voidedCents:700,alreadyVoided:false});
    assert.deepEqual(await manage(cancel),{voidedCents:700,alreadyVoided:true});
    await assert.rejects(sell(pendingSale,'otro-cafe',pending),/saldo/);
    await assert.rejects(call({action:'lookup',code}),/anulada/);
    await assert.rejects(debit(pendingSale),/anulada/);
    const remaining = await call({action:'sale_cards',orderId:invitation.id});
    assert.equal(remaining.length,1);
    assert.equal(remaining[0].code,freeCards[1].code);
    const voided = (await list({filter:'voided'})).cards;
    assert.equal(voided.length,1);
    assert.equal(voided[0].voidedCents,700);
    assert.equal(voided[0].balance,0);
    assert.equal((await list()).outstanding,page.outstanding-1000);
    const voidHistory = await manage({action:'card_details',cardId:entry.id});
    assert.deepEqual(voidHistory.movements.map(m=>[m.kind,m.cents,m.balanceAfter]),[
      ['void',-700,0],['redemption',-300,700],['issue',1000,1000]
    ]);
    assert.equal(voidHistory.discount,100);
    assert.equal(voidHistory.movements[1].ticket,'F-123');
    assert.equal(voidHistory.movements[1].staff,'Ana');
    assert.ok(!JSON.stringify(voidHistory).includes(code));
    assert.ok(!JSON.stringify(voidHistory).includes(pending.externalRef));
    assert.deepEqual(await call({action:'report',from:new Date(Date.now()-86400000),to:new Date(Date.now()+86400000)}),sumBefore);
    const other = (await list({search:freeCards[1].code})).cards[0];
    await manage({...cancel,cardId:other.id,last4:other.ending.slice(-4),expectedBalance:1000});
    await assert.rejects(call({action:'sale_cards',orderId:invitation.id}),/anuladas/);
    for(let i=0;i<16;i++) await call({...issue,requestId:crypto.randomUUID()});
    const first = await list(), second = await list({page:1});
    assert.equal(first.count,28);
    assert.equal(new Set([...first.cards,...second.cards].map(c=>c.id)).size,28);
    await db.exec('set role anon');
    await assert.rejects(db.query('select * from tpv_bridge_private.pos_gift_card_issues'), /permission/);
    await assert.rejects(db.query('select code from tpv_bridge_private.pos_gift_cards'), /permission/);
    await assert.rejects(db.query('select * from tpv_bridge_private.pos_gift_card_voids'), /permission/);
  } finally { await db.close(); }
});
