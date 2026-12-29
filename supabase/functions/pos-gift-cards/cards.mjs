import { randomBytes } from 'node:crypto';
import { historyColumn, registerTopUp, withBalances } from './ledger.mjs';

const centsValid = n => Number.isInteger(n) && n > 0 && n <= 2147483647;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const pageSize = 25;

async function listCards(db, { filter = 'all', search = '', page = 0 }, detailId = null) {
  const term = String(search).trim();
  const suffix = term.toUpperCase().replace(/[\s-]/g, '').replace(/^ES/, '');
  if (term.length > 254 || (term && !/[a-z0-9]/i.test(term))) throw Error('Busca por el código o por el correo del destinatario.');
  if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(page * pageSize) ||
      !['all','available','spent','voided','invited'].includes(filter)) throw Error('Revisa los filtros.');
  // Never send the bearer code in a directory response, even to administrators.
  const { rows } = await db.query(`with cards as (
    select c.id, right(c.code,9) as ending, i.created_at as "createdAt", i.cents, c.balance,
      v.created_at as "voidedAt", coalesce(v.voided_cents,0) as "voidedCents",
      coalesce((select (d->>'percent')::numeric from jsonb_array_elements(o.result->'discounts') d
        where d->>'lineId'=i.line_id limit 1),0) as discount
    from tpv_bridge_private.pos_gift_card_issues i
    join tpv_bridge_private.pos_gift_cards c using (id)
    left join tpv_bridge_private.gift_orders o on o.id=i.order_id
    left join tpv_bridge_private.pos_gift_card_voids v on v.card_id=c.id
    where ($6::uuid is null or c.id=$6) and ($5::text='' or ($1::text<>'' and right(replace(c.code,'-',''),length($1))=$1)
      or exists (select 1 from tpv_bridge_private.gift_card_email_attempts a
        where a.card_id=c.id and strpos(lower(a.recipient_email),lower($5))>0))
  )
  select *, count(*) over() as matches, sum(balance) over() as outstanding,
    ${detailId ? historyColumn + ',' : ''}
    coalesce((select jsonb_agg(jsonb_build_object(
      'attemptId',a.id, 'recipient',a.recipient_email, 'createdAt',a.created_at,
      'design',a.design,'dedication',a.dedication,
      'state',case when a.state='sending' and a.created_at <= now() - interval '2 minutes'
        then 'unknown' else a.state end
    ) order by a.created_at desc,a.id desc)
    from tpv_bridge_private.gift_card_email_attempts a where a.card_id=cards.id),'[]'::jsonb) as deliveries
    from cards where $2='all' or ($2='available' and balance>0)
      or ($2='spent' and balance=0 and "voidedAt" is null)
      or ($2='voided' and "voidedAt" is not null) or ($2='invited' and discount=100)
    order by "createdAt" desc,id desc limit $3 offset $4`, [suffix,filter,pageSize,page*pageSize,term,detailId]);
  return {
    count: Number(rows[0]?.matches || 0), outstanding: Number(rows[0]?.outstanding || 0), pageSize,
    cards: rows.map(({matches, outstanding, discount, ...card}) => ({...card,discount:Number(discount)}))
  };
}

async function cardDetails(db, cardId) {
  if (typeof cardId !== 'string' || !uuid.test(cardId)) throw Error('Vuelve a seleccionar la tarjeta.');
  const {cards:[card]} = await listCards(db, {}, cardId);
  if (!card) throw Error('Tarjeta Esencia no encontrada.');
  return withBalances(card);
}

async function voidTestCard(db, staff, { cardId, last4, expectedBalance, expectedVersion }) {
  if (!uuid.test(cardId) || !centsValid(expectedBalance) || typeof last4 !== 'string' || !/^[0-9A-F]{4}$/i.test(last4)) {
    throw Error('Comprueba los cuatro últimos caracteres de la tarjeta.');
  }
  return db.transaction(async tx => {
    // The fiscal debit locks the same row and requires a sufficient positive balance.
    const card = (await tx.query(`select balance, right(code,4) as ending from tpv_bridge_private.pos_gift_cards
      where id=$1 for update`,[cardId])).rows[0];
    if (!card || card.ending !== last4.toUpperCase()) throw Error('Los cuatro últimos caracteres no coinciden.');
    const prior = (await tx.query('select voided_cents from tpv_bridge_private.pos_gift_card_voids where card_id=$1',[cardId])).rows[0];
    if (prior) return {voidedCents:prior.voided_cents, alreadyVoided:true};
    if (card.balance !== expectedBalance ||
        (expectedVersion !== undefined && (await cardDetails(tx,cardId)).movements.length !== expectedVersion)) {
      throw Error('El saldo ha cambiado. Actualiza la lista antes de continuar.');
    }
    const pending = await tx.query(`select 1 from tpv_bridge_private.gift_card_email_attempts
      where card_id=$1 and state='sending' and created_at > now() - interval '2 minutes' limit 1`, [cardId]);
    if (pending.rows.length) throw Error('Se está enviando la tarjeta por correo. Espera a que termine el envío.');
    await tx.query(`insert into tpv_bridge_private.pos_gift_card_voids(card_id,voided_cents,staff_id,terminal_id,reason)
      values ($1,$2,$3,$4,'test')`, [cardId,card.balance,staff.employeeId,staff.terminalId]);
    await tx.query('update tpv_bridge_private.pos_gift_cards set balance=0 where id=$1',[cardId]);
    return {voidedCents:card.balance, alreadyVoided:false};
  });
}

export async function giftCardOperation(db, staff, input) {
  if (['list_cards','card_details','top_up','void_test'].includes(input.action)) {
    if (staff.role !== 'admin') throw Error('Solo un administrador puede gestionar las tarjetas regalo.');
    if (input.action === 'list_cards') return listCards(db, input);
    if (input.action === 'card_details') return cardDetails(db, input.cardId);
    if (input.action === 'void_test') return voidTestCard(db, staff, input);
    const {cardId,requestId,cents,tender,expectedBalance,expectedVersion} = input;
    if (typeof cardId !== 'string' || !uuid.test(cardId) || typeof requestId !== 'string' || !uuid.test(requestId) ||
        !centsValid(cents) || !Number.isInteger(expectedBalance) || expectedBalance < 0 ||
        !centsValid(expectedVersion) || !centsValid(expectedBalance + cents) ||
        !['Efectivo','BBVA','SumUp'].includes(tender)) {
      throw Error('Revisa la tarjeta, el importe y el medio de cobro de la recarga.');
    }
    return registerTopUp(db, staff, input, cardDetails);
  }
  if (input.action === 'report') {
    const from = Date.parse(input.from), to = Date.parse(input.to);
    if (!Number.isFinite(to - from) || to <= from || to - from > 32 * 86400000) throw Error('Período de cierre no válido.');
    return (await db.query(`select id,cents,tender,created_at,null::text order_id,0 tip_cents,cents::bigint value_cents,false is_topup from tpv_bridge_private.pos_gift_card_issues
      where order_id is null and created_at >= $1 and created_at < $2
      union all select t.id,t.cents,t.tender,t.created_at,null::text,0,t.cents::bigint,true
        from tpv_bridge_private.pos_gift_card_topups t where t.created_at >= $1 and t.created_at < $2
      union all select p.id,p.cents,p.tender,p.created_at,
        case when o.staff_id=$3 or $4 then p.order_id end,p.tip_cents,(o.result->>'valueCents')::bigint,false
        from tpv_bridge_private.gift_order_payments p
        join tpv_bridge_private.gift_orders o on o.id=p.order_id where p.created_at >= $1 and p.created_at < $2
      union all select i.id,0,null::text,i.created_at,i.order_id,0,(o.result->>'valueCents')::bigint,false
        from tpv_bridge_private.pos_gift_card_issues i join tpv_bridge_private.gift_orders o on o.id=i.order_id
        where i.created_at >= $1 and i.created_at < $2 and (o.staff_id=$3 or $4)
          and i.id::text = o.result #>> '{invitation,id}'
      order by created_at,id`, [new Date(from).toISOString(), new Date(to).toISOString(), staff.employeeId, staff.role === 'admin'])).rows;
  }
  if (input.action === 'sale_cards') {
    const { rows } = await db.query(`select case when v.card_id is null then c.code end as code,i.cents,i.created_at as "createdAt",
      (select a.design from tpv_bridge_private.gift_card_email_attempts a where a.card_id=c.id and a.state='sent'
        order by a.created_at desc limit 1) as design from tpv_bridge_private.pos_gift_card_issues i
      join tpv_bridge_private.pos_gift_cards c using(id)
      left join tpv_bridge_private.pos_gift_card_voids v on v.card_id=c.id
      where i.order_id=$1 and (c.staff_id=$2 or $3) order by i.line_id,i.unit`, [input.orderId, staff.employeeId, staff.role === 'admin']);
    if (!rows.length) throw Error('Entra con el PIN de quien cobró la tarjeta o de un administrador.');
    const valid = rows.filter(row => row.code);
    if (!valid.length) throw Error('Todas las tarjetas de esta emisión están anuladas.');
    return valid;
  }
  if (input.action === 'issue') {
    const { requestId, cents, tender } = input;
    if (!uuid.test(requestId) || !centsValid(cents) || !['Efectivo', 'SumUp', 'BBVA'].includes(tender)) {
      throw Error('Revisa el importe y el medio de cobro.');
    }
    return db.transaction(async tx => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', ['gift-issue:' + requestId]);
      const { rows } = await tx.query(`select i.*, c.code, c.staff_id, c.terminal_id, v.card_id as voided
        from tpv_bridge_private.pos_gift_card_issues i join tpv_bridge_private.pos_gift_cards c using (id)
        left join tpv_bridge_private.pos_gift_card_voids v on v.card_id=c.id
        where i.id=$1`, [requestId]);
      if (rows.length) {
        const old = rows[0];
        if (old.cents !== cents || old.tender !== tender || old.staff_id !== staff.employeeId || old.terminal_id !== staff.terminalId) {
          throw Error('Esta emisión ya está registrada con otros datos.');
        }
        if (old.voided) throw Error('Esta tarjeta está anulada.');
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
    `select c.id,c.balance,v.card_id as voided from tpv_bridge_private.pos_gift_cards c
      left join tpv_bridge_private.pos_gift_card_voids v on v.card_id=c.id where c.code=$1`, [input.code]);
  if (!card) throw Error('Tarjeta Esencia no encontrada.');
  if (card.voided) throw Error('Esta tarjeta está anulada.');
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
