create table tpv_bridge_private.gift_card_email_attempts (
  id uuid primary key,
  card_id uuid not null references tpv_bridge_private.pos_gift_cards(id),
  recipient_key text not null,
  staff_id text not null,
  state text not null check (state in ('sending','sent','failed','unknown')),
  created_at timestamptz not null default clock_timestamp()
);
create index gift_card_email_recipient on tpv_bridge_private.gift_card_email_attempts(card_id,recipient_key,created_at desc);
alter table tpv_bridge_private.gift_card_email_attempts enable row level security;
revoke all on tpv_bridge_private.gift_card_email_attempts from public, anon, authenticated;
