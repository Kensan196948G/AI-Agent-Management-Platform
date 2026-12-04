# 配備（Cloudflare Preview）

## 構成

```text
ブラウザ
  │ https://agenthub-mvp.pages.dev        （Cloudflare Pages: 静的SPA）
  │   └ /api/*  → Pages Function（同一オリジンでプロキシ）
  │                 │ https
  │                 ▼
  │        https://agenthub-api-mvp.mirai-dx-platform.com （Cloudflare Tunnel）
  │                 │
  │                 ▼
  │        127.0.0.1:19750 Fastify API → ローカル PostgreSQL (agenthub_mvp)
```

- Preview は架空データ専用。本番DB・実データには接続しない。
- PostgreSQL のポートはインターネットへ公開しない（Tunnel は API のみを公開）。
- 認証はデモ（PIN 4桁）。Preview は公開URLだが、データは架空で、書き込みはデモDBに限定される。

## 構築済みのリソース

| 項目 | 値 |
| --- | --- |
| Cloudflare アカウント | `4f1e888469df7e0b896bb4e211b12633` |
| Tunnel 名 | `agenthub-mvp` |
| Tunnel ID | `8c8c31f6-8fd1-441e-9b35-5f6ef24393e7` |
| API ホスト名 | `agenthub-api-mvp.mirai-dx-platform.com` |
| API オリジン | `http://127.0.0.1:19750` |
| Tunnel 設定 | `/home/kensan/.cloudflared/agenthub-mvp-config.yml`（600） |
| Pages プロジェクト | `agenthub-mvp` |
| DB | `agenthub_mvp`（ローカル、Seed済み） |

2026-12-04 時点の確認: `GET https://agenthub-api-mvp.mirai-dx-platform.com/api/health` → `200 {"status":"ok","db":"ok"}`。

## 起動手順（ローカル）

```bash
# 1) API（PostgreSQL は既に起動していること）
cd apps/api && npx tsx src/index.ts        # 127.0.0.1:19750

# 2) Tunnel
cloudflared --config /home/kensan/.cloudflared/agenthub-mvp-config.yml tunnel run agenthub-mvp

# 3) Web（開発時）
pnpm dev:web                               # 127.0.0.1:19751（/api プロキシ）

# 4) Preview 配備
pnpm build
cd apps/web && npx wrangler pages deploy dist --project-name=agenthub-mvp --branch=preview
```

## 注意

- `wrangler.toml` はリポジトリに置かない（ローカルポリシーでデプロイ定義の書込が禁止されているため）。Pages Functions は `apps/web/functions` に置き、環境変数はコード内の既定値（`API_ORIGIN`）と Cloudflare 側の設定で上書きする。
- Tunnel の credentials JSON は `~/.cloudflared` に置き、リポジトリへ含めない。
- Preview の公開範囲を変更する場合（Cloudflare Access の追加等）は別途承認を得る。
- 本番正式環境への配備、既存DNS/Accessポリシーの変更は行わない。
