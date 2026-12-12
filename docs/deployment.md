# 配備（Cloudflare Preview）

## 構成（検証済み）

```text
ブラウザ
  │ https://agenthub-mvp.mirai-dx-platform.com      ← 主WebUI: 添付サンプルV1.2 + DBブリッジ
  │   Cloudflare Tunnel（agenthub-mvp）→ 127.0.0.1:19752（静的サーバ + /api プロキシ）
  │     ├ /        : サンプルHTML + db-bridge.js を注入
  │     ├ /raw     : 原本HTML（SHA-256一致）
  │     └ /api/*   : 127.0.0.1:19750 Fastify API → PostgreSQL
  │
  │ https://agenthub-console.mirai-dx-platform.com  ← 実DB版コンソール
  │   Cloudflare Tunnel（agenthub-mvp）→ 127.0.0.1:19751 Vite preview
  │     └ /api/* → 127.0.0.1:19750 Fastify API → ローカル PostgreSQL（agenthub_mvp）
  │
  │ https://agenthub-api-mvp.mirai-dx-platform.com  ← API単体の疎通確認用
  │ https://agenthub-mvp.pages.dev                   ← Pages: サンプルを配信（本ホストからは到達不可）
```

- Preview は架空データ専用。本番DB・実データには接続しない。
- PostgreSQL のポートはインターネットへ公開しない（Tunnel は Web と API のみ）。
- 認証はデモ（PIN 4桁）。CookieはHTTPSリクエスト時に `Secure` を付与する。

## 構築済みのリソース

| 項目 | 値 |
| --- | --- |
| Cloudflare アカウント | `4f1e888469df7e0b896bb4e211b12633` |
| Tunnel 名 / ID | `agenthub-mvp` / `8c8c31f6-8fd1-441e-9b35-5f6ef24393e7` |
| 主WebUI ホスト名 | `agenthub-mvp.mirai-dx-platform.com`（→ 127.0.0.1:19752、サンプル） |
| コンソール ホスト名 | `agenthub-console.mirai-dx-platform.com`（→ 127.0.0.1:19751） |
| API ホスト名 | `agenthub-api-mvp.mirai-dx-platform.com`（→ 127.0.0.1:19750） |
| Tunnel 設定 | `/home/kensan/.cloudflared/agenthub-mvp-config.yml`（600） |
| Pages プロジェクト | `agenthub-mvp` |
| Pages 配備 | Deployment `4c07ab03`（サンプルをそのまま配信） |
| DB | `agenthub_mvp`（ローカル、架空Seed） |

## 確認結果（2026-12-04）

| 確認 | 結果 |
| --- | --- |
| `GET https://agenthub-mvp.mirai-dx-platform.com/` | 200。応答本文のSHA-256が添付と一致（`docs/verification/2026-12-04-sample-verbatim.md`） |
| サンプル11画面の遷移 | すべて表示（`#/dash`〜`#/assets`） |
| `GET https://agenthub-console.mirai-dx-platform.com/` | 200 |
| `GET .../api/health` | 200 `{status:ok, db:ok}` |
| UI E2E（コンソール） | **10/10 PASS**（`docs/verification/2026-12-04-ui-e2e.md`） |
| API E2E（Tunnel） | **19/19 PASS**（`docs/verification/2026-12-04-preview-api-e2e.md`） |
| 確認後のDB | 再Seed済み（agents 7 / requests 3 / leases 2 / audit 46） |

## 起動手順（ローカル）

```bash
# 1) API（PostgreSQLは起動済みのこと）
cd apps/api && LOGIN_RATE_LIMIT_MAX=200 npx tsx src/index.ts     # 127.0.0.1:19750

# 2) 主WebUI: サンプル + DBブリッジ（/api をプロキシ）
node scripts/sample-preview.mjs                                   # 127.0.0.1:19752

# 3) コンソール（実DB版。ビルド済みのdistを配信。 /api をAPIへプロキシ）
cd apps/web && npx vite preview --port 19751 --host 127.0.0.1

# 4) Tunnel（サンプル・コンソール・APIの3ホストを配信）
cloudflared --config /home/kensan/.cloudflared/agenthub-mvp-config.yml tunnel run agenthub-mvp

# 5) Pagesへ再配備する場合（サンプルを配信）
cd apps/web/sample && npx wrangler pages deploy . --project-name=agenthub-mvp --branch=preview --commit-dirty=true
```

## 更新の反映（Preview）

マージだけでは配備されません。Previewは作業用ではない本体チェックアウトから起動しています。

1. 本体チェックアウトの `main` を `git pull --ff-only` で更新し、`pnpm install --frozen-lockfile`。
2. APIを再起動（`tsx` はwatchなし）。`db-bridge.js` は要求ごとに読み直すため再起動不要。
3. 戻すときは直前のcommitをチェックアウトしてAPIを再起動。今回の変更にMigrationはない。

## アクセス制限（Cloudflare Access）

| 項目 | 値 |
| --- | --- |
| アプリ名 / ID | `agenthub-preview` / `9ef77f2a-c6bd-4aa3-aaa7-59a963086126` |
| 対象 | `agenthub-mvp` / `agenthub-console` / `agenthub-api-mvp`（`.mirai-dx-platform.com`） |
| ログイン | メールのワンタイムPIN、セッション24時間 |
| 許可 | ポリシー `agenthub-preview-owner-only`（所有者1名。アドレスはCloudflare側で管理） |
| 戻し方 | アプリ `agenthub-preview` を削除する |

- 公開URLに対する自動確認（`SAMPLE_BASE_URL` / `E2E_BASE_URL` / `e2e:preview`）は認証で止まる。確認は127.0.0.1に対して行う。
- この表より前の「公開URLでの確認結果」は、制限を追加する前の記録。

## 本番（構築手順。設計は `docs/adr/0003-production-architecture.md`）

本番は、ステージング（上記の Preview）とは別の DB・API プロセス・Tunnel・URL を使う。

| 項目 | 値 |
| --- | --- |
| 公開URL | `https://agenthub.mirai-dx-platform.com`（Cloudflare Access で保護） |
| Worker | `apps/edge`（`wrangler.jsonc`、静的ファイルは `pnpm --filter @agenthub/edge build`） |
| API | この PC で `APP_MODE=production` の Fastify（127.0.0.1:19850） |
| DB | `agenthub_prod`（実行用ロールは最小権限。デモデータなし） |
| 経路 | Worker → Workers VPC サービス → 本番Tunnel → 127.0.0.1:19850 |
| 公開URL（実値） | `https://agenthub.mirai-dx-platform.com`（独自ドメイン。workers.dev は無効） |
| Tunnel | `agenthub-prod`（`c9f9f58d-a2d6-4f47-9888-0f432e2dd83c`、ローカル管理、QUIC） |
| Workers VPC サービス | `agenthub-prod-api`（`01a24151-2f41-74f2-9795-04b4e75b219b`、http 127.0.0.1:19850） |
| Access アプリ | `agenthub-production`（`d3804eec-b0f8-474b-a31e-85d5c90ff638`、[指定5アドレス限定](verification/2026-12-12-access.md)。対象は独自ドメインだけ。無効にした workers.dev を対象に残すと、認証後の戻り先が workers.dev になり画面が出ない） |
| 本番の設定・秘密 | この PC の `~/.config/agenthub/`（700。`prod.env`・`prod-pins.tsv`・`tunnel.json` は 600）。リポジトリには置かない |
| 起動 | systemd のユーザーサービス `agenthub-prod-api` と `agenthub-prod-tunnel`（PC 起動時と異常終了時に自動で起動。下記「本番の起動と自動起動」） |
| ログ | `~/.local/state/agenthub/`（`prod-api.log`・`prod-tunnel.log`） |
| 本番API のコード | マージ済み commit に固定した専用チェックアウト `/home/kensan/Projects/Business-Project/AgentHub-prod` |

手順（各段階の戻し方を併記）:

1. DB とロールを作り、`db:migrate` を実行する。初期化は `db:bootstrap-prod -- --pin-file <リポジトリ外の絶対パス>` で行う（相対パスとリポジトリ内は拒否される）。`db:seed` は本番DBへの投入を拒否する。戻し方: 作成直後の DB を削除する。
2. 本番API を次の環境変数で起動する。`APP_MODE=production`、`PORT=19850`、`PGDATABASE=agenthub_prod`（または `DATABASE_URL`）、`CORS_ORIGINS=<公開URL>`、`COOKIE_SECURE=1`。`CORS_ORIGIN_SUFFIX` は設定しない。本番モードでは、これらの不足・デモDB・デモアカウントの残存があると起動を拒否する。戻し方: プロセスを停止する。
3. 本番Tunnel と Workers VPC サービスを作る。`wrangler.jsonc` の本番設定に `vpc_services` と `API_ORIGIN` を加える。戻し方: VPC サービスと Tunnel を削除する。
4. Cloudflare Access アプリを先に作る（`agenthub.<サブドメイン>.workers.dev` を対象）。そのあと、マージ済みの commit から `wrangler deploy` で配備する。Access がない状態で公開しないこと。戻し方: `wrangler rollback`、または Worker を削除する。
5. 受入条件を確認し、`docs/verification` に記録する。確認するのは Access・health・`/raw` の SHA-256・ログイン・別 Origin からの拒否・監査鎖・ログイン回数制限。回数制限は、送信元ごとに数えられていることを `x-ratelimit-remaining` で確かめる。

注意:

- `CORS_ORIGIN_SUFFIX` は空にする。`.workers.dev` を指定すると、他人の workers.dev からの要求も許可されてしまう。
- 本番の PIN ファイル、DB のパスワード、Tunnel のトークンは、リポジトリにもログにも置かない。
- ステージングの主WebUI は、デモPIN による自動ログインのまま変えない。

### 本番の起動と自動起動

| 項目 | 値 |
| --- | --- |
| ユニット | `ops/systemd/agenthub-prod-api.service`・`agenthub-prod-tunnel.service`（`~/.config/systemd/user/` に置く） |
| 起動の契機 | PC 起動時（ユーザーの linger を有効にしておく）。API は異常終了時に5秒後に再起動（5分に5回まで）、Tunnel はネットワークが戻るまで10秒ごとに再試行 |
| 秘密 | ユニットには書かない。API は `~/.config/agenthub/prod.env`、Tunnel は `tunnel.yml`・`tunnel.json`（いずれも 600）を読む |
| ログ | `~/.local/state/agenthub/prod-api.log`・`prod-tunnel.log`（これまでと同じ） |

導入（この PC で1回だけ）:

1. 手動で起動したプロセスがあれば止める（同じポートを取り合わないように）。
2. 2つのユニットを `~/.config/systemd/user/` に置き、`systemctl --user daemon-reload` → `systemctl --user enable --now agenthub-prod-api agenthub-prod-tunnel`。
3. `curl http://127.0.0.1:19850/api/health` が 200、Tunnel のログに接続の登録が出ることを確かめる。

操作:

- 状態: `systemctl --user status agenthub-prod-api agenthub-prod-tunnel`
- 再起動（本番チェックアウトを新しい commit に進めたあと等）: `systemctl --user restart agenthub-prod-api`
- 自動起動をやめる: `systemctl --user disable --now agenthub-prod-api agenthub-prod-tunnel`（手動の `start-prod.sh` に戻せる）
- Node を更新したときは、API ユニットの `PATH` の版を合わせる。

### 本番のバックアップ（毎日）

| 項目 | 値 |
| --- | --- |
| スクリプト | `scripts/ops/backup-db.sh`（本番チェックアウトのものを使う。`pg_dump -Fc`、`pg_restore --list` で読めることを確かめてから保存） |
| 実行 | systemd のユーザータイマー `agenthub-backup.timer`（毎日 03:30。PC が止まっていた日は次の起動時に1回実行） |
| 保存先 | `~/.local/state/agenthub/backups/agenthub_prod-<UTC日時>.dump`（ディレクトリ 700、ファイル 600） |
| 保持 | 14日。ただし新しい順に7個は日数に関係なく残す |
| 検証 | CI でバックアップ → 別DBへ復元 → `db:verify` を毎回実行する |

導入（この PC で1回だけ。本番API・Tunnel の自動起動ではない）:

1. `ops/systemd/agenthub-backup.service` と `.timer` を `~/.config/systemd/user/` に置く。
2. `systemctl --user daemon-reload` のあと `systemctl --user enable --now agenthub-backup.timer`。ログイン前もタイマーが動くよう、ユーザーの linger を有効にしておく。
3. `systemctl --user start agenthub-backup.service` で1回実行し、保存先にファイルができたことを確かめる。

確認と復元:

- 実行結果は `journalctl --user -u agenthub-backup.service`、次回の予定は `systemctl --user list-timers agenthub-backup.timer`。
- 復元は、必ず別の DB へ戻して確かめてから入れ替える。`createdb <別DB>` → `pg_restore --no-owner -d <別DB> <ファイル>` → `PGDATABASE=<別DB> APP_MODE=production pnpm db:verify`（本番のデータはエージェント未登録でも正常。`APP_MODE` を付けないとデモの基準で「no agents seeded」と出る）。
- この PC には PostgreSQL のクライアントが複数の版ある。取得はサービスで `PGCLUSTER=16/main`（本番DBの版）に固定している。復元も同じく `PGCLUSTER=16/main` を付けて実行する（取得より古い版の `pg_restore` では読めない）。
- 止め方: `systemctl --user disable --now agenthub-backup.timer`。
- バックアップが成功すると、続けて PC の外へ複製する（次節）。

### PC の外への複製（毎日、バックアップの直後）

| 項目 | 値 |
| --- | --- |
| スクリプト | `scripts/ops/offsite-backup.sh`（最新のバックアップを age で暗号化 → R2 へ送る → 取り直して SHA-256 を照合。秘密鍵があれば復号して元と一致するかも確かめる。同じ物は送り直さない） |
| 実行 | `agenthub-offsite.service`（`agenthub-backup.service` の成功時に起動。`OnSuccess`） |
| 送り先 | Cloudflare R2 バケット `agenthub-prod-backups`（非公開。r2.dev とカスタムドメインは無効、場所 APAC） |
| 保持 | バケットのライフサイクル規則 `expire-14d`（14日で削除。途中で止まったアップロードは1日で破棄） |
| 認証 | Wrangler のログイン（OAuth）を使う。R2 用の新しい認証情報は作っていない。ログインが切れると失敗し、稼働確認で検出される |
| 暗号化の鍵 | 公開鍵 `~/.config/agenthub/backup-age-recipient.txt`、秘密鍵 `~/.config/agenthub/backup-age-key.txt`（600）。秘密鍵の控えを管理者が PC の外で保管する（PC を失ったときの復号に必要） |
| 記録 | `~/.local/state/agenthub/offsite.json`（最後に送った物・SHA-256） |

PC の外からの復元: R2 から `.dump.age` を取得 → `age -d -i <秘密鍵> -o <ファイル>.dump <ファイル>.dump.age` → 前節の手順で別DBへ復元して確かめる。

### 稼働確認（5分ごと）と停止中の案内

- `agenthub-healthcheck.timer`（起動3分後から5分ごと）で `scripts/ops/healthcheck.sh` を実行する。確かめるのは、本番API の health（production・DB 接続）、API と Tunnel のサービス、バックアップと PC 外への複製が26時間以内にあること。
- API のサービスが再起動の上限で止まっていたら、停止1回につき1度だけ起こし直す（待たずに投げ、結果は次回の確認で見る。復旧すると印を消す）。DB が使えないときは「DB に接続できない」と記録する。
- 結果は `~/.local/state/agenthub/healthcheck.json`。API の停止と復旧の切り替わりは `availability.log` に時刻付きで残る。問題があるとサービスが失敗になり、`systemctl --user status agenthub-healthcheck` で見える。
- API に届かないとき、Worker は `503`（`code: UPSTREAM`）を返し、主WebUI の上部に「現在、サーバーが停止しています。復旧すると自動で再開します」と表示する。復旧すると表示は消える。
- PC の電源・ネットワークが止まっている間は、この稼働確認も止まる（PC の外からの監視・通知はない）。

## 注意・制約

- `wrangler.toml` はリポジトリに置かない（ローカルポリシーでデプロイ定義の書込が禁止されているため）。Pages Functions は `apps/web/functions` に置き、環境変数はコード内の既定値（`API_ORIGIN`）で上書きする。
- Pages のカスタムドメイン（`agenthub-mvp.mirai-dx-platform.com` を Pages に紐付け）は、Cloudflare MCP のトークンに Pages Write がないため未実施。Pages は `*.pages.dev` のまま。
- 本ホストの外向きポリシーで `*.pages.dev` に到達できないため、Pages 側の機能確認は Tunnel 側の同一ビルドで代替した。
- Tunnel の credentials JSON は `~/.cloudflared` に置き、リポジトリへ含めない。
- Preview の公開範囲を変更する場合（Cloudflare Access の追加等）は別途承認を得る。
- 本番正式環境への配備、既存DNS/Accessポリシーの変更は行わない。


## OpenDesign（設計ツール）

- 起動: `cd /home/kensan/Projects/open-design && PATH=~/.nvm/versions/node/v24.15.0/bin:$PATH node tools/dev/bin/tools-dev.mjs start daemon web --web-port 5173`
- 停止: `... tools-dev.mjs stop`
- ローカルURL: `http://127.0.0.1:5173`（daemon は 40751）
- 公開Tunnel `ai-design.mirai-dx-platform.com` は、APIが無認証で公開されることを確認したため**停止**した（`530`）。外部公開する場合は Cloudflare Access を先に設定する。
- 本MVPの設計は添付のオフラインサンプルV1.2を基準に確定済み（`docs/ui-conformance.md`）。OpenDesignで設計変更する場合は再承認を得る。
