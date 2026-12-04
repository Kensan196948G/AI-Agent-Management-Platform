# 添付サンプル V1.2 の100%配信 検証記録（2026-12-04）

## 目的

ユーザー指示「添付ファイルのWebUI内容に100%あわせる（ダミーデータ内在OK）」に基づき、添付の
`AI Agent Management Platform オフラインサンプル V1.2.html` を**改変せずそのまま**主WebUIとして配信する。

## 配信構成

| 用途 | URL | 実体 |
| --- | --- | --- |
| **主WebUI（100%サンプル）** | https://agenthub-mvp.mirai-dx-platform.com/ | `apps/web/sample/index.html`（添付のverbatimコピー） |
| 実DB版コンソール | https://agenthub-console.mirai-dx-platform.com/ | `apps/web/dist`（React、/api→API） |
| API | https://agenthub-api-mvp.mirai-dx-platform.com/api/health | Fastify（PostgreSQL） |
| Pages | `agenthub-mvp.pages.dev`（Deployment `4c07ab03`） | サンプルをそのまま配信 |

## 同一性の確認

- 添付ファイル SHA-256: `54ebf753579d2a72fde4ea36201dfe7ebf5f0b6f3f97de6e8365f3dc63113ed2`
- リポジトリ `apps/web/sample/index.html`: **同一ハッシュ**
- 公開URL `https://agenthub-mvp.mirai-dx-platform.com/` の応答本文: **同一ハッシュ**
- `cmp` によるバイト比較: 一致

```text
$ curl -s https://agenthub-mvp.mirai-dx-platform.com/ | sha256sum
54ebf753579d2a72fde4ea36201dfe7ebf5f0b6f3f97de6e8365f3dc63113ed2  -
```

## 画面の動作確認（公開URL）

初回表示のウェルカムモーダル（「音声と字幕で自動解説を見る」/「自分で操作する」）を確認し、
「自分で操作する」からアプリへ入り、11画面すべての遷移を確認した。
（2026-12-04 追記: 主WebUIでは案内画面の文章を本番向けに差し替え、ボタンは「利用を開始する」になった。本記録は原本の配信確認の記録。）

| 画面 | ハッシュ | 確認 |
| --- | --- | --- |
| ダッシュボード | `#/dash` | 表示 |
| エージェントカタログ | `#/catalog` | 表示 |
| エージェント工房 | `#/lab` | 表示 |
| 審査・最終承認 | `#/flow` | 表示 |
| 受払・承認 | `#/lend` | 表示 |
| 権限・ポリシー | `#/policy` | 表示 |
| 実行監視 | `#/monitor` | 表示 |
| 監査ログ | `#/audit` | 表示 |
| 緊急停止 | `#/kill` | 表示 |
| 脆弱性一斉調査 | `#/scan` | 表示 |
| 資産台帳・設定 | `#/assets` | 表示 |

- ロール切替（基盤管理者/開発者/承認者/セキュリティ/監査/利用者）とダミーデータがそのまま動作する。
- サンプルは外部通信・外部アセットを持たない完全オフラインの単一HTML（`script src` / `link href` / `video` なし）。

## 実DB版コンソールの再検証

主WebUIをサンプルに切り替えた後も、実DB版は別ホストで動作する。

- `E2E_BASE_URL=https://agenthub-console.mirai-dx-platform.com` で Playwright E2E **10/10 PASS**（48.8秒）
- `GET https://agenthub-console.mirai-dx-platform.com/` → 200
- `GET .../api/health` → 200 `{status:ok, db:ok}`
- `pnpm db:verify` → `ok: true`、監査鎖 valid（46件）

## 注意

- 主WebUI（サンプル）はダミーデータのみで、実DBとは接続していない。実データの操作はコンソール版で行う。
- サンプルには認証がない（オフラインのデモ）。公開URLのまま誰でも閲覧できる。
- サンプルは改変していないため、当プロジェクトの実装（Reactコンソール）とは別物として扱う。


## 追記（DBブリッジ導入後）

- 原本は `/raw` で配信しており、SHA-256は添付と一致したまま。
- `/` は配信時に `db-bridge.js` を注入するため応答HTMLのハッシュは変わるが、UI（マークアップ・CSS・サンプル本体のJS）は改変していない。
- DB接続の検証は `docs/verification/2026-12-04-sample-db-bridge.md`。
