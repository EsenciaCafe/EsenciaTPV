-- The latest issued invoice for each normalized tax ID is the saved profile.
-- Previous invoices, including their original address and hash, stay untouched.
create index customer_invoices_recipient_latest
  on tpv_bridge_private.customer_invoices ((document #>> '{customer,taxId}'), ordinal desc);

create view tpv_bridge_private.invoice_customer_directory with (security_invoker = true) as
  select distinct on (document #>> '{customer,taxId}')
    id as invoice_id, ordinal, document #>> '{customer,taxId}' as tax_id,
    document -> 'customer' as customer
  from tpv_bridge_private.customer_invoices
  where document #>> '{customer,taxId}' is not null
  order by document #>> '{customer,taxId}', ordinal desc;

create table tpv_bridge_private.invoice_customer_links (
  tax_id text primary key,
  member_id uuid not null unique references tpv_bridge_private.member_labels(id),
  link_id uuid not null unique default gen_random_uuid(),
  linked_by text not null,
  linked_at timestamptz not null default now()
);
alter table tpv_bridge_private.invoice_customer_links enable row level security;
revoke all on tpv_bridge_private.invoice_customer_directory, tpv_bridge_private.invoice_customer_links
  from public, anon, authenticated;
