# AI Agent Management Platform（Agent Hub）個人向けMVP

AIエージェントの「作る・配る・縛る・見張る・止める」を1か所で管理する、個人利用向けのMVPです。
企画構想案 V1.3 の Phase 1（台帳・カタログ・工房・審査フロー・受払）を、PCブラウザ向けのWebUIとローカルPostgreSQLで実装しています。

- **主WebUI（添付サンプル + 実DBブリッジ）**: https://agenthub-mvp.mirai-dx-platform.com
  - 添付の `AI Agent Management Platform オフラインサンプル V1.2.html` の11画面・操作・デザインをそのまま使用。
  - データは **ローカルPostgreSQL（Agent Hub API）** に接続: エージェント台帳・審査・利用申請・貸出・監査ログ・通知。
  - 原本HTMLは `/raw` で配信（SHA-256一致）。`/` は配信時に `db-bridge.js` を注入します。
  - 反映される操作: 利用申請・承認/却下・返却・段階審査・緊急停止（1体/同一版/全体）・再開・工房の提出と再提出。取り下げは未対応。
  - 参照できるデータはロールごとに個別APIと同じ範囲。
  - 本番表示: 左メニューはDBとつながる7画面（ダッシュボード・カタログ・工房・審査・受払・監査ログ・緊急停止）だけ。権限・ポリシー／実行監視／脆弱性一斉調査／資産台帳はデモのため表示しません。
  - 計測していない値（本日の実行・関所の実行数・緊急の脆弱性・実行回数・実行の推移）、自動解説デモ、異常・改ざんのシミュレーションは表示しません。
  - 最初の案内画面は本番向けの文章で、表示している7画面の機能だけを紹介します。
  - 全メニューの確認結果は `docs/verification/2026-12-04-webui-menus.md`。
- **実DB版コンソール（作成→審査→公開、申請→鍵、停止→再開）**: https://agenthub-console.mirai-dx-platform.com
  - Cloudflare Tunnel → Vite preview → Fastify API → ローカルPostgreSQL。架空Seedのみ。
- データはすべて架空のSeedです。実データ・個人情報は含みません。

## 今すぐ試す

### 主WebUI（サンプル + DB）
1. https://agenthub-mvp.mirai-dx-platform.com を開き、Cloudflare Access のメール認証を通る
2. 最初の案内画面でロールを選び、「利用を開始する」を押す
3. 左メニューの7画面は**DBのデータ**で表示される
4. 右上のロール切替で6ロールを切り替え、S04の承認・S05の申請承認・S09の停止を操作するとDBが更新される

### 実DB版コンソール（実データの流れ）
1. https://agenthub-console.mirai-dx-platform.com/login を開く
2. 「佐藤 基盤」＋PIN `1234` でログイン
3. カタログで「社内文書QA」を開き、利用目的を入れて申請
4. ログアウトして「鈴木 承認」または「佐藤 基盤」でログインし、「受払・承認」で承認（L2以上は基盤管理者のみ）
5. 作成→審査は「田中 開発」→「高橋 守」→「鈴木 承認」→「佐藤 基盤」の順

## 機能

- エージェント台帳: 責任者・代わりの人・版・リスクレベル・状態
- 工房（S03）: テンプレート→基本情報→指示・知識→道具→安全装置→テスト→提出の7ステップ
- 自動チェック7項目とサンドボックステスト6種（提出内容のルール判定）
- 段階審査（S04）: L0/L1は業務→最終、L2はセキュリティ審査、L3は試験運用、L4は最終承認2名
- カタログと利用申請（S02/S05）: 承認時に短期鍵を一度だけ発行、返却・失効
- 緊急停止（S09）: 1体/版/全体、停止時の鍵失効、再開
- 監査ログ（S10）: 追記専用＋SHA-256ハッシュ鎖、改ざん検知、CSV出力
- ダッシュボード（S01）、ロール別ナビゲーション、ライト/ダークテーマ

## 本番構成

- 本番URL: https://agenthub.kensan1969.workers.dev （Cloudflare Access で所有者のみ。受入結果は `docs/verification/2026-12-04-production.md`）

本番は Cloudflare Worker（静的配信と `/api` の中継）と、この PC 上の API・PostgreSQL（本番用DB）で構成する（`docs/adr/0003-production-architecture.md`、`docs/deployment.md`「本番」）。本番ではデモのエージェント・申請と共通PINを使わない（アカウントの氏名はSeedと同じ架空の名前で、PINは乱数）。主WebUI は、コンソールでログインしたアカウントで使う。

## 構成

```
apps/api        Fastify + node-postgres のAPI（TypeScript）
apps/web        Vite + React のSPA（PCブラウザ、1024px以上）
apps/web/functions  Cloudflare Pages Functions（/api をトンネル先APIへ転送。旧Preview用）
apps/edge       本番 Worker（主WebUI・/console・/api の中継）
packages/shared API・UI・テスト共通の契約（ロール、レベル、承認ルート、検証ルール）
docs            要件・UI設計・API・DB・テスト・配備・ADR・Backlog・検証記録
apps/api/db     Migration・Seed・DB検証
```

## 必要環境

- Node.js 22 以上 / pnpm 10
- PostgreSQL 16 以上（ローカル）
- 任意: Cloudflare アカウント（Preview配備）、cloudflared（Tunnel）

## セットアップ

```bash
pnpm install

# 専用DB（初回のみ。既存DBを初期化しない）
createdb agenthub_mvp
createdb agenthub_test

pnpm db:migrate
pnpm db:seed
pnpm db:verify

pnpm dev:api     # http://127.0.0.1:19750
pnpm dev:web     # http://127.0.0.1:19751 （/api は API へプロキシ）
```

環境変数（`.env.example` 参照。値はコミットしない）:

| 名前 | 用途 |
| --- | --- |
| `PORT` / `HOST` | APIの待受（既定 19750 / 127.0.0.1） |
| `DATABASE_URL` | 検証DBの接続文字列。未指定時は `PGHOST`/`PGDATABASE`/`PGUSER` |
| `TEST_DATABASE_URL` / `TEST_PGDATABASE` | 自動テスト用DB |
| `SESSION_SECRET` | セッション署名用（32文字以上）。既定値は開発専用 |
| `CORS_ORIGINS` / `CORS_ORIGIN_SUFFIX` | 直接アクセスを許可するOrigin |
| `COOKIE_SECURE` | HTTPS配備で `1`（未指定でもHTTPSリクエスト時はSecure） |
| `LOGIN_RATE_LIMIT_MAX` | ログイン試行の上限（既定10回/分） |
| `APP_MODE` | `demo`（既定）/ `production`（本番。デモPINの案内と内部エラー文を出さない） |

## デモログイン

| ログイン | 名前 | ロール |
| --- | --- | --- |
| `admin` | 佐藤 基盤 | 基盤管理者 |
| `developer` | 田中 開発 | エージェント開発者 |
| `security` | 高橋 守 | セキュリティ担当 |
| `approver` | 鈴木 承認 | 承認者 |
| `user` | 山田 太郎 | 利用者 |
| `auditor` | 伊藤 監査 | 監査担当 |

PINは全員 `1234`（デモ専用）。ログイン画面にも案内を表示します。

## 検証

```bash
pnpm typecheck
pnpm lint
pnpm test                    # 60件（ドメイン14 / API 23 / 整合性・参照範囲9 / ログイン制限2 / 本番設定12）
pnpm audit                   # 開発依存を含む脆弱性監査
pnpm build                   # コンソールのビルド + 本番 Worker のビルドと wrangler dry-run
pnpm --filter @agenthub/web test:e2e       # 実DB版コンソールのUI E2E 10件（API/Web起動が必要）
pnpm --filter @agenthub/web test:e2e:sample  # サンプルUI×DBブリッジのE2E 13件（API 19760 / サンプル 19762 が必要）
pnpm --filter @agenthub/api e2e:preview    # Preview API 19ステップ
```

- API/UI E2E: `docs/verification/2026-12-04-preview-api-e2e.md`、`docs/verification/2026-12-04-ui-e2e.md`
- 空DB再現・DB復旧: `docs/verification/2026-12-04-clean-rebuild.md`、`docs/verification/2026-12-04-db-restore.md`
- スクリーンショット: `docs/verification/screenshots/`

## 制限（MVP）

- 認証はデモ（架空ユーザー＋PIN）。Microsoft Entra ID連携はしていません。
- サンドボックステストは提出内容のルール判定であり、LLMの実行結果ではありません。
- MCPゲートウェイ・実行基盤・脆弱性調査・外部通知は未実装です（`docs/backlog.md`）。
- ステージング（Preview）は架空データ専用です。本番は別のDB・API・URLで構成します（「本番構成」）。
- 主WebUIはサンプルのUIにDBブリッジを注入しています。ポリシー・実行監視・脆弱性調査・資産台帳・実行統計はデモデータのままです。
- 3つの公開ホストはCloudflare Access（メールのワンタイムPIN、許可リスト）で保護しています。通過した人はデモPINの自動ログインでデモDBを操作できるため、実データは置きません。
- CI（`.github/workflows/ci.yml`）はPRと`main`で実行します。`main`は`verify`と`security`の成功をマージの必須条件にしています（管理者は迂回できる設定です）。
- OpenDesign は `http://127.0.0.1:5173` で起動できます（`docs/deployment.md`）。公開TunnelはAPIが無認証のため停止しています。

## ドキュメント

- `docs/requirements.md` — 目的・主要フロー・受入条件・対象外
- `docs/ui-design.md` — 画面・状態・デザイントークン（承認済み）
- `docs/api.md` — API契約
- `docs/db.md` — Schema・状態遷移・監査ハッシュ鎖・再現手順
- `docs/security.md` — セキュリティ確認と残存リスク
- `docs/test.md` / `docs/ui-test-plan.md` — テスト計画と結果
- `docs/deployment.md` — Cloudflare Preview/Tunnel 手順
- `docs/backlog.md` — 本番向け改善項目
- `docs/adr/` — 設計判断（アーキテクチャ、UI設計承認）
