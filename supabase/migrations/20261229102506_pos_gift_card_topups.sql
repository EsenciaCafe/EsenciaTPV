-- Paid additions to an existing card. The original issue, code, email links
-- and all fiscal receipts remain unchanged.
create table tpv_bridge_private.pos_gift_card_topups (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  card_id uuid not null references tpv_bridge_private.pos_gift_cards(id),
  cents integer not null check (cents > 0),
  tender text not null check (tender in ('Efectivo','BBVA','SumUp')),
  balance_before integer not null check (balance_before >= 0),
  prior_movements integer not null check (prior_movements >= 1),
  staff_id text not null,
  terminal_id text not null,
  created_at timestamptz not null default clock_timestamp(),
  check (balance_before::bigint + cents <= 2147483647),
  unique(card_id, prior_movements)
);
create index pos_gift_card_topups_date on tpv_bridge_private.pos_gift_card_topups(created_at, id);
alter table tpv_bridge_private.pos_gift_card_topups enable row level security;
revoke all on tpv_bridge_private.pos_gift_card_topups from public, anon, authenticated;
