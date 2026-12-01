-- =====================================================================
-- AIスクリプトブラッシュアップ
--   スクリプト編集画面の「AIスクリプトブラッシュアップ」で、過去の通話（文字起こし）を AI が分析し、
--   新しい分岐・よくある質問の回答・セリフの改善案を作る。その実行履歴と結果を残す
--   改善案はここに保存するだけで、スクリプトへの反映は管理者が画面で選んで行う
-- 何度実行しても同じ結果になるように書いている
-- =====================================================================

create table if not exists public.script_brushup_runs (
  id uuid primary key default gen_random_uuid(),
  script_id uuid not null references public.scripts(id) on delete cascade,
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  params jsonb not null default '{}'::jsonb,   -- 対象期間など
  stats jsonb not null default '{}'::jsonb,    -- 分析した通話の件数・アポ数・引き継ぎ数など（サーバーで集計）
  result jsonb,                                -- AI の分析結果（summary / findings / proposals）
  error text,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists script_brushup_runs_script_idx on public.script_brushup_runs (script_id, created_at desc);

-- 通話内容を含むため管理者だけが読める（書き込みはサーバーの service_role のみ）
alter table public.script_brushup_runs enable row level security;
drop policy if exists script_brushup_runs_admin on public.script_brushup_runs;
create policy script_brushup_runs_admin on public.script_brushup_runs for select to authenticated
  using (public.is_admin());
revoke all on public.script_brushup_runs from anon;

-- 分析対象の通話を探すための索引
create index if not exists call_records_script_idx on public.call_records (script_id, started_at desc) where script_id is not null;

-- アポの商談日時（終話後に文字起こしから AI が読み取る）
alter table public.call_records add column if not exists appointment_at timestamptz;
alter table public.call_records add column if not exists appointment_note text;
