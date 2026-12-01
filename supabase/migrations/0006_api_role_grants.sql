-- =====================================================================
-- API ロールへのテーブル権限
--   新しく作った Supabase プロジェクトでは、public のテーブルに API 用ロール
--   （service_role / authenticated）の権限が自動で付かないことがある。
--   そのままだとサーバー（service_role）も含めてすべての読み書きが 403 になるため、明示的に付ける。
--   - service_role: サーバー専用（Vercel・Fly.io）。全テーブルを読み書きできる
--   - authenticated: ログイン中の利用者。読み書きできる行は各テーブルの RLS ポリシーで絞る
--   - anon（未ログイン）には付けない
-- 何度実行しても同じ結果になるように書いている
-- =====================================================================

grant usage on schema public to service_role, authenticated;

grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- これから作るテーブルにも同じ権限を付ける
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;

-- ブラッシュアップの結果は管理者が読むだけ（書き込みは service_role のみ。0005 の方針を維持）
do $$
begin
  if to_regclass('public.script_brushup_runs') is not null then
    revoke insert, update, delete on public.script_brushup_runs from authenticated;
    revoke all on public.script_brushup_runs from anon;
  end if;
end $$;
