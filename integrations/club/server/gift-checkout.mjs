import { randomBytes, randomUUID } from 'node:crypto';
import { GIFT_ARTICLE_ID, giftDiscountCents, hasDiscountedGift } from '../../../src/giftArticle.js';

function cents(value) {
  const n = Number(value), result = Math.round(n * 100);
  if (!Number.isSafeInteger(result) || result < 0 || result > 2147483647 || Math.abs(n * 100 - result) > 0.00001) {
    throw Error('Revisa los importes de la comanda.');
  }
  return result;
}

// Keep the prepaid balance off the food receipt, while taking payment only once.
export function splitGiftOrder(order) {
  const gifts = order.items.filter(item => item.id === GIFT_ARTICLE_ID);
  const items = order.items.filter(item => item.id !== GIFT_ARTICLE_ID);
  let funding = 0, valueCents = 0;
  const discounts = [];
  for (const gift of gifts) {
    const unit = cents(gift.price);
    const percent = gift.discountPercent ?? 0;
    const gross = unit * gift.qty;
    if (!gift.ticketItemId || !Number.isSafeInteger(gift.qty) || gift.qty < 1 ||
        !unit || !Number.isSafeInteger(gross) || gift.clubPromotion || gift.selectedOptions?.length ||
        !Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw Error('Revisa el importe y el descuento de la tarjeta regalo.');
    }
    const discount = giftDiscountCents(unit, gift.qty, percent);
    if (cents(gift.total) !== gross - discount ||
        (gift.discountAmount != null && cents(gift.discountAmount) !== discount) ||
        (gift.grossTotal != null && cents(gift.grossTotal) !== gross)) {
      throw Error('El descuento de la tarjeta regalo no coincide con el total.');
    }
    if (percent > 0) discounts.push({ lineId: gift.ticketItemId, percent, cents: discount });
    valueCents += gross;
    funding += gross - discount;
  }
  const retailCents = items.reduce((sum, item) => sum + cents(item.total), 0);
  if (!valueCents || cents(order.total) !== retailCents + funding) throw Error('El total de la comanda ha cambiado.');
  const payments = [], movements = [];
  let received = 0, tips = 0;
  for (const payment of order.payments || []) {
    const net = cents(payment.saleAmount ?? payment.amount), tip = cents(payment.tipAmount || 0);
    if (!['Efectivo','Tarjeta'].includes(payment.method) || cents(payment.amount) !== net + tip ||
        (tip && payment.method !== 'Tarjeta')) throw Error('Comprueba el pago en efectivo o con datáfono.');
    const allocated = Math.min(funding, net);
    funding -= allocated;
    received += net;
    tips += tip;
    const prepaidTip = items.length ? 0 : tip;
    if (allocated || prepaidTip) movements.push({
      cents: allocated, tip: prepaidTip,
      tender: payment.method === 'Efectivo' ? 'Efectivo' : payment.provider === 'SumUp' ? 'SumUp' : 'BBVA'
    });
    if (net > allocated || tip > prepaidTip) payments.push({
      ...payment, saleAmount: (net - allocated) / 100, tipAmount: tip / 100,
      amount: (net - allocated + tip) / 100
    });
  }
  if (funding || received !== cents(order.total) || tips !== cents(order.tipAmount || 0) ||
      received + tips !== cents(order.totalCharged)) throw Error('Los pagos no cubren la comanda.');
  const { kdsCheckout, ...sale } = order;
  const methods = [...new Set(payments.map(p => p.method))];
  const retailGross = items.reduce((sum,i) => sum + cents(i.grossTotal), 0);
  const retail = items.length ? {
    ...sale, items, payments, giftOrderId: order.id, total: retailCents / 100,
    totalCharged: (retailCents + tips) / 100,
    grossTotal: retailGross / 100, discountTotal: (retailGross - retailCents) / 100,
    itemsCount: items.reduce((sum,i) => sum + i.qty, 0),
    paymentMethod: methods.join(' + ') || 'Invitación'
  } : null;
  return { gifts, movements, retail, valueCents, discounts };
}

export async function finalizeGiftOrder(db, staff, order, fingerprint, finalizeRetail) {
  if (!/^TX-[\w-]{8,90}$/.test(order.id)) throw Error('Referencia de comanda no válida.');
  if (staff.role !== 'admin' && hasDiscountedGift(order.items)) {
    throw Error('Solo un administrador puede emitir tarjetas regalo con descuento.');
  }
  const { gifts, movements, retail, valueCents, discounts } = splitGiftOrder(order);
  return db.transaction(async tx => {
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', ['gift-order:' + order.id]);
    const old = (await tx.query('select * from tpv_bridge_private.gift_orders where id=$1', [order.id])).rows[0];
    if (old) {
      if (old.staff_id !== staff.employeeId || old.fingerprint !== fingerprint) throw Error('La comanda ya se cobró con otros datos. Revisa Transacciones.');
      return old.result;
    }
    if ((await tx.query('select id from public.sales where id=$1', [order.id])).rows.length) throw Error('Esta comanda ya está cobrada.');
    if (order.kdsCheckout) {
      await tx.query('select pg_advisory_xact_lock(72601106)');
      await tx.query("select id from public.tpv_state where id='global' for update");
      const { rows } = await tx.query(`select public.kds_checkout_snapshot(public.get_kds_checkout_table($1)->'items') = $2::jsonb
        and public.kds_checkout_snapshot($3::jsonb) = $2::jsonb as matches`,
        [order.kdsCheckout.tableId, JSON.stringify(order.kdsCheckout.snapshot), JSON.stringify(order.items)]);
      if (!rows[0]?.matches) throw Error('La mesa ha cambiado. Revisa la comanda.');
    }
    await tx.query('insert into tpv_bridge_private.gift_orders(id,staff_id,fingerprint) values($1,$2,$3)', [order.id, staff.employeeId, fingerprint]);
    let invitation;
    for (const gift of gifts) {
      for (let unit = 1; unit <= gift.qty; unit++) {
        const id = randomUUID(), value = cents(gift.price);
        const code = 'ES-' + randomBytes(10).toString('hex').toUpperCase().match(/.{4}/g).join('-');
        const issue = await tx.query('insert into tpv_bridge_private.pos_gift_card_issues(id,cents,order_id,line_id,unit) values($1,$2,$3,$4,$5) returning created_at',
          [id, value, order.id, gift.ticketItemId, unit]);
        // A complimentary order has a history entry, but no cash or card movement.
        if (!movements.length && !invitation) {
          invitation = { id, order_id: order.id, cents: 0, tender: null, value_cents: valueCents, created_at: issue.rows[0].created_at };
        }
        await tx.query('insert into tpv_bridge_private.pos_gift_cards(id,code,balance,staff_id,terminal_id) values($1,$2,$3,$4,$5)',
          [id, code, value, staff.employeeId, staff.terminalId]);
      }
    }
    const funding = [];
    for (const movement of movements) {
      const { rows } = await tx.query(`insert into tpv_bridge_private.gift_order_payments(order_id,cents,tender,tip_cents)
        values ($1,$2,$3,$4) returning *`, [order.id, movement.cents, movement.tender, movement.tip]);
      funding.push({ ...rows[0], value_cents: valueCents });
    }
    const fiscal = retail ? await finalizeRetail(tx, retail) : null;
    if (order.kdsCheckout) {
      await tx.query(`update public.tpv_state set tables = (select jsonb_agg(case when t->>'id'=$1
        then (t - 'checkoutAttempt' - 'clubContext' - 'loyaltyAwarded') || '{"items":[],"status":"available"}'::jsonb
        else t end order by n) from jsonb_array_elements(tables) with ordinality as e(t,n)),
        updated_at=clock_timestamp() where id='global'`, [order.kdsCheckout.tableId]);
    }
    const result = { orderId: order.id, retail, fiscal, funding, valueCents, discounts, invitation };
    await tx.query('update tpv_bridge_private.gift_orders set result=$2 where id=$1', [order.id, JSON.stringify(result)]);
    return result;
  });
}
