-- =====================================================================
-- システム利用料金
--   通話ごとに、終話時点の料金単価で利用料金を計算して保存する（単価を変えても過去の通話の料金は変わらない）
--   推定原価（estimated_cost_jpy、環境変数の原価単価）とは別に、メンバー・クライアントへの請求に使う料金
--   CallNexus へ架電結果を送るとき「システム利用料」として一緒に送る
-- 何度実行しても同じ結果になるように書いている
-- =====================================================================

-- 料金単価（1行だけ）
create table if not exists public.billing_settings (
  id int primary key default 1 check (id = 1),
  per_call_jpy numeric not null default 0 check (per_call_jpy >= 0),           -- 発信1回あたり（つながらなくてもかかる）
  per_min_pstn_jpy numeric not null default 15 check (per_min_pstn_jpy >= 0),  -- 通話1分あたり（Twilio 回線）
  per_min_byoc_jpy numeric not null default 5 check (per_min_byoc_jpy >= 0),   -- 通話1分あたり（BYOC 回線）
  per_min_ai_jpy numeric not null default 6 check (per_min_ai_jpy >= 0),       -- AI 通話1分あたりの追加（AIハイブリッドの AI 区間）
  updated_at timestamptz not null default now()
);
insert into public.billing_settings (id) values (1) on conflict (id) do nothing;

alter table public.billing_settings enable row level security;
drop policy if exists billing_settings_select on public.billing_settings;
create policy billing_settings_select on public.billing_settings for select to authenticated using (public.is_admin());
drop policy if exists billing_settings_update on public.billing_settings;
create policy billing_settings_update on public.billing_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- 通話ごとの利用料金
alter table public.call_records add column if not exists usage_fee_jpy numeric;
-- このマイグレーションより前の通話は、当時の推定原価と同じ単価だったものとして埋める（初期値は原価と同じ単価）
update public.call_records set usage_fee_jpy = estimated_cost_jpy where usage_fee_jpy is null and ended_at is not null;

-- 期間の利用料金を、担当者 × リストで集計する
--   担当者 = 通話したオペレーター（いなければタスクの担当者）。管理者は全員分、オペレーターは自分の分だけ
create or replace function public.usage_summary(p_from timestamptz, p_to timestamptz)
returns table (
  user_id uuid, list_id uuid, calls bigint, connected bigint, talk_sec bigint, usage_fee numeric, cost numeric
)
language sql stable security definer set search_path = public as $$
  select coalesce(r.assigned_operator_id, t.owner_user_id) as user_id,
         t.list_id,
         count(*),
         count(*) filter (where r.connection_status = 'connected'),
         coalesce(sum(r.duration_sec), 0)::bigint,
         coalesce(sum(r.usage_fee_jpy), 0),
         case when public.is_admin() then coalesce(sum(r.estimated_cost_jpy), 0) else null end
    from public.call_records r
    left join public.call_tasks t on t.id = r.task_id
   where r.started_at >= p_from and r.started_at < p_to
     and r.ended_at is not null
     and (public.is_admin() or coalesce(r.assigned_operator_id, t.owner_user_id) = auth.uid())
   group by 1, 2;
$$;
revoke execute on function public.usage_summary(timestamptz, timestamptz) from public, anon;
grant execute on function public.usage_summary(timestamptz, timestamptz) to authenticated;
