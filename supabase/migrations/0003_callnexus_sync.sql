-- =====================================================================
-- 0003: CallNexus（架電管理ツール）への架電結果の自動送信（毎日21時）
-- =====================================================================

-- 送信済みの記録（同じ架電を二重に送らない）
alter table public.call_records add column if not exists callnexus_synced_at timestamptz;
create index if not exists call_records_callnexus_pending_idx
  on public.call_records (started_at) where callnexus_synced_at is null and ended_at is not null;

-- リストごとの CallNexus のサービス名（CallNexus のサービス管理に登録した名前）
alter table public.call_lists add column if not exists callnexus_service text;

-- 送信の実行記録（画面に最終送信の結果を出す）
create table if not exists public.callnexus_sync_runs (
  id uuid primary key default gen_random_uuid(),
  trigger text not null default 'cron' check (trigger in ('cron', 'manual')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  sent int not null default 0,
  skipped int not null default 0,
  detail jsonb not null default '[]'::jsonb,
  error text
);
create index if not exists callnexus_sync_runs_started_idx on public.callnexus_sync_runs (started_at desc);

alter table public.callnexus_sync_runs enable row level security;
drop policy if exists callnexus_sync_runs_admin on public.callnexus_sync_runs;
create policy callnexus_sync_runs_admin on public.callnexus_sync_runs for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- 「CallNexus反映」ボタン: CallNexus のメンバー名・リストを取り込む
-- ---------------------------------------------------------------------
alter table public.users add column if not exists callnexus_operator_id text;
create unique index if not exists users_callnexus_operator_idx on public.users (callnexus_operator_id) where callnexus_operator_id is not null;
alter table public.call_lists add column if not exists callnexus_list_id text;
create unique index if not exists call_lists_callnexus_list_idx on public.call_lists (callnexus_list_id) where callnexus_list_id is not null;
alter table public.call_lists add column if not exists callnexus_pulled_at timestamptz;

-- CallNexus の最終架電日が新しければ顧客の最終架電日に反映（クーリングの判定を CallNexus の架電と合わせる）
create or replace function public.bump_customer_last_called(p_rows jsonb)
returns int
language plpgsql as $$
declare v int;
begin
  update public.customers c
     set last_called_at = r.last_called_at
    from jsonb_to_recordset(p_rows) as r(customer_id uuid, last_called_at timestamptz)
   where c.id = r.customer_id and r.last_called_at is not null
     and (c.last_called_at is null or c.last_called_at < r.last_called_at);
  get diagnostics v = row_count;
  return v;
end $$;

-- CallNexus 側で架電対象でなくなった企業（NG・アポ・NG除外・リストから削除）をリストから外す。
-- 未割り振りの行は削除、割り振り済みで未発信の行は発信キューを「除外」にする（発信済みの履歴はそのまま）
create or replace function public.prune_list_items(p_list_id uuid, p_keep uuid[])
returns table (removed int, blocked int)
language plpgsql as $$
declare v_removed int; v_blocked int;
begin
  update public.task_leads tl
     set call_status = 'blacklisted'
    from public.call_list_items i
   where i.list_id = p_list_id and not (i.customer_id = any(p_keep))
     and i.assigned_user_id is not null and tl.id = i.task_lead_id and tl.call_status = 'pending';
  get diagnostics v_blocked = row_count;

  delete from public.call_list_items i
   where i.list_id = p_list_id and not (i.customer_id = any(p_keep)) and i.assigned_user_id is null;
  get diagnostics v_removed = row_count;

  return query select v_removed, v_blocked;
end $$;

revoke execute on function public.bump_customer_last_called(jsonb) from public, anon, authenticated;
revoke execute on function public.prune_list_items(uuid, uuid[]) from public, anon, authenticated;

-- 一般ユーザーが CallNexus との紐付けを書き換えられないようにする（0001 の保護に callnexus_operator_id を追加）
create or replace function public.protect_user_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.role := old.role;
    new.max_channels := old.max_channels;
    new.expires_at := old.expires_at;
    new.email := old.email;
    new.callnexus_operator_id := old.callnexus_operator_id;
  end if;
  return new;
end $$;
