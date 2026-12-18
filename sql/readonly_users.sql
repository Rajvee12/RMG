-- View-only users (e.g. recruiters): they can read RMG data but not change it.
-- The list is kept in the app (Leadership page → "View-only access"), stored in ledger_docs path 'app/readonly'.
-- Run once in Supabase → SQL Editor. Safe to run again.

create or replace function public.rmg_is_readonly() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select (d.data -> 'emails') ? lower(coalesce(auth.jwt() ->> 'email', ''))
       from public.ledger_docs d where d.path = 'app/readonly'),
    false)
  and lower(coalesce(auth.jwt() ->> 'email', '')) not in ('kunal.thakur@aionos.ai', 'rajveer.singh1@aionos.ai');
$$;

-- Restrictive policies are added on top of the existing ones: view-only users are blocked from any write.
drop policy if exists rmg_readonly_no_insert on public.ledger_docs;
create policy rmg_readonly_no_insert on public.ledger_docs as restrictive for insert to authenticated
  with check (not public.rmg_is_readonly());
drop policy if exists rmg_readonly_no_update on public.ledger_docs;
create policy rmg_readonly_no_update on public.ledger_docs as restrictive for update to authenticated
  using (not public.rmg_is_readonly());
drop policy if exists rmg_readonly_no_delete on public.ledger_docs;
create policy rmg_readonly_no_delete on public.ledger_docs as restrictive for delete to authenticated
  using (not public.rmg_is_readonly());

-- CV uploads (storage bucket 'cvs')
drop policy if exists rmg_readonly_no_cv_insert on storage.objects;
create policy rmg_readonly_no_cv_insert on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'cvs' or not public.rmg_is_readonly());
drop policy if exists rmg_readonly_no_cv_delete on storage.objects;
create policy rmg_readonly_no_cv_delete on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'cvs' or not public.rmg_is_readonly());
