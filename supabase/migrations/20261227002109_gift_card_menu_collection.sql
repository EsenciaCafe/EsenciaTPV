-- Preserve every previously issued link, including the original cafe design.
set local lock_timeout = '3s';
alter table tpv_bridge_private.gift_card_email_attempts
  drop constraint gift_card_email_attempts_design_check,
  add constraint gift_card_email_attempts_design_check check (
    design in ('isla','cafe','fiesta','jardin','matcha','cafes','pancakes','negra','cumple')
  );
