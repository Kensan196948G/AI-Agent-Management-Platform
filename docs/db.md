# DB 設計・運用手順

対象: ローカル PostgreSQL（このホストは PostgreSQL 16.16）。専用DB `agenthub_mvp`（検証）と `agenthub_test`（自動テスト）。実データは入れない。

## 1. 接続と権限

- ローカルは Unix ソケット（peer認証）で接続する。`PGHOST=/var/run/postgresql`、`PGDATABASE=agenthub_mvp`、`PGUSER=<OSユーザー>`。
- CI は `TEST_DATABASE_URL` / `DATABASE_URL`（postgres サービス）を使う。
- パスワードやトークンはリポジトリ・ログ・Seedに含めない。`.env` は `.gitignore` 済み。

## 2. セットアップ（再現手順）

```bash
# 専用DB（初回のみ）
createdb agenthub_mvp
createdb agenthub_test

pnpm db:migrate     # 未適用のMigrationだけを適用
pnpm db:seed        # 未投入なら架空データを投入
pnpm db:verify      # 件数・整合性・監査ハッシュ鎖を検証（JSON出力）
```

- `--reset` は `agenthub_mvp` / `agenthub_test` のときだけ許可し、デモテーブルを初期化する。それ以外のDBでは拒否する。
- Seed は架空の利用者6名（PINはデモ値）、道具18、知識6、モデル3、エージェント7、審査ステップ、利用申請3、貸出2、監査ログ46件を投入する。
- 再実行時: データがあればスキップ。`--reset` 指定時のみ初期化して再投入する。

## 3. テーブル

| テーブル | 用途 | 主な制約 |
| --- | --- | --- |
| `app_users` | 架空の利用者とロール | `login` unique、role check |
| `sessions` | セッション（トークンはハッシュ） | `token_hash` unique、`expires_at` |
| `tools` | 審査済みの道具（MCP相当） | level 0〜4、approved |
| `knowledge_sources` | 審査済みの知識 | level 0〜4、pii |
| `ai_models` | 会社承認済みモデル | approved |
| `agents` | エージェント台帳 | `agent_id` unique、status check、version、content_hash |
| `agent_tools` / `agent_knowledge` / `agent_guards` | 設計内容 | 複合PK、CASCADE |
| `review_steps` | 承認ルートの各段階 | `(agent_id, agent_version, step_key)` unique |
| `review_decisions` | 段階ごとの判断 | decision check |
| `sandbox_tests` | 6種のルール判定結果 | `(agent_id, agent_version)` |
| `auto_checks` | 提出時の自動チェック7項目 | status pass/warn/fail |
| `usage_requests` | 利用申請 | `request_no` unique、status check |
| `leases` | 貸出と鍵（ハッシュ） | `lease_no` unique、status check |
| `audit_logs` | 監査ログ（ハッシュ鎖） | seq順、prev_hash/hash |

## 4. 状態遷移

```text
draft ──submit──▶ in_review ──final approved──▶ published ──suspend──▶ suspended
  ▲                   │                                                   │
  │                 reject                                                resume
  └──── rejected ◀────┘                                                   │
                                                                    published
published/suspended ──retire──▶ retired
```

- 差し戻し（`rejected`）は開発者が編集し、再提出で `version + 1`。
- 審査ステップ: `waiting → current → approved`、差し戻しで `rejected`。`publish` は最終承認後に自動で `approved`。
- リスクレベルは「道具と知識の最大レベル」。レベルで承認ルートが決まる（`packages/shared`）。

## 5. 監査ログのハッシュ鎖

- 追記時に `pg_advisory_xact_lock` で直列化し、直前の `hash` を取得する。
- `hash = sha256("agenthub-audit-v1|" + prev_hash + "|" + canonicalJson(payload))`。`canonicalJson` はキーをソートする。
- `GET /api/audit-logs/verify` が先頭から再計算し、`valid` / `firstInvalidSeq` を返す。改ざん検知のテストあり。

## 6. バックアップ・復旧（ローカル検証）

- 取得: `pg_dump -d agenthub_mvp -Fc -f /tmp/agenthub_mvp.dump`
- 復旧: 専用DBを作り直して `pg_restore -d agenthub_mvp /tmp/agenthub_mvp.dump`、その後 `pnpm db:verify`。
- 破壊的操作（DROP DATABASE / TRUNCATE）は専用DBかつ明示的な検証手順でのみ行う。本番相当のDBには実行しない。
