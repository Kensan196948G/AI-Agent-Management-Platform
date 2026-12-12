# テスト計画と結果

[個人認証・貸出と関連画面](verification/2026-12-12-release.md) を追加。API等86件、主WebUI 35件、コンソール19件。

[2026-12-12 のカタログ再検証](verification/2026-12-12-catalog.md) に、両画面の照合と関連フローの結果、再現方法を記載しました。

[2026-12-12 のP1修正と再検証](verification/2026-12-12-p1.md) でカタログ・工房・審査・受払の回帰試験を10件追加しました。

[2026-12-12 の主要3フローと試験用DB分離の検証](verification/2026-12-12-mvp.md) を参照してください。以下は2026-12-04の記録です。

## 環境

- ホスト: Ubuntu 24.04 / Node 22.22.3 / pnpm 10.34.9
- PostgreSQL 16.16（ローカル、専用DB `agenthub_mvp` / `agenthub_test`）
- API: `apps/api`（Fastify 5）
- 実行コマンドはリポジトリルートで実行。

## 実施済み

| 種別 | コマンド | 結果 |
| --- | --- | --- |
| 型検査 | `pnpm typecheck` | 成功（エラー0） |
| Lint | `pnpm lint` | 成功（エラー0、警告0に修正済み） |
| ドメインテスト | `pnpm test`（`test/domain.test.ts`） | 14件成功 |
| API統合テスト | `pnpm test`（`test/api.test.ts`） | 23件成功（L0/L4の承認ルートを追加） |
| Migration | `pnpm db:migrate` | `001_init.sql` 適用 |
| Seed | `pnpm db:seed` | users 6 / tools 18 / knowledge 6 / agents 7 / review_steps 30 / requests 3 / leases 2 / audit 46 |
| DB再現性 | `pnpm db:verify` | `ok: true`、監査ハッシュ鎖 `valid: true`（46件） |
| API疎通 | `GET /api/health` | 200 `{status:ok, db:ok}`（ローカル） |
| Tunnel疎通 | `GET https://agenthub-api-mvp.mirai-dx-platform.com/api/health` | 200 `{status:ok, db:ok}` |
| Pages配備 | `wrangler pages deploy` | 成功（Deployment `aa0220c0`、Functionsバンドル済み） |
| Pages Function疎通 | `GET /api/health`（Pages経由） | **未検証**（本ホストの外向きポリシーで `*.pages.dev` へ到達できない） |
| 依存監査 | `pnpm audit --prod` | **No known vulnerabilities found**（zod 4.6.7へ更新） |
| DB復旧 | `pg_dump` → `pg_restore` → `db:verify` | 復元先で件数一致・監査鎖 valid（`docs/verification/2026-12-04-db-restore.md`） |
| 空DB再現 | `createdb` → `db:migrate` → `db:seed` → API起動 → E2E | **19/19 PASS**（別DB・別ポート、`docs/verification/2026-12-04-clean-rebuild.md`） |
| UI E2E（ローカル） | `pnpm --filter @agenthub/web test:e2e` | **10/10 PASS**（31.6s） |
| UI E2E（コンソールPreview） | 同上（`E2E_BASE_URL=https://agenthub-console.mirai-dx-platform.com`） | **10/10 PASS**（48.8s、Cloudflare Tunnel→API→PostgreSQL） |
| サンプル原本の同一性 | `/raw` の応答SHA-256を添付と比較 | **一致**（`docs/verification/2026-12-04-sample-verbatim.md`） |
| サンプル×DBブリッジ（参照） | 公開URLで agents/requests/lendings/audit をDBから表示 | agents 7 / requests 5 / lendings 2 / audit 47（`docs/verification/2026-12-04-sample-db-bridge.md`） |
| サンプル×DBブリッジ（書込） | S04承認・S02申請・S05承認/鍵・S09停止・S03提出 | すべてDBに反映（同記録） |
| サンプル×DBブリッジ E2E（専用DB） | `pnpm --filter @agenthub/web test:e2e:sample` | **5/5 PASS**（44.4s、agenthub_bridge_e2e） |
| サンプル×DBブリッジ E2E（Preview） | `SAMPLE_BASE_URL=https://agenthub-mvp.mirai-dx-platform.com …` | **5/5 PASS**（51.9s、検証後に再Seed） |
| Preview API E2E | `pnpm --filter @agenthub/api e2e:preview` | **19/19 PASS**（Cloudflare Tunnel→API→PostgreSQL、`docs/verification/2026-12-04-preview-api-e2e.md`） |

## テストの内訳（37件）

- リスクレベル・承認ルート（L0/L2/L3/L4の段階、L4は2名）
- サンドボックステスト6種の合否、書き込み道具と人の確認
- 秘密情報の検出（password/APIキー/接続文字列）と通常文の非検出
- 自動チェック7項目（責任者=代わりの人、禁止事項の警告）
- 権限表（作成は開発者のみ、停止は管理者/セキュリティ、全体停止は管理者のみ）
- 認証（未ログイン401、PIN誤り401、PIN非公開）
- 作成・入力検証・秘密情報による提出拒否
- L2の承認ルート確定、職務分離、差し戻し→第2版再提出、差し戻し理由必須
- 段階審査→公開→Agent ID発行、監査鎖の検証
- 利用申請（L2は管理者のみ承認、鍵は一度だけ、DBはハッシュ保存、二重承認409、返却）
- 停止中の申請拒否、停止時の鍵失効→再開、セキュリティ担当の全体停止拒否
- 監査ログの改ざん検知、閲覧権限
- 失敗ログインの監査記録（PIN非記録）、Origin検査（CSRF）、セキュリティヘッダー
- L0（セキュリティ審査なし）とL4（2名承認・同一ロール拒否）の承認ルート

## UI検証（実施済み）

- Playwright E2E 10件: 主要3フロー、ロール別ナビ、Empty、入力エラー、Esc、キーボードログイン（`docs/verification/2026-12-04-ui-e2e.md`）
- Preview上で同じ10件を実行し、画面→API→PostgreSQL→再表示を確認
- フォーカス（Esc・キーボードログイン）、ラベル、状態バッジの文字併記を確認
- 確認後、専用DBを再Seedしてデモ初期状態へ戻した

## 未実施

- 通信エラー状態（`page.route`のabort）の自動テスト
- `@axe-core/playwright` による自動アクセシビリティ検査
- コントラスト比の自動測定

## 既知の制約

- `*.pages.dev` への到達が本ホストの外向きポリシーでブロックされるため、Pages側の機能確認はTunnel経由のPreviewで代替する（同一ビルド）。
- CIはコンソールUI E2E（`test:e2e`）を実行しない。ローカルで実行する。

## 2026-12-04 追記: 整合性・参照範囲の修正

上の表は初回MVP時点の記録です。今回の結果は `docs/verification/2026-12-04-hardening.md` を参照。
