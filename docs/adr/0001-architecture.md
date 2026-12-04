# ADR-0001: MVPのアーキテクチャ

- 日付: 2026-12-04
- 状態: 採用

## 背景

対象リポジトリは企画資料（HTML）のみで、実装・Git・remoteが存在しなかった。指示は DeepSeekHarness / GitHub / OpenDesign / Cloudflare / ローカルPostgreSQL を基本構成とし、個人利用のMVPを Preview 上で操作確認できるところまで求める。OpenDesign は本セッションで利用できない（未起動・認証未設定）。

## 決定

1. **モノレポ（pnpm workspaces）**: `apps/api`（Fastify + node-postgres）、`apps/web`（Vite + React）、`packages/shared`（zod契約・ロール・承認ルート・検証ルール）。
2. **DBはローカルPostgreSQL、ORMなし**。SQL Migrationを自前の小さなランナーで適用し、SeedはTypeScriptで冪等に投入する。監査ログのハッシュ鎖はDBのadvisory lockで直列化する。
3. **Previewは Cloudflare Tunnel + Pages**:
   - API: Tunnel `agenthub-mvp` → `127.0.0.1:19750`
   - Web: Cloudflare Pages（静的）+ Pages Functions `/api/*` プロキシ
4. **認証はデモ**（架空ユーザー＋PIN、scrypt、HttpOnlyセッションCookie）。実IdPはBacklog。
5. **サンドボックステストはルール判定**として実装し、UI/APIで「シミュレーション」であることを明示する。LLM実行はしない。
6. **監査ログは追記専用＋ハッシュ鎖**。`/api/audit-logs/verify` で改ざんを検知する。

## 検討した代替案

| 案 | 却下理由 |
| --- | --- |
| Next.js フルスタック（Cloudflare Workers） | WorkersからローカルPostgreSQLへ直接接続できない。Hyperdrive/Tunnel構成が増え、MVPには過剰 |
| Pages Functions内にAPIを実装 | ローカルPGへ到達できず、DBをD1へ置換する必要がある（指示の「ローカルPostgreSQL」と不一致） |
| Prisma等のORM | スキーマが小さく、Migration/Seedの再現性をSQLで明示する方が検証しやすい |
| Entra ID / Agent 365 連携 | 認証情報・テナントが未提供。MVPの範囲外 |
| OpenDesignでの画面生成 | 未起動・モデル認証なし。起動にはNode24と初回設定が必要で、既存サンプルで設計を代替（承認対象） |

## 影響

- APIはローカルプロセスに依存するため、ホスト停止時はPreviewも停止する。個人検証用として許容。
- Pages Functions のプロキシにより、ブラウザからは同一オリジンとなりCookieのSameSite制約を避けられる。
- デモ認証のため、Previewは公開URLだが架空データのみ。公開範囲の制限（Access等）はBacklog。
