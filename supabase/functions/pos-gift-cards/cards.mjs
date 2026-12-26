import { randomBytes } from 'node:crypto';

const centsValid = n => Number.isInteger(n) && n > 0 && n <= 2147483647;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function giftCardOperation(db, staff, input) {
  if (input.action === 'report') {
    const from = Date.parse(input.from), to = Date.parse(input.to);
    if (!Number.isFinite(to - from) || to <= from || to - from > 32 * 86400000) throw Error('Período de cierre no válido.');
    return (await db.query(`select id,cents,tender,created_at,null::text order_id,0 tip_cents,cents::bigint value_cents from tpv_bridge_private.pos_gift_card_issues
      where order_id is null and created_at >= $1 and created_at < $2
      union all select p.id,p.cents,p.tender,p.created_at,
        case when o.staff_id=$3 or $4 then p.order_id end,p.tip_cents,(o.result->>'valueCents')::bigint
        from tpv_bridge_private.gift_order_payments p
        join tpv_bridge_private.gift_orders o on o.id=p.order_id where p.created_at >= $1 and p.created_at < $2
      union all select i.id,0,null::text,i.created_at,i.order_id,0,(o.result->>'valueCents')::bigint
        from tpv_bridge_private.pos_gift_card_issues i join tpv_bridge_private.gift_orders o on o.id=i.order_id
        where i.created_at >= $1 and i.created_at < $2 and (o.staff_id=$3 or $4)
          and i.id::text = o.result #>> '{invitation,id}'
      order by created_at,id`, [new Date(from).toISOString(), new Date(to).toISOString(), staff.employeeId, staff.role === 'admin'])).rows;
  }
  if (input.action === 'sale_cards') {
    const { rows } = await db.query(`select c.code,i.cents,i.created_at as "createdAt" from tpv_bridge_private.pos_gift_card_issues i
      join tpv_bridge_private.pos_gift_cards c using(id)
      where i.order_id=$1 and (c.staff_id=$2 or $3) order by i.line_id,i.unit`, [input.orderId, staff.employeeId, staff.role === 'admin']);
    if (!rows.length) throw Error('Entra con el PIN de quien cobró la tarjeta o de un encargado.');
    return rows;
  }
  if (input.action === 'issue') {
    const { requestId, cents, tender } = input;
    if (!uuid.test(requestId) || !centsValid(cents) || !['Efectivo', 'SumUp', 'BBVA'].includes(tender)) {
      throw Error('Revisa el importe y el medio de cobro.');
    }
    return db.transaction(async tx => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', ['gift-issue:' + requestId]);
      const { rows } = await tx.query(`select i.*, c.code, c.staff_id, c.terminal_id
        from tpv_bridge_private.pos_gift_card_issues i join tpv_bridge_private.pos_gift_cards c using (id)
        where i.id=$1`, [requestId]);
      if (rows.length) {
        const old = rows[0];
        if (old.cents !== cents || old.tender !== tender || old.staff_id !== staff.employeeId || old.terminal_id !== staff.terminalId) {
          throw Error('Esta emisión ya está registrada con otros datos.');
        }
        return { code: old.code, cents, tender, createdAt: old.created_at };
      }
      const code = 'ES-' + randomBytes(10).toString('hex').toUpperCase().match(/.{4}/g).join('-');
      const { rows: issues } = await tx.query(
        'insert into tpv_bridge_private.pos_gift_card_issues(id,cents,tender) values ($1,$2,$3) returning created_at',
        [requestId, cents, tender]);
      await tx.query(`insert into tpv_bridge_private.pos_gift_cards(id,code,balance,staff_id,terminal_id)
        values ($1,$2,$3,$4,$5)`, [requestId, code, cents, staff.employeeId, staff.terminalId]);
      return { code, cents, tender, createdAt: issues[0].created_at };
    });
  }
  if (!['lookup', 'authorize'].includes(input.action) || !/^ES-(?:[0-9A-F]{4}-){4}[0-9A-F]{4}$/.test(input.code)) {
    throw Error('Código de tarjeta Esencia no válido.');
  }
  const { rows: [card] } = await db.query(
    'select id,balance from tpv_bridge_private.pos_gift_cards where code=$1', [input.code]);
  if (!card) throw Error('Tarjeta Esencia no encontrada.');
  const giftCard = { gan: input.code, last4: input.code.slice(-4), balance: card.balance / 100, state: 'ACTIVE' };
  if (input.action === 'lookup') return { giftCard };
  if (!centsValid(input.cents) || typeof input.saleId !== 'string' || !/^TX-[a-zA-Z0-9-]{8,90}$/.test(input.saleId)) {
    throw Error('Revisa la venta antes de canjear la tarjeta.');
  }
  if (input.cents > card.balance) throw Error('El saldo ha cambiado. Consulta la tarjeta de nuevo.');
  const { rows: [claim] } = await db.query(`insert into tpv_bridge_private.pos_gift_card_claims(card_id,sale_id,staff_id,cents)
    values ($1,$2,$3,$4) on conflict(card_id,sale_id,staff_id,cents) do update set cents=excluded.cents returning token`,
    [card.id, input.saleId, staff.employeeId, input.cents]);
  return { activityId: claim.token, giftCard: { last4: giftCard.last4 } };
}
