-- Links are separate bearer credentials, never the ID used for mail retries.
alter table tpv_bridge_private.gift_card_email_attempts
  add column design text check (design in ('isla','cafe','fiesta','jardin')),
  add column dedication text check (char_length(dedication) <= 180),
  add column view_token uuid unique;
