// Included only for a single card. Read the balance, history and deliveries in
// the same statement so a concurrent checkout cannot skew the running total.
export const historyColumn = `(
  select jsonb_agg(jsonb_build_object(
    'kind',m.kind, 'cents',m.cents, 'createdAt',m.at, 'staff',s.display_name,
    'ticket',m.ticket, 'tender',m.tender, 'position',m.position
  ) order by m.position nulls first, m.rank, m.at, m.ticket)
  from (
    select 'issue' as kind, i.cents, i.created_at as at, c.staff_id,
      null::text as ticket, coalesce(i.tender, (
        select case when count(distinct p.tender)>1 then 'Pago mixto' else min(p.tender) end
        from tpv_bridge_private.gift_order_payments p where p.order_id=i.order_id and p.cents>0
      )) as tender, null::integer as position, 0 as rank
    from tpv_bridge_private.pos_gift_card_issues i
    join tpv_bridge_private.pos_gift_cards c using (id) where i.id=cards.id
    union all
    select 'redemption', -q.cents, f.created_at, q.staff_id, f.fiscal_number, null, null, 1
    from tpv_bridge_private.pos_gift_card_claims q
    join tpv_bridge_private.pos_gift_card_redemptions r on r.claim=q.token
    join public.fiscal_documents f on f.sale_id=r.sale_id where q.card_id=cards.id
    union all
    select 'void', -v.voided_cents, v.created_at, v.staff_id, null, null, null, 2
    from tpv_bridge_private.pos_gift_card_voids v where v.card_id=cards.id
    union all
    select 'top_up', t.cents, t.created_at, t.staff_id, null, t.tender, t.prior_movements, 3
    from tpv_bridge_private.pos_gift_card_topups t where t.card_id=cards.id
  ) m left join public.staff_profiles s on s.id=m.staff_id
) as movements`;

export function withBalances(card) {
  const ordered = [];
  // A fiscal transaction can start before a top-up and debit after it.
  // Each top-up records its exact position under the balance lock.
  for (const {position, ...movement} of card.movements) {
    if (position == null) ordered.push(movement);
    else ordered.splice(position, 0, movement);
  }
  let balance = 0;
  for (const movement of ordered) {
    balance += movement.cents;
    movement.balanceAfter = balance;
  }
  if (balance !== card.balance) throw Error('El historial no coincide con el saldo. Revisa la tarjeta antes de continuar.');
  return {...card, movements:ordered.reverse()};
}

export async function registerTopUp(db, staff, input, readCard) {
  const {requestId,cardId,cents,tender,expectedBalance,expectedVersion} = input;
  return db.transaction(async tx => {
    // Serialize replays even if the request id is reused with another card.
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', ['gift-top-up:' + requestId.toLowerCase()]);
    const {rows:[prior]} = await tx.query(
      'select * from tpv_bridge_private.pos_gift_card_topups where request_id=$1', [requestId]);
    if (prior && (prior.card_id !== cardId.toLowerCase() || prior.cents !== cents || prior.tender !== tender ||
        prior.balance_before !== expectedBalance || prior.prior_movements !== expectedVersion ||
        prior.staff_id !== staff.employeeId || prior.terminal_id !== staff.terminalId)) {
      throw Error('Esta referencia de recarga ya se usó con otros datos.');
    }

    let payment = prior;
    if (!prior) {
      // The fiscal debit and test cancellation take the same card lock.
      const {rows:[locked]} = await tx.query(
        'select balance from tpv_bridge_private.pos_gift_cards where id=$1 for update', [cardId]);
      if (!locked) throw Error('Tarjeta Esencia no encontrada.');
      const card = await readCard(tx, cardId);
      if (card.voidedAt) throw Error('Esta tarjeta está anulada y no se puede recargar.');
      if (locked.balance !== expectedBalance || card.movements.length !== expectedVersion) {
        throw Error('La tarjeta ha cambiado. Revisa los movimientos antes de registrar la recarga.');
      }
      const result = await tx.query(`insert into tpv_bridge_private.pos_gift_card_topups
        (request_id,card_id,cents,tender,balance_before,prior_movements,staff_id,terminal_id)
        values ($1,$2,$3,$4,$5,$6,$7,$8) returning id,created_at`,
        [requestId,cardId,cents,tender,expectedBalance,expectedVersion,staff.employeeId,staff.terminalId]);
      payment = result.rows[0];
      await tx.query('update tpv_bridge_private.pos_gift_cards set balance=balance+$2 where id=$1', [cardId,cents]);
    }
    return {
      alreadyApplied:!!prior, card:await readCard(tx,cardId),
      payment:{id:payment.id, cents, tender, created_at:payment.created_at, order_id:null,
        tip_cents:0, value_cents:cents, is_topup:true}
    };
  });
}
