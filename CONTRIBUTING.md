# チーム開発ガイド

## 基本の流れ

1. `main` から作業ブランチを作る（例: `feature/operator-memo`、`fix/csv-import-sjis`）
2. 小さめの単位でコミットし、GitHub に push
3. Pull Request を作成（テンプレートに沿って記入）
4. CI（型チェック・ビルド）が緑になり、1名以上のレビュー承認後に `main` へマージ

`main` への直接 push は避けてください。GitHub の Settings → Branches で `main` にブランチ保護（PR必須・CI必須）を設定することを推奨します。

## メンバーの追加

GitHub リポジトリの **Settings → Collaborators** から招待します。

アプリのオペレーターアカウントは、管理者がアプリの **設定 → オペレーター** から追加します（GitHub とは別です）。

## 開発環境

- 各自で Supabase の開発用プロジェクト（または `supabase start` のローカル環境）を用意し、本番のキーは共有しないでください。
- `.env` は Git に含めません。`.env.example` をコピーして使います。
- Twilio の Webhook を受けるには ngrok 等で `NEXT_PUBLIC_APP_URL` と `MEDIA_STREAM_WS_URL` を外部公開 URL にします。開発中は `TWILIO_VALIDATE_SIGNATURE=false` にすると URL 変更時も動きます。

## データベース変更

- 既存のマイグレーションは書き換えず、`supabase/migrations/0002_xxx.sql` のように**新しいファイルを追加**します。
- PR の説明に、適用が必要なマイグレーションを明記してください。

## ディレクトリの担当目安

| 領域 | 場所 |
| --- | --- |
| 画面 | `src/app/(app)/...`, `src/components/` |
| API・Twilio Webhook | `src/app/api/...`, `src/lib/` |
| 音声中継・AI分岐・ダイヤラー | `server/src/` |
| DB | `supabase/migrations/` |
