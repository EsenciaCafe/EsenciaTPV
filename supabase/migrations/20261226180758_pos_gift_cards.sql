-- Only the movement needed by the cash closure is visible to TPV clients.
create table public.pos_gift_card_issues (
  id uuid primary key,
  cents integer not null check (cents > 0),
  tender text not null check (tender in ('Efectivo', 'SumUp', 'BBVA')),
  created_at timestamptz not null default clock_timestamp()
);
create index pos_gift_card_issues_date on public.pos_gift_card_issues(created_at, id);
alter table public.pos_gift_card_issues enable row level security;
revoke all on public.pos_gift_card_issues from public, anon, authenticated;
grant select on public.pos_gift_card_issues to anon, authenticated;
create policy cashier_totals on public.pos_gift_card_issues for select to anon, authenticated using (true);
do $$ begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime' and not puballtables) then
    alter publication supabase_realtime add table public.pos_gift_card_issues;
  end if;
end $$;

create table tpv_bridge_private.pos_gift_cards (
  id uuid primary key references public.pos_gift_card_issues(id),
  code text unique not null,
  balance integer not null check (balance >= 0),
  staff_id text not null,
  terminal_id text not null
);
create table tpv_bridge_private.pos_gift_card_claims (
  token uuid primary key default gen_random_uuid(),
  card_id uuid not null references tpv_bridge_private.pos_gift_cards(id),
  sale_id text not null,
  staff_id text not null,
  cents integer not null check (cents > 0),
  unique(card_id, sale_id, staff_id, cents)
);
create table tpv_bridge_private.pos_gift_card_redemptions (
  sale_id text primary key references public.sales(id),
  claim uuid unique not null references tpv_bridge_private.pos_gift_card_claims(token),
  order_lines text[] unique not null
);
alter table tpv_bridge_private.pos_gift_cards enable row level security;
alter table tpv_bridge_private.pos_gift_card_claims enable row level security;
alter table tpv_bridge_private.pos_gift_card_redemptions enable row level security;
revoke all on tpv_bridge_private.pos_gift_cards, tpv_bridge_private.pos_gift_card_claims,
  tpv_bridge_private.pos_gift_card_redemptions from public, anon, authenticated;

-- Debit only when the fiscal receipt is created. A failed checkout rolls back both writes.
create function tpv_bridge_private.apply_pos_gift_card() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  sale public.sales%rowtype;
  payment jsonb;
  claim tpv_bridge_private.pos_gift_card_claims%rowtype;
  lines text[];
begin
  select * into sale from public.sales where id = new.sale_id;
  if not found then return new; end if;
  if sale.type = 'refund' then
    if exists (select 1 from tpv_bridge_private.pos_gift_card_redemptions where sale_id = sale.parent_sale_id) then
      raise exception 'Esta devolución requiere revisar el saldo de la tarjeta Esencia.';
    end if;
    return new;
  end if;
  if not coalesce(sale.payload->'payments' @> '[{"provider":"Esencia"}]'::jsonb, false) then return new; end if;
  for payment in select value from jsonb_array_elements(sale.payload->'payments') where value->>'provider' = 'Esencia' loop
    select * into claim from tpv_bridge_private.pos_gift_card_claims
      where token = (payment->>'externalRef')::uuid and sale_id = sale.id and staff_id = sale.staff_id
        and cents = (payment->>'amount')::numeric * 100;
    if not found or payment->>'method' is distinct from 'Tarjeta Regalo' or claim.cents > sale.total_amount * 100 then
      raise exception 'La autorización de tarjeta regalo no coincide con esta venta.';
    end if;
    select array_agg(item->>'ticketItemId' order by (item->>'ticketItemId') collate "C")
      into lines from jsonb_array_elements(sale.payload->'items') item;
    if lines is null or array_position(lines, null) is not null or '' = any(lines) then
      raise exception 'La comanda necesita identificadores para canjear la tarjeta.';
    end if;
    insert into tpv_bridge_private.pos_gift_card_redemptions values (sale.id, claim.token, lines);
    update tpv_bridge_private.pos_gift_cards set balance = balance - claim.cents
      where id = claim.card_id and balance >= claim.cents;
    if not found then raise exception 'El saldo ha cambiado. Consulta la tarjeta de nuevo.'; end if;
  end loop;
  return new;
end $$;
revoke all on function tpv_bridge_private.apply_pos_gift_card() from public, anon, authenticated;
create trigger apply_pos_gift_card after insert on public.fiscal_documents
for each row execute function tpv_bridge_private.apply_pos_gift_card();
