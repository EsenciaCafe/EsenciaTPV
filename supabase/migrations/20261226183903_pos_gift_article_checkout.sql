create table tpv_bridge_private.gift_orders (
  id text primary key,
  staff_id text not null,
  fingerprint text not null,
  result jsonb
);
alter table tpv_bridge_private.pos_gift_card_issues alter column tender drop not null;
alter table tpv_bridge_private.pos_gift_card_issues
  add column order_id text references tpv_bridge_private.gift_orders(id),
  add column line_id text,
  add column unit integer,
  add unique (line_id, unit),
  add check ((order_id is null and tender is not null and line_id is null and unit is null)
    or (order_id is not null and tender is null and line_id is not null and unit > 0 and unit is not null));
create index gift_issue_order on tpv_bridge_private.pos_gift_card_issues(order_id) where order_id is not null;
create table tpv_bridge_private.gift_order_payments (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references tpv_bridge_private.gift_orders(id),
  cents integer not null check (cents >= 0),
  tip_cents integer not null default 0 check (tip_cents >= 0),
  tender text not null check (tender in ('Efectivo','BBVA','SumUp')),
  created_at timestamptz not null default now()
);
create index gift_order_payment_date on tpv_bridge_private.gift_order_payments(created_at);
alter table tpv_bridge_private.gift_orders enable row level security;
alter table tpv_bridge_private.gift_order_payments enable row level security;
revoke all on tpv_bridge_private.gift_orders, tpv_bridge_private.gift_order_payments from public, anon, authenticated;

-- A stale terminal must not fiscalize stored value as a café product.
create function tpv_bridge_private.guard_gift_article() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Actualiza el TPV para cobrar esta tarjeta regalo.';
end $$;
revoke all on function tpv_bridge_private.guard_gift_article() from public, anon, authenticated;
create trigger guard_gift_article before insert or update of payload on public.sales
for each row when (new.payload->'items' @> '[{"id":"esencia-tarjeta-regalo"}]'::jsonb)
execute function tpv_bridge_private.guard_gift_article();

insert into public.menu_items(id,name,price) values ('esencia-tarjeta-regalo','Tarjeta regalo',0);
