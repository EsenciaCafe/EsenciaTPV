-- Keep the issue, any payments and all prior redemptions intact.
create table tpv_bridge_private.pos_gift_card_voids (
  card_id uuid primary key references tpv_bridge_private.pos_gift_cards(id),
  voided_cents integer not null check (voided_cents > 0),
  staff_id text not null,
  terminal_id text not null,
  reason text not null check (reason = 'test'),
  created_at timestamptz not null default clock_timestamp()
);
alter table tpv_bridge_private.pos_gift_card_voids enable row level security;
revoke all on tpv_bridge_private.pos_gift_card_voids from public, anon, authenticated;
