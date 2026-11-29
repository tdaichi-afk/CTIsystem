-- =====================================================================
-- 0002: リスト管理（リスト名つき一括アップロード → メンバー割り振り）
--       と、オペレーター権限の発信タスク表示制限
-- =====================================================================

-- ---------------------------------------------------------------------
-- call_lists（アップロードしたリスト）
-- ---------------------------------------------------------------------
create table if not exists public.call_lists (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- call_list_items（リスト内の1件 = 顧客。担当メンバーへの割り振りを持つ）
--   assigned_user_id が null の行だけが自動割り振りの対象。
--   割り振り変更は /api/lists/[id]/reassign から未発信分のみ移動できる。
-- ---------------------------------------------------------------------
create table if not exists public.call_list_items (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null references public.call_lists(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  seq int not null default 0,
  assigned_user_id uuid references public.users(id) on delete set null,
  assigned_at timestamptz,
  task_lead_id uuid references public.task_leads(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (list_id, customer_id)
);
create index if not exists call_list_items_list_user_idx on public.call_list_items (list_id, assigned_user_id, seq);

-- 発信タスクがどのリストから作られたか
alter table public.call_tasks add column if not exists list_id uuid references public.call_lists(id) on delete set null;
create index if not exists call_tasks_list_owner_idx on public.call_tasks (list_id, owner_user_id);

-- ---------------------------------------------------------------------
-- RPC: リスト × 担当者ごとの件数（assigned_user_id が null = 未割り振り）
--   pending = まだ発信していない件数（割り振り変更で移動できる件数）
-- ---------------------------------------------------------------------
create or replace function public.call_list_stats()
returns table (list_id uuid, assigned_user_id uuid, total bigint, pending bigint)
language sql stable security definer set search_path = public as $$
  select i.list_id, i.assigned_user_id, count(*),
         count(*) filter (where tl.id is null or tl.call_status = 'pending')
    from public.call_list_items i
    left join public.task_leads tl on tl.id = i.task_lead_id
   where public.is_admin()
   group by i.list_id, i.assigned_user_id;
$$;

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
alter table public.call_lists enable row level security;
alter table public.call_list_items enable row level security;

drop policy if exists call_lists_admin on public.call_lists;
create policy call_lists_admin on public.call_lists for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists call_list_items_admin on public.call_list_items;
create policy call_list_items_admin on public.call_list_items for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- 自分が担当する発信タスクか（1人用は担当者本人、グループは所属メンバー）
create or replace function public.is_my_task(p_owner uuid, p_call_mode text, p_group uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_call_mode = 'group' then exists (
      select 1 from public.operator_group_members m where m.group_id = p_group and m.user_id = auth.uid())
    else p_owner = auth.uid()
  end;
$$;

-- call_tasks: 管理者は全件、オペレーターは担当タスクのみ閲覧・開始/停止
drop policy if exists call_tasks_all on public.call_tasks;
drop policy if exists call_tasks_select on public.call_tasks;
create policy call_tasks_select on public.call_tasks for select to authenticated
  using (public.is_admin() or public.is_my_task(owner_user_id, call_mode, operator_group_id));
drop policy if exists call_tasks_update on public.call_tasks;
create policy call_tasks_update on public.call_tasks for update to authenticated
  using (public.is_admin() or public.is_my_task(owner_user_id, call_mode, operator_group_id))
  with check (public.is_admin() or public.is_my_task(owner_user_id, call_mode, operator_group_id));
drop policy if exists call_tasks_insert on public.call_tasks;
create policy call_tasks_insert on public.call_tasks for insert to authenticated
  with check (public.is_admin() or owner_user_id = auth.uid());
drop policy if exists call_tasks_delete on public.call_tasks;
create policy call_tasks_delete on public.call_tasks for delete to authenticated
  using (public.is_admin());

-- オペレーターが担当者・グループ・リストを書き換えて他人のタスクを奪えないようにする
create or replace function public.protect_task_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.owner_user_id := old.owner_user_id;
    new.operator_group_id := old.operator_group_id;
    new.call_mode := old.call_mode;
    new.list_id := old.list_id;
  end if;
  return new;
end $$;
drop trigger if exists call_tasks_protect on public.call_tasks;
create trigger call_tasks_protect before update on public.call_tasks
  for each row execute function public.protect_task_columns();

-- ---------------------------------------------------------------------
-- RPC（サーバー＝service_role から呼ぶ）
-- ---------------------------------------------------------------------

-- 未割り振りの行だけを先頭から p_count 件メンバーに割り振る。
-- 割り振り済みの行は対象外なので、同じ行が2人に割り振られることはない（同時実行でも SKIP LOCKED で排他）。
create or replace function public.allocate_list_items(p_list_id uuid, p_user_id uuid, p_count int)
returns setof uuid
language sql as $$
  update public.call_list_items i
     set assigned_user_id = p_user_id, assigned_at = now()
   where i.id in (
     select x.id from public.call_list_items x
      where x.list_id = p_list_id and x.assigned_user_id is null
      order by x.seq
      limit greatest(p_count, 0)
      for update skip locked)
     and i.assigned_user_id is null
  returning i.id;
$$;

-- 割り振り変更: p_from の「まだ発信していない」行を p_count 件、p_to（null なら未割り振り）へ移す。
-- 発信済み・発信中の行は通話履歴を残すため移動しない。移動元タスクの未発信リードは削除する。
create or replace function public.reassign_list_items(p_list_id uuid, p_from uuid, p_to uuid, p_count int)
returns setof uuid
language plpgsql as $$
declare
  v_ids uuid[];
begin
  select coalesce(array_agg(x.id), '{}') into v_ids from (
    select i.id
      from public.call_list_items i
      left join public.task_leads tl on tl.id = i.task_lead_id
     where i.list_id = p_list_id and i.assigned_user_id = p_from
       and (tl.id is null or tl.call_status = 'pending')
     order by i.seq desc
     limit greatest(p_count, 0)
     for update of i skip locked
  ) x;

  delete from public.task_leads tl
   using public.call_list_items i
   where i.id = any(v_ids) and tl.id = i.task_lead_id and tl.call_status = 'pending';

  update public.call_list_items
     set assigned_user_id = p_to,
         assigned_at = case when p_to is null then null else now() end,
         task_lead_id = null
   where id = any(v_ids);

  return query select unnest(v_ids);
end $$;

-- 割り振った行をタスクの発信キューに入れ、行に task_lead_id を記録する
create or replace function public.enqueue_list_items(p_task_id uuid, p_item_ids uuid[])
returns int
language plpgsql as $$
declare
  v_count int;
begin
  insert into public.task_leads (task_id, customer_id, phone_number, company_name, contact_name, custom_fields, call_status)
  select p_task_id, c.id, c.phone_number, c.company_name, c.contact_name, c.custom_fields,
         case when c.is_blacklisted then 'blacklisted' else 'pending' end
    from public.call_list_items i
    join public.customers c on c.id = i.customer_id
   where i.id = any(p_item_ids)
  on conflict (task_id, customer_id) do nothing;

  update public.call_list_items i
     set task_lead_id = tl.id
    from public.task_leads tl
   where i.id = any(p_item_ids) and tl.task_id = p_task_id and tl.customer_id = i.customer_id;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- ブラウザ（authenticated）からは呼ばせない
revoke execute on function public.allocate_list_items(uuid, uuid, int) from public, anon, authenticated;
revoke execute on function public.reassign_list_items(uuid, uuid, uuid, int) from public, anon, authenticated;
revoke execute on function public.enqueue_list_items(uuid, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- RPC: リスト別の数値
--   called / call_count / connected / appointments … このリストから作った発信タスクでの実績
--   unused / within_15d / d15_30 / over_30d       … 顧客の最終架電日（全タスク通算）によるクーリング区分
-- ---------------------------------------------------------------------
create or replace function public.call_list_metrics()
returns table (
  list_id uuid, total bigint, called bigint, call_count bigint, connected bigint, appointments bigint,
  unused bigint, within_15d bigint, d15_30 bigint, over_30d bigint
)
language sql stable security definer set search_path = public as $$
  with rc as (
    select t.list_id, r.customer_id, count(*) as calls,
           bool_or(r.connection_status = 'connected') as conn,
           bool_or(r.result_status = 'appointment') as appo
      from public.call_records r
      join public.call_tasks t on t.id = r.task_id
     where t.list_id is not null
     group by t.list_id, r.customer_id
  )
  select i.list_id,
         count(*),
         count(rc.customer_id),
         coalesce(sum(rc.calls), 0)::bigint,
         count(*) filter (where rc.conn),
         count(*) filter (where rc.appo),
         count(*) filter (where c.last_called_at is null),
         count(*) filter (where c.last_called_at >= now() - interval '15 days'),
         count(*) filter (where c.last_called_at < now() - interval '15 days' and c.last_called_at >= now() - interval '30 days'),
         count(*) filter (where c.last_called_at < now() - interval '30 days')
    from public.call_list_items i
    join public.customers c on c.id = i.customer_id
    left join rc on rc.list_id = i.list_id and rc.customer_id = i.customer_id
   where public.is_admin()
   group by i.list_id;
$$;
