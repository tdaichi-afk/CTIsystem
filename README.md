# CallSync（AIハイブリッド＆人間直接 架電システム・CRM・再架電機能付き）

既存の他プロジェクトとは独立した、クラウドCTI／オートコールシステムです。

- **2つの架電モード**
  - 🤖 **AIハイブリッド架電**: 事前録音音声（ElevenLabs）をAI分岐で再生 → Deepgram でリアルタイム文字起こし → オペレーターが「📞 電話を代わる」で即座に有人切替
  - 🎧 **人間のみ直接架電（AIなし）**: 自動発信し、相手が出た瞬間に空きオペレーターのブラウザ通話へ直結（文字起こし・録音・AI要約は ON/OFF 可）
- **ビジュアル分岐エディタ**（`@xyflow/react`）でトークスクリプトをカードと矢印で作成・複製
- **ElevenLabs 一括音声生成**（電話回線規格 8kHz μ-law）
- **Twilio 自動発信**（BYOC 国内SIPトランク／通常回線、14秒未応答カット、留守電即切り）
- **顧客管理（CRM）**: 電話番号で名寄せ、ステータス・最終架電日・タスクで絞り込み → ワンクリック再架電タスク作成、顧客詳細から1クリック発信
- **複数オペレーター**: チェックイン管理、グループ発信（順番着信／一斉着信）、通話履歴の UTF-8 BOM 付き CSV 出力

---

## 構成

```
.
├── src/                     Next.js 15（App Router）: 画面 + API Routes（Vercel 等にデプロイ）
│   ├── app/(app)/           画面（/, /customers, /scripts, /tasks, /operator, /records, /settings）
│   ├── app/api/             ElevenLabs・Twilio Webhook・CRM再架電・CSV入出力 API
│   ├── components/          UI 部品、Twilio ブラウザ通話プロバイダ
│   └── lib/                 Supabase・Twilio・Claude・CSV・μ-law ユーティリティ
├── server/                  常時起動の Node サーバー（Fly.io / Railway / VPS 等）
│   └── src/
│       ├── media-server.ts  Twilio Media Streams（WebSocket）: 音声再生・AI分岐・文字起こし・留守電即切り
│       └── dialer.ts        2秒間隔の自動発信スケジューラ
└── supabase/migrations/   0001: 全テーブル・RPC・RLS・Realtime・Storage / 0002: リスト管理・割り振り・オペレーター権限
```

Vercel では WebSocket の長時間接続を維持できないため、音声中継とダイヤラーは `server/` に分けています。

### 通話の流れ

| モード | 発信 | 応答時の TwiML | その後 |
| --- | --- | --- | --- |
| AIハイブリッド | `server/dialer.ts` が `calls.create` | `/api/twilio/voice` → `<Connect><Stream>` | `media-server.ts` が録音音声を再生し、キーワード → Claude で次のカードへ。代電カード到達でオペレーター画面に通知、「電話を代わる」で `/api/twilio/takeover` が `<Dial><Client>` に切替 |
| 人間直接 | 同上 | `/api/twilio/direct-connect` → `<Start><Stream>`（文字起こし）+ `<Dial><Client>` | 空きオペレーターのブラウザが自動応答。空きがいなければダイヤラーが新規発信を止める |
| 顧客詳細から1クリック | ブラウザの Twilio Device | `/api/twilio/client-outbound`（TwiML App） | 顧客へ `<Dial><Number>`（BYOC 時は `<Sip>`） |

終話時は `/api/twilio/status` が `call_records`・`task_leads`・`customers`（最新ステータス・架電回数・最終架電日時）を同期し、原価を計算、文字起こしがあれば Claude で要約を保存します。録音は `/api/twilio/recording` が Supabase Storage（`call-recordings`）へ保存します。留守電は Twilio の非同期 AMD（`/api/twilio/amd`）と、通話開始5秒以内の定型フレーズ検知（`media-server.ts`）の両方で即切断します。

---

## セットアップ

### 1. 依存関係

```bash
npm install
npm --prefix server install
cp .env.example .env   # 値を埋める
```

### 2. Supabase

1. プロジェクトを作成し、SQL Editor で `supabase/migrations/` の SQL を番号順（`0001_init.sql` → `0002_call_lists.sql` → `0003_callnexus_sync.sql` → `0004_usage_fee.sql` → `0005_script_brushup.sql`）に実行（または `supabase db push`）
2. Authentication → Providers で Email を有効化（サインアップは無効化推奨）
3. Authentication → Users から最初のユーザーを作成 → **最初の1人は自動で管理者**になります。以降のオペレーターはアプリの「設定」から追加します
4. `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` を `.env` に設定

### 3. Twilio

1. 電話番号を購入し `TWILIO_PHONE_NUMBER` に設定（日本の番号は住所・本人確認が必要）
2. Account → API keys で API Key を作成し `TWILIO_API_KEY` / `TWILIO_API_SECRET` に設定
3. Voice → TwiML Apps で TwiML App を作成し、**Voice Request URL** を `https://<アプリのURL>/api/twilio/client-outbound`（POST）に設定 → SID を `TWILIO_TWIML_APP_SID` に
4. BYOC を使う場合は BYOC Trunk を作成し、`TWILIO_USE_BYOC=true`・`TWILIO_BYOC_TRUNK_SID`・`TWILIO_BYOC_SIP_DOMAIN` を設定（タスクで「BYOC 国内IP回線」を選ぶと使われます）
5. Webhook は Twilio 署名を検証します（`TWILIO_VALIDATE_SIGNATURE=true`）。`NEXT_PUBLIC_APP_URL` は Twilio から見える公開 URL と完全一致させてください

### 4. 音声・AI

- `ELEVENLABS_API_KEY`: ボイス一覧（クローン音声含む）と TTS（`eleven_multilingual_v2`、`ulaw_8000`）
- 音声認識（リアルタイム文字起こし・日本語）: 既定は **ElevenLabs Scribe**（`STT_PROVIDER=elevenlabs`、`server/` に `ELEVENLABS_API_KEY` が必要。音声の読み上げと同じキー）。モデルは `ELEVENLABS_STT_MODEL`（既定 `scribe_v3_live`。話の内容から話し終わりを予測する。`scribe_v2_realtime` にすると無音の長さで区切る）、無音で区切る秒数は `ELEVENLABS_VAD_SILENCE_SECS`（既定 0.4）。電話の音声（8kHz μ-law）をそのまま 0.1 秒ずつ送り、スクリプトの反応ルート・よくある質問のキーワード（最大50語）を「聞き取りやすくする言葉」（keyterms）として渡します。音声は米国で処理されます（地域を変えるときは `ELEVENLABS_STT_URL`）
- `DEEPGRAM_API_KEY`（任意・予備）: ElevenLabs に接続できない・始められないときに自動で切り替える先。`STT_PROVIDER=deepgram` で最初から Deepgram にもできます。モデルは `DEEPGRAM_MODEL`（既定 `nova-3`、接続できなければ nova-2）
- `ANTHROPIC_API_KEY`: 分岐判定（キーワードで決まらない時のみ）と終話後要約。モデルは `ANTHROPIC_MODEL`（既定 `claude-haiku-5-5`）

### 5. 起動（開発）

```bash
npm run dev            # http://localhost:3000
npm run server:dev     # ws://localhost:8080/media-stream + ダイヤラー
```

Twilio から届くように、ngrok 等で 3000 と 8080 を公開し、`NEXT_PUBLIC_APP_URL` と `MEDIA_STREAM_WS_URL`（`wss://.../media-stream`）を設定します。

### 6. デプロイ

- **Web**: Vercel 等。環境変数は `.env.example` の全項目
- **server/**: 常時起動できる環境（Fly.io / Railway / Cloud Run の min-instances=1 / VPS）。`server/Dockerfile` を利用できます。必要な環境変数: Supabase（URL・service role）、Twilio（SID・Token・番号・BYOC）、`ELEVENLABS_API_KEY`（音声認識）、`DEEPGRAM_API_KEY`（任意・予備）、`ANTHROPIC_API_KEY`、`NEXT_PUBLIC_APP_URL`、`PORT`。ダイヤラーを止めたいインスタンスは `DISABLE_DIALER=true`
- ダイヤラーは1インスタンスで動かしてください（複数起動してもリード確保は排他ですが、同時発信数の計算が重複します）

---

## 使い方

1. **スクリプト**（/scripts）: 作成 → カード追加・矢印接続 → ボイス選択 → 「🎙 全カードの音声を一括作成」 → 公開
2. **リスト管理・割り振り**（/lists、管理者のみ）: リスト名をつけて CSV を一括アップロード → メンバーにチェックして「均等割り」または件数指定で割り振り。割り振り済みの分は自動割り振りの対象外。「変更」で未発信分を別メンバーへ移動・未割り振りに戻せます。リスト別に架電済み数・架電回数・クーリング（未使用／15日以内／15〜30日前／30日以上前）・アポ・獲得率を表示
3. **タスク**（/tasks）: 「タスクを作成」で架電モード・回線・タイムアウト・同時発信数を選び、CSV をドラッグ＆ドロップ → 「開始」
4. **オペレーター**（/operator）: チェックインして待機。AI 通話の引き継ぎ要求に「📞 電話を代わる」、人間直接の着信は自動接続。終話後にステータスとメモを登録
5. **顧客管理**（/customers）: 「担当者不在」「後日再架電」などのタブで絞り込み → チェック → 「再架電タスクを作成」（人間直接モードがおすすめ）。顧客詳細から「📞 今すぐ直接電話をかける」
6. **通話履歴**（/records）: 条件で絞り込み → 録音再生・CSV 一括ダウンロード・「この条件で再架電タスクを作成」

権限: オペレーターには「スクリプト」「設定」「リスト管理」は表示されず（URL を直接開いてもダッシュボードへ戻ります）、「発信タスク」は自分に割り振られたもの（1人用は担当者本人、グループは所属メンバー）だけが表示されます。DB の RLS でも同じ制限をかけています。

### AIスクリプトブラッシュアップ

スクリプト編集画面の「✨ AIスクリプトブラッシュアップ」で、過去の通話の文字起こしを AI（Claude）が分析し、改善案を作ります。目的は「アポを増やす」「人が対応する範囲を減らす」の2つです。

- 分析する通話: そのスクリプトで AI ハイブリッド架電し、つながって相手が話した通話（直近30／60／90／180日）。オペレーターが代わった通話・アポになった通話・AI 対応中に切られた通話を優先して読みます（5件以上必要）
- 改善案の種類: よくある質問の追加（オペレーターが毎回同じように答えていた質問を録音の回答にする）、分岐の追加（当てはまる分岐がなかった反応に新しいルートやカードを作る）、切り返しの追加、キーワードの追加（取りこぼしていた言い回し）、セリフの修正
- 断り文句への切り返し: 既存のお断りルートに、1回だけの切り返しカードを入れます。もう一度断られたら元の行き先（終話など）へ進みます。「二度とかけないで」「迷惑」などのはっきりしたお断りは、切り返さずに元の行き先へ進むルート（強制割込）が自動で付きます
- アポ獲得まで録音で進める流れ: 前向きな反応のあと「日程の打診（今週／来週などの2択）→ 時間帯 → 日程の確定（終話・結果「アポ」を記録）」のカードをつなげて提案します。流れのカードでは、想定外の返事はオペレーターへ代わります。録音の途中でも、オペレーターはいつでも「📞 電話を代わる」で代われます
- 商談日時の自動記録: 結果が「アポ」になった通話は、終話後に AI（`ANTHROPIC_MODEL`）が文字起こしから商談日時を読み取り、通話記録（`appointment_at` / `appointment_note`）に保存します。通話履歴・顧客の履歴・通話履歴 CSV に「商談日時」として表示し、CallNexus へ送るときは会話内容の先頭に「商談日時: …」と入れます
- 回答に使う事実は、スクリプトとオペレーターが実際に話した内容だけを使います。それ以外の事実が必要なものは「要事実確認」と表示し、セリフに【要確認：○○】と入ります
- 改善案は自動では反映されません（反映するかは人が選びます）。選んで「スクリプトに反映」→ 内容を確認して「保存」→「🎙 全カードの音声を一括作成」の順で使います
- 分析は数分かかり、画面を閉じても続きます。結果はスクリプトごとに保存され、次に開いたときにも表示されます（`script_brushup_runs`、管理者のみ閲覧可）
- 料金: 1回の分析で Claude Opus 5.5 に通話記録を最大約15万文字渡します（目安 1回 100〜200円程度。通話が少なければもっと安くなります）。モデルは `ANTHROPIC_BRUSHUP_MODEL`、渡す量は `BRUSHUP_MAX_CHARS` で変えられます

### 分岐をテスト

スクリプト編集画面の「分岐をテスト」で、お客様の返事を文字で入れると、通話中と同じ順番（よくある質問 → 反応ルートのキーワード → AI の判定 → 想定外の行き先）で判定し、次に流れるカードと、どのキーワード・判定で決まったかを表示します。編集中（未保存）の内容で試せ、音声は流れず何も保存しません。「録音の途中にかぶせて話した場合」も試せます。

### 録音中の返事

割り込みを許可していないカードの録音中にお客様が話した言葉は、捨てずに残します。録音を流している間に判定を始めておき、流し終わったらすぐ次のカードへ進みます（強制割込のルートは録音を止めてすぐ進みます）。

### 利用料金

- 通話ごとの利用料金 ＝ 推定通話原価（通話分数を1分単位で切り上げ × 回線の単価 ＋ AI 区間の分数 × AI の単価。単価は環境変数 `COST_PER_MIN_TWILIO_PSTN` / `COST_PER_MIN_BYOC_SIP` / `COST_PER_MIN_AI`）
- 「利用料金」画面（/usage）: 月別に、メンバー別・リスト別（カテゴリー ／ リスト名）の発信数・接続数・通話時間・利用料金を表示し、CSV で出力できます。管理者は全員分、オペレーターは自分の分だけ
- ダッシュボードに本日の利用料金、通話履歴・CSV に通話ごとの利用料金を表示
- CallNexus へ架電結果を送るとき「システム利用料」列として一緒に送ります（CallNexus 側でシステム利用料が「従量」のメンバーの KPI・報酬に反映）

### CallNexus（架電管理ツール）との連携

- **架電結果を送る（毎日21時・自動）**: Vercel Cron（`vercel.json`、`0 12 * * *` UTC = 21:00 JST）が `/api/cron/callnexus-sync` を呼び、未送信の終話済み通話を CallNexus に送ります。CallNexus 側でアポ・KPI が更新されます。送った通話には送信日時を記録し、二重に送りません。/lists の「今すぐ送信」で手動送信も可能
  - ステータスの対応: 不在→不在、担当者不在→担当者不在、資料送付→資料送付、再架電→再架電、アポ→アポ、NG→NG（結果未登録は、つながった通話＝再架電／つながらない通話＝不在）
  - CallNexus の「サービス」は、リストごとに /lists の「CallNexus サービス ✎」で設定（未設定なら `CALLNEXUS_DEFAULT_SERVICE`。どちらもなければ送信を保留）
- **リスト連携（CallNexus → CTIsystem）**: CallNexus のアプローチリストで絞り込み、「CallSyncへ連携」でカテゴリー（初期値はクライアント名）とリスト名をつけて送ると、ここに未割り振りのリストとして追加されます。CallNexus に入っている項目（法人番号・資本金・市区町村・エリアランク・最新ステータス・NG理由・架電回数・架電履歴・会話内容・AI判定など）は顧客詳細のカスタム項目に入ります（受け口 `POST /api/integrations/callnexus/lists`、`CALLNEXUS_SYNC_TOKEN` で認証）。ステータスや NG 設定での自動の除外はしません（CallNexus 側で絞り込んでから送る運用）。CallNexus の最終架電日はクーリングに反映
- **リスト管理の並び**: カテゴリー → リスト名の順に表示。カテゴリーは CSV アップロード時や「✎」で設定でき、空欄は「未分類」
- **CallSync から CallNexus のデータは読みに行きません**。CallNexus → CallSync はリスト連携（CallNexus のボタン）、CallSync → CallNexus は架電結果の送信だけです。担当者を CallNexus の KPI に紐付けるには、CallSync のメンバー名を CallNexus のオペレーター名と同じにしてください
- 環境変数: `CALLNEXUS_URL`、`CALLNEXUS_SYNC_TOKEN`（CallNexus の `CTI_SYNC_TOKEN` と同じ値・32文字以上）、`CALLNEXUS_DEFAULT_SERVICE`（任意）、`CRON_SECRET`（Vercel が Cron 呼び出し時に付けるトークン）

CSV の列: `電話番号`（必須）、`会社名`、`担当者`。他の列は顧客のカスタム項目として保存。UTF-8 / Shift_JIS 対応。

---

## 注意事項

- 推定原価は `.env` の `COST_PER_MIN_*`（円/分）から計算する概算です。実際の請求は各サービスの管理画面で確認してください。
- 通話録音・文字起こしを行う場合は、必要に応じて相手への告知や社内規程の整備を行ってください。電話勧誘には特定商取引法等の規制があります。
- 開発に参加する方は [CONTRIBUTING.md](./CONTRIBUTING.md) を参照してください。
