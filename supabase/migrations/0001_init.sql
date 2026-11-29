-- =====================================================================
-- AIハイブリッド＆人間直接架電システム（CRM・再架電機能付き）初期スキーマ
-- =====================================================================
create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
-- users（管理者・オペレーター）: auth.users と同じ id を使う
-- ---------------------------------------------------------------------
create table if not exists public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique not null,
  name text not null default '',
  role text not null default 'operator' check (role in ('admin', 'operator')),
  max_channels int not null default 3,
  is_checked_in boolean not null default false,
  status text not null default 'offline' check (status in ('idle', 'ringing', 'talking', 'offline')),
  active_session_token text,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- operator_groups / operator_group_members（グループ発信編成）
-- ---------------------------------------------------------------------
create table if not exists public.operator_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  ring_mode text not null default 'round_robin' check (ring_mode in ('round_robin', 'ring_all')),
  created_at timestamptz not null default now()
);

create table if not exists public.operator_group_members (
  group_id uuid not null references public.operator_groups(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  primary key (group_id, user_id)
);

-- ---------------------------------------------------------------------
-- customers（顧客マスタ・電話番号で名寄せ）
-- ---------------------------------------------------------------------
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  phone_number text unique not null,
  company_name text not null default '',
  contact_name text not null default '',
  custom_fields jsonb not null default '{}'::jsonb,
  latest_status text not null default 'uncalled'
    check (latest_status in ('uncalled', 'no_answer', 'absent', 'send_materials', 'callback', 'appointment', 'ng')),
  call_count int not null default 0,
  last_called_at timestamptz,
  next_call_scheduled_at timestamptz,
  memo text not null default '',
  is_blacklisted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists customers_latest_status_idx on public.customers (latest_status);
create index if not exists customers_last_called_at_idx on public.customers (last_called_at);
create index if not exists customers_blacklisted_idx on public.customers (is_blacklisted);

-- ---------------------------------------------------------------------
-- scripts / script_nodes / script_faqs
-- ---------------------------------------------------------------------
create table if not exists public.scripts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  industry text not null default '',
  call_type text not null default 'individual' check (call_type in ('individual', 'group')),
  status text not null default 'published' check (status in ('draft', 'published')),
  initial_node_id uuid,
  default_voice_id text,
  voice_settings jsonb not null default '{"speed": 1.05, "stability": 0.5, "similarity_boost": 0.75}'::jsonb,
  settings jsonb not null default '{"ring_timeout_sec": 14, "max_total_sec": 600, "max_ai_sec": 200, "max_operator_sec": 400, "no_response_timeout_sec": 6, "max_timeout_retries": 2}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.script_nodes (
  id uuid primary key default gen_random_uuid(),
  script_id uuid not null references public.scripts(id) on delete cascade,
  node_type text not null default 'play_audio' check (node_type in ('play_audio', 'transfer', 'hangup')),
  name text not null default '',
  transcript_text text not null default '',
  audio_url text,
  mulaw_base64_cache text,
  allow_barge_in boolean not null default true,
  append_hold_audio boolean not null default false,
  auto_tag text,
  position_x float not null default 0,
  position_y float not null default 0,
  exits jsonb not null default '[]'::jsonb,
  fallback_node_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists script_nodes_script_idx on public.script_nodes (script_id);

create table if not exists public.script_faqs (
  id uuid primary key default gen_random_uuid(),
  script_id uuid not null references public.scripts(id) on delete cascade,
  title text not null default '',
  keywords text[] not null default '{}',
  transcript_text text not null default '',
  audio_url text,
  mulaw_base64_cache text,
  post_action text not null default 'return_previous' check (post_action in ('return_previous', 'transfer', 'goto_node')),
  target_node_id uuid
);
create index if not exists script_faqs_script_idx on public.script_faqs (script_id);

-- ---------------------------------------------------------------------
-- call_tasks（発信タスク）
-- ---------------------------------------------------------------------
create table if not exists public.call_tasks (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  ai_mode text not null default 'ai_hybrid' check (ai_mode in ('ai_hybrid', 'human_direct')),
  script_id uuid references public.scripts(id) on delete set null,
  enable_live_transcription boolean not null default true,
  caller_id_number text,
  carrier_mode text not null default 'twilio_pstn' check (carrier_mode in ('byoc_sip', 'twilio_pstn')),
  ring_timeout_sec int not null default 14,
  call_mode text not null default 'individual' check (call_mode in ('individual', 'group')),
  owner_user_id uuid references public.users(id) on delete set null,
  operator_group_id uuid references public.operator_groups(id) on delete set null,
  concurrent_channels int not null default 3,
  status text not null default 'paused' check (status in ('draft', 'running', 'paused', 'archived')),
  start_at timestamptz,
  end_at timestamptz,
  created_at timestamptz not null default now(),
  constraint call_tasks_script_required check (ai_mode = 'human_direct' or script_id is not null)
);
create index if not exists call_tasks_status_idx on public.call_tasks (status);

-- ---------------------------------------------------------------------
-- task_leads（タスク別発信キュー）
-- ---------------------------------------------------------------------
create table if not exists public.task_leads (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.call_tasks(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  phone_number text not null,
  company_name text not null default '',
  contact_name text not null default '',
  custom_fields jsonb not null default '{}'::jsonb,
  call_status text not null default 'pending'
    check (call_status in ('pending', 'calling', 'connected', 'unconnected', 'blacklisted')),
  created_at timestamptz not null default now(),
  unique (task_id, customer_id)
);
create index if not exists task_leads_task_status_idx on public.task_leads (task_id, call_status);

-- ---------------------------------------------------------------------
-- call_records（通話履歴）
-- ---------------------------------------------------------------------
create table if not exists public.call_records (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references public.call_tasks(id) on delete set null,
  lead_id uuid references public.task_leads(id) on delete set null,
  customer_id uuid not null references public.customers(id) on delete cascade,
  script_id uuid,
  ai_mode text not null default 'ai_hybrid' check (ai_mode in ('ai_hybrid', 'human_direct')),
  twilio_call_sid text unique,
  phone_number text not null,
  company_name text not null default '',
  assigned_operator_id uuid references public.users(id) on delete set null,
  carrier_mode text,
  connection_status text not null default 'not_called' check (connection_status in ('connected', 'unconnected', 'not_called')),
  end_reason text check (end_reason in ('normal', 'no_answer_timeout', 'invalid_number', 'robot', 'customer_hangup')),
  handoff_status text not null default 'not_triggered'
    check (handoff_status in ('not_triggered', 'triggered_unanswered', 'transferred', 'transfer_failed', 'direct_connected')),
  result_status text check (result_status in ('no_answer', 'absent', 'send_materials', 'callback', 'appointment', 'ng')),
  follow_up_status text not null default 'unfollowed' check (follow_up_status in ('unfollowed', 'followed')),
  duration_sec int not null default 0,
  operator_talk_sec int not null default 0,
  estimated_cost_jpy numeric not null default 0,
  recording_url text,
  transcript_full jsonb not null default '[]'::jsonb,
  ai_summary text,
  operator_memo text,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists call_records_started_idx on public.call_records (started_at desc);
create index if not exists call_records_customer_idx on public.call_records (customer_id, started_at desc);
create index if not exists call_records_task_idx on public.call_records (task_id);
create index if not exists call_records_active_idx on public.call_records (ended_at) where ended_at is null;

-- ---------------------------------------------------------------------
-- updated_at 自動更新
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists customers_touch on public.customers;
create trigger customers_touch before update on public.customers
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- auth.users 作成時に public.users を自動作成（最初の1人は admin）
-- ---------------------------------------------------------------------
create or replace function public.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_role text;
begin
  v_role := coalesce(new.raw_user_meta_data->>'role', null);
  if v_role is null then
    if exists (select 1 from public.users) then v_role := 'operator'; else v_role := 'admin'; end if;
  end if;
  insert into public.users (id, email, name, role, max_channels, expires_at)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
    v_role,
    coalesce((new.raw_user_meta_data->>'max_channels')::int, 3),
    nullif(new.raw_user_meta_data->>'expires_at', '')::timestamptz
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ---------------------------------------------------------------------
-- RPC: 発信対象リードを排他的に確保（ダイヤラー用）
-- ---------------------------------------------------------------------
create or replace function public.claim_task_leads(p_task_id uuid, p_limit int)
returns setof public.task_leads
language plpgsql security definer set search_path = public as $$
begin
  return query
  update public.task_leads tl
     set call_status = 'calling'
   where tl.id in (
     select l.id from public.task_leads l
      where l.task_id = p_task_id and l.call_status = 'pending'
      order by l.created_at
      limit p_limit
      for update skip locked
   )
  returning tl.*;
end $$;

-- RPC: 文字起こしを原子的に追記
create or replace function public.append_transcript(p_record_id uuid, p_entry jsonb)
returns void language sql security definer set search_path = public as $$
  update public.call_records
     set transcript_full = coalesce(transcript_full, '[]'::jsonb) || jsonb_build_array(p_entry)
   where id = p_record_id;
$$;

-- RPC: 通話終了時に顧客の架電回数・最終架電日時・最新ステータスを更新
create or replace function public.sync_customer_after_call(p_customer_id uuid, p_status text, p_called_at timestamptz)
returns void language sql security definer set search_path = public as $$
  update public.customers
     set call_count = call_count + 1,
         last_called_at = greatest(coalesce(last_called_at, p_called_at), p_called_at),
         latest_status = coalesce(p_status, latest_status)
   where id = p_customer_id;
$$;

-- RPC: タスク別リード件数集計
create or replace function public.task_lead_stats()
returns table (task_id uuid, call_status text, cnt bigint)
language sql stable security definer set search_path = public as $$
  select task_id, call_status, count(*) from public.task_leads group by task_id, call_status;
$$;

-- ---------------------------------------------------------------------
-- RLS: ログイン済みユーザー（社内スタッフ）のみ読み書き可
-- サーバー（Twilio Webhook・ダイヤラー）は service_role でRLSをバイパス
-- ---------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.operator_groups enable row level security;
alter table public.operator_group_members enable row level security;
alter table public.customers enable row level security;
alter table public.scripts enable row level security;
alter table public.script_nodes enable row level security;
alter table public.script_faqs enable row level security;
alter table public.call_tasks enable row level security;
alter table public.task_leads enable row level security;
alter table public.call_records enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.users where id = auth.uid() and role = 'admin');
$$;

-- users: 全員閲覧可、自分の行は更新可（チェックイン等）、管理者は全行更新可
drop policy if exists users_select on public.users;
create policy users_select on public.users for select to authenticated using (true);
drop policy if exists users_update_self on public.users;
create policy users_update_self on public.users for update to authenticated
  using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());
drop policy if exists users_delete_admin on public.users;
create policy users_delete_admin on public.users for delete to authenticated using (public.is_admin());

do $$
declare t text;
begin
  foreach t in array array['operator_groups','operator_group_members','customers','scripts','script_nodes','script_faqs','call_tasks','task_leads','call_records']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_all', t);
    execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)', t || '_all', t);
  end loop;
end $$;

-- 一般ユーザーが自分のロール・期限を書き換えられないようにする
create or replace function public.protect_user_columns() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.role := old.role;
    new.max_channels := old.max_channels;
    new.expires_at := old.expires_at;
    new.email := old.email;
  end if;
  return new;
end $$;
drop trigger if exists users_protect on public.users;
create trigger users_protect before update on public.users
  for each row execute function public.protect_user_columns();

-- ---------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['call_records','call_tasks','customers','users']
  loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Storage バケット（非公開。再生は署名付きURLで行う）
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('script-audios', 'script-audios', false)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('call-recordings', 'call-recordings', false)
on conflict (id) do nothing;

drop policy if exists "staff read script audios" on storage.objects;
create policy "staff read script audios" on storage.objects for select to authenticated
  using (bucket_id in ('script-audios', 'call-recordings'));
