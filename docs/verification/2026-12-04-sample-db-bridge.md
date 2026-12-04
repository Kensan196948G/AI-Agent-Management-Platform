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
