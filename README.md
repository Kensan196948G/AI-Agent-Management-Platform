# AI Agent Management Platform（Agent Hub）個人向けMVP

AIエージェントの「作る・配る・縛る・見張る・止める」を1か所で管理する試作です。
企画構想案 V1.3 の Phase 1（台帳・カタログ・工房・審査フロー・受払）を、PCブラウザ向けのWebUIとローカルPostgreSQLで実装しています。

- 利用者: 情報システム（基盤管理者・セキュリティ担当）、承認者、開発者、監査担当、現場利用者
- 主要フロー:
  1. 作成 → 自動チェック → 段階審査 → 最終承認 → 公開（Agent ID発行）
  2. カタログ → 利用申請 → 承認 → 短期鍵の発行 → 返却
  3. 緊急停止（1体/版/全体）→ 鍵の失効 → 再開
- データはすべて架空のSeedです。実データ・個人情報は含みません。

## 構成

```
apps/api        Fastify + node-postgres のAPI（TypeScript）
apps/web        Vite + React のSPA（PCブラウザ、1024px以上）
apps/web/functions  Cloudflare Pages Functions（/api をトンネル先APIへ転送）
packages/shared API・UI・テスト共通の契約（ロール、レベル、承認ルート、検証ルール）
docs            要件・UI設計・API・DB・検証・Backlog
apps/api/db/migrations, db/scripts  Migration・Seed・DB検証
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
| `COOKIE_SECURE` | HTTPS配備で `1` |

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
pnpm test           # 32件（ドメイン14 / API 18）
pnpm build
pnpm test:e2e       # Playwright（主要3フロー）
```

`docs/test.md` に実行結果と証拠、`docs/verification/` に確認記録を保存します。

## 制限（MVP）

- 認証はデモ（架空ユーザー＋PIN）。Microsoft Entra ID連携はしていません。
- サンドボックステストは提出内容のルール判定であり、LLMの実行結果ではありません。
- MCPゲートウェイ・実行基盤・脆弱性調査・外部通知は未実装です（`docs/backlog.md`）。
- 本番環境の変更は行いません。Previewは架空データ専用です。

## ドキュメント

- `docs/requirements.md` — 目的・主要フロー・受入条件・対象外
- `docs/ui-design.md` — 画面・状態・デザイントークン・OpenDesignの状況
- `docs/api.md` — API契約
- `docs/db.md` — Schema・状態遷移・監査ハッシュ鎖・再現手順
- `docs/test.md` — テスト計画と結果
- `docs/deployment.md` — Cloudflare Preview/Tunnel 手順
- `docs/backlog.md` — 本番向け改善項目
- `docs/adr/` — 設計判断
