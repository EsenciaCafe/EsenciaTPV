drop policy cashier_totals on public.pos_gift_card_issues;
revoke all on public.pos_gift_card_issues from anon, authenticated, public;
do $$ begin
  if exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='pos_gift_card_issues') then
    alter publication supabase_realtime drop table public.pos_gift_card_issues;
  end if;
end $$;
alter table public.pos_gift_card_issues set schema tpv_bridge_private;
