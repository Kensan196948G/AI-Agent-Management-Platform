# ADR-0003: 本番構成（Cloudflare Worker + PC上のAPI・PostgreSQL）

- 日付: 2026-12-04
- 状態: 採用（ユーザーの数字選択で決定）

## 背景

全社方針は「Cloudflare（Pages／Workers）と Neon PostgreSQL を本番基盤とする」だが、ユーザーから「Neon は利用しない」と指示があった。
本番DBの置き場所と API の実行場所を、次の順に数字選択で決めた。

1. 本番DB: 「2. このPCの PostgreSQL を使う」（本番用に別DB `agenthub_prod`）。
2. API の実行場所: 当初は Workers 上で動かし、Hyperdrive 経由で DB に接続する案だった。試験で不可と判明したため、「1. API はこのPCで動かす」を選んだ。
3. 本番の主WebUI のログイン: 「1. コンソールでログインする」。

## 試験の結果（Workers 上の Fastify）

- `apps/api` の Fastify アプリを Workers（`nodejs_compat`）上で `app.inject()` に渡す Worker を作り、`wrangler dev` で確認した。
- バンドルはできた（圧縮後 460KB）。DB 接続（`pg` → Hyperdrive のローカル接続）と問い合わせも成功した。
- しかし Fastify 自体が実行時のコード生成（`new Function`）を使うため、Workers では `EvalError: Code generation from strings disallowed` になった。プラグインを登録すると応答しないまま止まった。
- 設定では回避できない。ルートを Hono 等へ移植する案は改修が大きいため、採らなかった。

## 決定

```text
利用者 ─ Cloudflare Access ─ Worker「agenthub」（*.workers.dev）
                               ├ /          主WebUI（サンプル原本 + db-bridge.js）
                               ├ /raw       サンプル原本
                               ├ /console/  管理コンソール（Vite SPA）
                               └ /api/*  ── Workers VPC ── 本番Tunnel ── PC上の本番API（Fastify）── agenthub_prod
```

- Worker は `apps/edge`。静的ファイルは `scripts/build-edge.mjs` で作る（主WebUI の注入はステージングと共通の `scripts/sample-inject.mjs`）。
- 本番API は `APP_MODE=production` で起動する。この設定では、デモPIN の案内と内部のエラー文を出さない。
- 本番DB にはデモデータを入れない。`db:bootstrap-prod` でマスタと6ロールのアカウントだけを作る。PIN は乱数で、本人だけが読めるファイルに出力する。
- 主WebUI は本番では、コンソールでログインしたアカウントを使う。ロールはそのアカウントに固定し、切り替えるにはログインし直す。ステージングは従来どおり、デモPIN による自動ログイン。
- 公開URL は `*.workers.dev` とする。独自ドメインと公開 DNS は変更しない。

## 影響とリスク

- PC と回線が止まると本番も止まる（DB と API が PC 上にあるため）。ユーザーの選択時に説明済み。
- 認証は4桁PIN のまま（実IdP は Backlog P1）。外側の境界は Cloudflare Access に頼る。
- Workers VPC はベータ版の機能である。
- ADR-0001 の「Workers は過剰」とした判断は、静的配信と中継に限って Worker を使う形に更新する。
