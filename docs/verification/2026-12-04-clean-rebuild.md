# 空DBからの再現性確認（2026-12-04）

## 目的

「専用の空DB → Migration → Seed → アプリ起動 → 主要Read/Write」が再現できることを確認する。

## 手順と結果

```bash
createdb agenthub_rebuild_check
PGDATABASE=agenthub_rebuild_check pnpm db:migrate   # 001_init.sql 適用
PGDATABASE=agenthub_rebuild_check pnpm db:seed      # users6 / tools18 / knowledge6 / agents7 / requests3 / leases2 / audit46
PGDATABASE=agenthub_rebuild_check pnpm db:verify    # ok: true, audit chain valid (46)
PGDATABASE=agenthub_rebuild_check PORT=19752 npx tsx src/index.ts   # 別ポートで起動
PREVIEW_API_URL=http://127.0.0.1:19752 PGDATABASE=agenthub_rebuild_check pnpm --filter @agenthub/api e2e:preview
```

- API health: 200 `{status:ok, db:ok}`
- 主要3フローE2E: **19/19 PASS**
  - Agent ID は新規DBの連番で `AGT-2026-0005`
  - 監査鎖・鍵ハッシュ・再取得まで確認
- 実行時刻: 2026-12-04 13:50 JST

## 確認できたこと

- 空の専用DBからMigrationとSeedだけで初期状態を再構築できる。
- 同じコードで別ポートのAPIを起動し、3フローが最後まで通る。
- Seedは固定ID・冪等（既存データがあればスキップ、`--reset`は専用DB限定）。

## 残置物

- 検証用DB `agenthub_rebuild_check` と `agenthub_restore_check` は証跡として残置（架空データのみ）。
