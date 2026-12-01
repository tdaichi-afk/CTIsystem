# CTIsystem 開発メモ（Claude・メンバー共通）

このリポジトリで作業する人と Claude が最初に読むメモです。機能の説明は README.md、チームの進め方は CONTRIBUTING.md を参照。
権限の設定（自動許可・要確認・禁止）は `.claude/settings.json` にあります。

## 構成
- 画面・API: Next.js 15（`src/`）→ **Vercel（東京 `hnd1`）**。`main` に入ると本番へ自動デプロイされる
- 音声中継・ダイヤラー: 常時起動の Node サーバー（`server/`）→ **Fly.io（東京 `nrt`）**、アプリ名 `ctisystem-voice`（`server/fly.toml`）
- DB・認証・Storage: **Supabase（東京）**。DB の変更は `supabase/migrations/` に新しい番号のファイルを追加する（既存ファイルは書き換えない）

## 絶対ルール
1. **Fly.io は常に1台だけ起動しておく（`fly scale count 1`）**
   - 2台以上になると自動発信（ダイヤラー）が二重に動き、同じ相手に重複して電話をかけてしまう
   - 0台にすると通話・自動発信が止まる。台数を変える操作（`fly scale`）は人間の承認を得てから
2. **`fly deploy` は稼働時間外に、必ず人間の承認を得てから実行する**
   - デプロイでサーバーが入れ替わると、通話中の電話がすべて切れる
   - 実行前に「いま通話中・自動発信中のものがないか」と「実行してよいか」を人間に確認する。`fly secrets set` も再起動を伴うので同じ扱い
3. **`git push`・`main` へのマージは、必ず人間の承認を得てから行う**
   - `main` への取り込みは Vercel 本番へ自動デプロイされる。作業はブランチを切り、Pull Request で取り込む（`main` へ直接 push しない）
4. **秘密情報をコード・ログ・チャットに出さない**
   - `.env` / `.env.local`、`SUPABASE_SERVICE_ROLE_KEY`、`TWILIO_AUTH_TOKEN`、`ANTHROPIC_API_KEY`、`ELEVENLABS_API_KEY`、`DEEPGRAM_API_KEY`、`CALLNEXUS_SYNC_TOKEN` などの値はコミットしない・`console.log` しない・チャットに貼らない
   - 新しい環境変数は `.env.example` に名前だけ（値は空かダミー）を追記する
5. **本番データを消さない**
   - `rm -rf`、`DROP TABLE`、`TRUNCATE` は使わない（`.claude/settings.json` で禁止）
   - 本番 DB への書き込み・削除・`supabase` コマンドの実行は、人間の明示的な指示があるときだけ

## 確認（PR を出す前に）
- Web: `npm run typecheck` と `npm run build`
- Server: `npm --prefix server run typecheck` と `npm --prefix server run build`
- CI（`.github/workflows/ci.yml`）も同じ内容を実行する

## その他
- 画面の文言・コメントは日本語。コミットメッセージも日本語で「何を変えたか」を書く
- 外部の AI / API モデル（音声認識・音声合成・LLM）を選ぶ・変えるときは、記憶に頼らずベンダーの最新ドキュメントで現行モデルを確認する
