# DB バックアップ・復旧ドリル（2026-12-04）

## 手順

```bash
pg_dump -d agenthub_mvp -Fc -f /tmp/agenthub_mvp_20261204.dump
createdb agenthub_restore_check
pg_restore -d agenthub_restore_check --no-owner /tmp/agenthub_mvp_20261204.dump
PGDATABASE=agenthub_restore_check pnpm --filter @agenthub/api db:verify
```

## 結果

- ダンプ: 62KB、SHA-256 `2f0fb409239f6f6566d3ff63eaf0852451c5f595ddcb46ba0ad2317866a8433a`
- 件数一致（ソース / 復元先）:
  - agents: 11 / 11
  - audit_logs: 102 / 102
  - leases: 6 / 6
  - review_steps: 45 / 45
- 復元先DBで `db:verify` → `ok: true`
  - 監査ハッシュ鎖 `valid: true`（102件、head `69cb61c8...43fc2`）
  - `published_without_code=0`、`orphan_current_steps=0`
- 復元先DB `agenthub_restore_check` は検証用に残置（本番データなし）。

## 確認できたこと

- 専用DBのバックアップから別DBへ復元でき、主要テーブルの件数と監査鎖が一致する。
- 取得だけでなく復元後の整合性まで確認した。

## 注意

- 復元先はローカルの専用検証DB。実データ・本番DBは含まない。
- 定期バックアップの自動化はBacklog（P3）。
