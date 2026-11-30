-- =====================================================================
-- システム利用料金
--   通話ごとの利用料金 = 推定通話原価（call_records.estimated_cost_jpy。環境変数 COST_PER_MIN_* の単価で終話時に計算）
--   CallNexus へ架電結果を送るとき「システム利用料」として一緒に送る
-- 何度実行しても同じ結果になるように書いている
-- =====================================================================

-- 期間の利用料金を、担当者 × リストで集計する
--   担当者 = 通話したオペレーター（いなければタスクの担当者）。管理者は全員分、オペレーターは自分の分だけ
create or replace function public.usage_summary(p_from timestamptz, p_to timestamptz)
returns table (
  user_id uuid, list_id uuid, calls bigint, connected bigint, talk_sec bigint, usage_fee numeric
)
language sql stable security definer set search_path = public as $$
  select coalesce(r.assigned_operator_id, t.owner_user_id) as user_id,
         t.list_id,
         count(*),
         count(*) filter (where r.connection_status = 'connected'),
         coalesce(sum(r.duration_sec), 0)::bigint,
         coalesce(sum(r.estimated_cost_jpy), 0)
    from public.call_records r
    left join public.call_tasks t on t.id = r.task_id
   where r.started_at >= p_from and r.started_at < p_to
     and r.ended_at is not null
     and (public.is_admin() or coalesce(r.assigned_operator_id, t.owner_user_id) = auth.uid())
   group by 1, 2;
$$;
revoke execute on function public.usage_summary(timestamptz, timestamptz) from public, anon;
grant execute on function public.usage_summary(timestamptz, timestamptz) to authenticated;
