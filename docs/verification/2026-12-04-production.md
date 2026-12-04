# 検証記録: 本番の構築と受入（2026-12-04）

構成は `docs/adr/0003-production-architecture.md`、手順と ID は `docs/deployment.md`「本番」を参照。
本番インフラの作成と公開は、ユーザーの承認（数字選択「1. この内容で実行する」）に基づいて行った。

## 配備した版

| 項目 | 値 |
| --- | --- |
| Worker | `agenthub`（`https://agenthub.kensan1969.workers.dev`）、Version `143b1212-7805-4f33-ac9e-35161d56b743` |
| 配備元 | マージ済み commit `70768bad9106a976534f3105e3203416bd3a8476`（main の CI 成功後） |
| 本番API | 本番用チェックアウト（同じ commit）。API のコードは `7d77711`（PR #15）から変わっていない |
| 本番DB | `agenthub_prod`（migration 1件、本番初期化のみ） |

## 受入確認

| # | 確認 | 結果 | 根拠 |
| --- | --- | --- | --- |
| 1 | 未認証ではアプリに到達しない | 成功 | 全パス（画面・API・ログイン POST・偽の認証 Cookie）が Access のログインへ 302。プレビューURL は 404 |
| 2 | 本番API が本番DB に接続している | 成功 | health が `db: ok`、`mode: production`。接続ユーザー `agenthub_prod_app` / DB `agenthub_prod` |
| 3 | 原本の同一性 | 成功 | 本番から取得した `/raw` の SHA-256 `54ebf753…` が原本と一致。`/` には db-bridge.js が注入され、`/console/catalog` は 200 |
| 4 | 画面からのログイン | 成功 | ユーザーがブラウザで確認。メール認証 → ログイン画面 → 管理者でログイン → 主WebUI。本番API が Workers VPC 経由で要求を受信（login 200、me 200、bootstrap 200） |
| 5 | デモPINは使えない | 成功 | 共通PINのアカウントなし（`is_demo` 0件）。本番模擬環境で PIN 1234 が 401 になることを確認 |
| 6 | 実行用ロールの権限が最小 | 成功 | テーブルの作成・削除、監査ログの更新・削除・全削除、マイグレーション台帳の変更がすべて拒否される |
| 7 | 監査ログの整合 | 成功 | `db:verify` で valid（初期化・ログイン失敗1件・ログイン成功1件） |
| 8 | バックアップと復元 | 成功 | `pg_dump` から別DBへ復元し、件数と監査鎖が一致することを確認（別DBは削除済み） |
| 9 | CI | 成功 | PR #15・#16 と main の verify / security |
| 10 | 別 Origin からの POST が 403 | 成功 | 本番で `Origin: https://evil.example` のログイン POST が 403 |
| 11 | ログイン回数制限が送信元ごとに数えられる | 成功 | `x-ratelimit-remaining` が Worker 経由で 8 → 7、PC 内の直接接続（127.0.0.1）は別枠で 9。Workers VPC 経由でも送信元が届いている |
| 12 | Cookie の属性 | 成功 | 本番のログインで `Secure`・`HttpOnly`・`SameSite=Lax`。`/api/auth/me` が admin、ログアウトも 200 |

## 試行と判断の記録

- Fastify を Workers で動かす案は、試験で不可と判明した（3 Round）。API は PC で動かす方式に変えた（ユーザー選択）。
- `wrangler dev --remote` による経路の確認は「Error reloading remote server」で失敗した。代わりに、ユーザーのブラウザ確認と本番API のログで確認した。
- 管理者の初期PINはファイルで会話に添付した（ユーザー選択）。一時コピーは確認後に削除した。

## 運用上の注意

- PC または回線が止まると本番も止まる。自動起動は設定していない（ユーザー指示）。PC の再起動後は `~/.config/agenthub/start-prod.sh` を実行する。
- 本番の設定と秘密は `~/.config/agenthub/`、ログとバックアップは `~/.local/state/agenthub/` にある。
- 戻し方: Worker は `wrangler rollback` または削除。Access アプリ・VPC サービス・Tunnel は削除。本番API はプロセスを停止する。DB は上記のバックアップから復元する。

## 追記: 確認用トークンによる本番確認（2026-12-04、ユーザー承認「1. 確認し、終わったら削除」）

項目3・10・11・12 は、有効期限24時間の Access サービストークン `agenthub-prod-verify-20261204` と、本番の Access アプリにそのトークンだけを通す一時ポリシーを作って確認した。確認後、ポリシーとトークンを Cloudflare から削除し、手元の保存ファイルも削除した。現在の本番の Access は、所有者のみを許可する元のポリシーだけで、未認証の要求は 302 になる。確認の過程で、ログイン失敗3件、管理者のログインとログアウト各1件が監査ログに残っている。

## 追記: 本番URLの独自ドメイン化（2026-12-05、承認用 PR #19 をユーザー承認「1. マージする（Y）」でマージ）

| 確認 | 結果 | 根拠 |
| --- | --- | --- |
| 公開前の保護 | 成功 | 配備の前に Access アプリへ `agenthub.mirai-dx-platform.com` を追加。配備後、未認証の全パス（画面・API・ログイン POST・偽の認証 Cookie）が 302 |
| TLS | 成功 | 証明書 CN=mirai-dx-platform.com（Google Trust Services）、TLS 1.3 |
| 旧URL | 無効 | `agenthub.kensan1969.workers.dev` は 404（workers_dev 無効） |
| 本番API の許可 Origin | 変更 | `CORS_ORIGINS=https://agenthub.mirai-dx-platform.com` に変更して再起動。旧URL からの状態変更は 403 |
| 画面からのログイン | 成功 | ユーザーのブラウザで確認。Worker が独自ドメインの要求を処理し（200）、本番API が login 200・me 200・bootstrap 200 を返した |

配備したのは Worker Version `411407e1-c418-496d-965f-db6692054b34`（commit `52a0bf7`）。

不具合と対応（2 Round）: 最初、ユーザーの画面に「There is nothing here yet」（無効にした workers.dev の応答）が出た。Access アプリの対象に workers.dev が残っていたため、認証後の戻り先が workers.dev になっていた。Access の対象を独自ドメインだけにして解消した。

