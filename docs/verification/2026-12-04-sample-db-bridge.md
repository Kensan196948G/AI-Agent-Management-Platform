# サンプルWebUI × 実DBブリッジ 検証記録（2026-12-04）

## 目的

添付のオフラインサンプル V1.2 の**画面・操作をそのまま**に、データだけをローカルPostgreSQL（Agent Hub API）へ接続する。
サンプル本体（`apps/web/sample/index.html`）は改変せず、配信時に `db-bridge.js` を注入する。

## 構成

```text
https://agenthub-mvp.mirai-dx-platform.com/
  Cloudflare Tunnel → 127.0.0.1:19752（scripts/sample-preview.mjs）
    ├ /              : サンプルHTML + <script src="/db-bridge.js" defer>
    ├ /raw           : 改変前のサンプルHTML（SHA-256 = 54ebf753…313ed2）
    ├ /db-bridge.js  : DBブリッジ
    └ /api/*         : 127.0.0.1:19750（Fastify）→ PostgreSQL
```

- `/raw` のSHA-256は添付と一致（原本性を保持）。
- `/` はUIとしてはサンプルそのまま。データ取得・書込だけをブリッジが行う。

## 参照（DB → サンプル）

| サンプル | DB | 備考 |
| --- | --- | --- |
| `S.agents` | `agents`（+ tools / knowledge / guards） | 状態・レベル・責任者・版・道具名をマップ。実行回数は0（実行基盤なし） |
| `S.requests`（新規登録） | `agents` + `review_steps` + `review_decisions` | S04の段階審査を`flow`配列に変換 |
| `S.requests`（利用申請） | `usage_requests` | 申請番号・目的・期間・状態 |
| `S.lendings` | `leases` | 貸出先・期限・状態 |
| `S.audit` | `audit_logs` | サンプルの検証ロジックに合わせてハッシュ鎖を再計算（原本の鎖はDB/コンソール側） |
| `S.notifs` | 審査中・申請中・停止中から生成 | |
| ポリシー / 実行監視 / 脆弱性調査 / 資産台帳 / 実行統計 | **サンプルのデモデータのまま** | DBスキーマなし・実行基盤なし |

## 書込（サンプル → DB）の検証

| 操作 | 画面 | 結果 |
| --- | --- | --- |
| 段階審査の承認（セキュリティ） | S04 | `review_steps.security` が approved、`review_decisions` に「高橋 守 / approved」、次の business が current |
| 利用申請 | S02カタログ | `usage_requests` に REQ-2026-0004（山田 太郎 / DBブリッジ経由）を作成 |
| 申請の承認・鍵発行 | S05受払 | REQ-2026-0004 が approved（鈴木 承認）、`leases` に LSE-2026-0003 を発行 |
| 緊急停止（1体） | S09 | AGT-2026-0001 が suspended、`suspended_at` 設定 |
| 工房の新規提出 | S03 | 新規エージェントが `in_review`（L1）で作成され、審査フローに載る |

いずれも操作後に画面がDBの再取得結果へ更新されることを確認した。

## 確認した制約

- サンプルの「監査ログの改ざんチェック」はサンプル独自のハッシュ式で検証するため、ブリッジは表示用に鎖を再計算する。DBの正規の監査鎖はコンソール（`/audit`）と `pnpm db:verify` で確認する。
- 工房の**修正（版更新）**はDBへは反映しない（新規提出のみ）。修正はコンソールで行う。
- 緊急停止の「全体」と「再開」はサンプルの確認モーダル/申請フローがあるため、DBへは反映しない（1体停止のみ）。
- ポリシー・実行監視・脆弱性調査・資産台帳はデモデータのまま。
- 公開URLのサンプルはデモPINで自動ログインするため、閲覧者がデモDBを操作できる。実データは置かず、外部公開する場合は Cloudflare Access を設定する。

## 実行結果（2026-12-04 15:00 JST 頃）

- 公開URL `https://agenthub-mvp.mirai-dx-platform.com/` で `window.__DB.source === 'db'`、agents 7 / requests 5 / lendings 2 / audit 47 を確認。
- コンソールエラーなし。
- `/raw` のSHA-256が添付と一致。
- 上記の書込5操作をUIから実行し、psqlでDBの変化を確認（検証後にDBを再Seed）。


## 自動E2E（2026-12-04 15:08〜15:10 JST）

`apps/web/e2e-sample/sample-bridge.spec.ts` を追加した。サンプルのUI要素（`data-act` / `data-in`）を操作し、
DBの変化をAPIで確認する。5件・直列実行。

| # | テスト | 確認内容 |
| --- | --- | --- |
| 1 | DBのデータが表示され、監査ログの検証が通る | agents 7 / review 2 / lendings 2、`S.ui.verify.ok === true`、pageerrorなし |
| 2 | S04 セキュリティ審査の承認 | `review_steps.security=approved`、business=current |
| 3 | S02→S05 利用申請・承認・鍵発行 | 申請が approved、lease が active |
| 4 | S09 緊急停止 | 対象agentが suspended |
| 5 | S03 工房の新規提出 | 新規agentが in_review |

実行結果:

- **専用DB（`agenthub_bridge_e2e`）**: 5/5 PASS（44.4秒）
- **公開Preview（`https://agenthub-mvp.mirai-dx-platform.com`）**: 5/5 PASS（51.9秒）
- Preview実行後、デモDBを再Seed（agents 7 / requests 3 / leases 2 / audit 46）。

再現手順（専用DB）:

```bash
createdb agenthub_bridge_e2e
PGDATABASE=agenthub_bridge_e2e pnpm db:migrate
PGDATABASE=agenthub_bridge_e2e pnpm db:seed
# 別端末1: テスト用API
cd apps/api && PGDATABASE=agenthub_bridge_e2e PORT=19760 LOGIN_RATE_LIMIT_MAX=200 \
  CORS_ORIGINS=http://127.0.0.1:19762 npx tsx src/index.ts
# 別端末2: サンプル配信
SAMPLE_PORT=19762 API_PORT=19760 node scripts/sample-preview.mjs
# 実行
pnpm --filter @agenthub/web test:e2e:sample
```

公開Previewに対して実行する場合:

```bash
PGDATABASE=agenthub_mvp pnpm db:seed --reset
cd apps/web && SAMPLE_BASE_URL=https://agenthub-mvp.mirai-dx-platform.com npx playwright test -c playwright.sample.config.ts
PGDATABASE=agenthub_mvp pnpm db:seed --reset   # 後片付け
```

注意: S04テストは「セキュリティ審査が現在の段階」であることを前提にするため、実行前にSeed状態へ戻す。
