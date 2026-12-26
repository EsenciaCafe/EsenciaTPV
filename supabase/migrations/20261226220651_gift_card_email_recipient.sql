-- The TPV reads addresses only through the administrator's card register.
-- Leave earlier attempts without a verified recipient unset.
alter table tpv_bridge_private.gift_card_email_attempts
  add column recipient_email text check (length(recipient_email) between 3 and 254);
