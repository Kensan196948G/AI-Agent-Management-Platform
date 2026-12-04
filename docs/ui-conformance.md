# WebUI 設計適合チェック（添付サンプル V1.2 との突き合わせ）

最終更新: 2026-12-04
対象: `AI Agent Management Platform オフラインサンプル V1.2.html`（266,166 bytes / SHA-256 `54ebf753…313ed2`）
実装: 主WebUIは添付ファイルを**改変せず100%配信**（`apps/web/sample/index.html`）。実DB版コンソールは `apps/web`（設計案 `docs/ui-design.md` は 2026-12-04 承認）。

> 2026-12-04 追記: ユーザー指示「添付ファイルのWebUI内容に100%あわせる」に基づき、主WebUIはサンプル本体のverbatim配信に切り替えた。本書の画面対応表は、実DB版コンソールの実装範囲を示す。サンプル配信の検証は `docs/verification/2026-12-04-sample-verbatim.md`。

## 1. 参照ファイルの同一性

- 添付されたファイルの SHA-256: `54ebf753579d2a72fde4ea36201dfe7ebf5f0b6f3f97de6e8365f3dc63113ed2`
- リポジトリの `AI Agent Management Platform オフラインサンプル V1.2.html` と **バイト単位で同一**（`cmp` 一致）。
- 実装はこのファイルのデザイントークン・画面構成・データモデルを基準にしている。

## 2. 画面の対応

サンプルの `ROUTES`（11画面）と実装の対応。

| サンプル | 画面 | 実装 | 状態 |
| --- | --- | --- | --- |
| dash | ダッシュボード | `/`（S01） | 実装。KPI・自分の番・アラート・レベル分布・最近の動き |
| catalog | エージェントカタログ | `/catalog`（S02） | 実装。検索・レベル絞り込み・詳細Drawer・利用申請 |
| lab | エージェント工房 | `/workshop`（S03） | 実装。7ステップ、自動チェック、テスト、提出 |
| flow | 審査・最終承認 | `/review`（S04） | 実装。段階ボード、チェックリスト、承認/差し戻し、職務分離 |
| lend | 受払・承認 | `/requests`（S05） | 実装。承認、鍵の一度だけ表示、返却、失効 |
| policy | 権限・ポリシー | — | **対象外**（MVP範囲外。Backlog P2） |
| monitor | 実行監視 | — | **対象外**（実行基盤がないため。Backlog P2） |
| audit | 監査ログ | `/audit`（S10） | 実装。一覧、ハッシュ鎖の検証、CSV出力 |
| kill | 緊急停止 | `/kill-switch`（S09） | 実装。1体/版/全体、理由、失効件数、再開 |
| scan | 脆弱性一斉調査 | — | **対象外**（Backlog P2） |
| assets | 資産台帳・設定 | — | **対象外**（Backlog P2） |
| （なし） | ログイン | `/login` | 追加。デモ認証でも認可を実装で検証するため |

## 3. データモデルの対応

| サンプル定義 | 実装 |
| --- | --- |
| `ROLES` 6種（admin/dev/approver/sec/audit/user） | `app_users.role`（同一の6ロール） |
| `TOOLS` 18種（読取/処理/書込/送信、L0–L4） | `tools` 18行（同名・同レベル） |
| `KNOW` 6種（個人情報フラグ付き） | `knowledge_sources` 6行 |
| `MODELS` 3種（会社承認モデル） | `ai_models` 3行 |
| `GUARDS` 5種（回数上限は必須） | `agent_guards` 5行（rateは外せない） |
| `LVD` L0–L4 | `risk_level` と `approvalRoute()` |
| `TPLS` 5種（QA/レポート/調査/申請書チェック/白紙） | 工房のテンプレート5種 |
| ブラウザ内モックデータ | PostgreSQLの架空Seed（7エージェント） |

## 4. デザイントークンの対応

サンプルの `:root` をそのまま採用している。

- 背景 `#f3f6fb` / カード `#ffffff` / 境界 `#dbe3ee` / 文字 `#0f172a` / 補助 `#5f6f86`
- 青 `#2563eb` / ティール `#0d9488` / 緑 `#16a34a` / 琥珀 `#d97706` / 赤 `#dc2626` / 紫 `#7c3aed`
- フォント `"Hiragino Sans","Noto Sans JP","Yu Gothic UI","Meiryo",system-ui`
- サイドバー252px・トップバー62px・カード角丸12px・影 `0 8px 24px rgba(15,23,42,.07)`
- ダークテーマの値も同一（`#0a1120` / `#121d32` / `#23324c` / `#e5ecf6`）

## 5. 意図的な差異（理由つき）

| 差異 | 理由 |
| --- | --- |
| サンプルの「ロール切替」ボタンではなくログインし直す | セッションとAPI認可を実際に検証するため（デモでも権限を偽装できない） |
| 操作動画・音声解説なし | サンプル固有のデモ演出。MVPの操作価値ではない |
| トップバーのグローバル検索なし | カタログ内検索で足りるため。MVPの画面数を増やさない |
| ダッシュボードに実行回数の推移なし | 実行基盤がなく計測できない。実測できない数値を出さない方針 |
| 監査ログは一覧＋検証＋CSVに簡略化 | 11画面の監査UIをMVPの範囲に縮小 |
| S06/S07/S08/S11 未実装 | 企画構想案 Phase 1 の範囲外（`docs/backlog.md`） |
| データがブラウザ内モックではなく実DB | 主要フローをUI→API→PostgreSQLで検証するため |

## 6. 検証

- UI E2E 10/10（ローカル・Cloudflare Preview。`docs/verification/2026-12-04-ui-e2e.md`）
- API E2E 19/19（Tunnel→API→PostgreSQL）
- スクリーンショット9枚（`docs/verification/screenshots/`）
- サンプルとの画面対応は本表のとおり。未実装画面はMVPの対象外として明示している。

## 7. OpenDesign の利用状況

- OpenDesign v0.21.1 を本ホストで起動した（web `http://127.0.0.1:5173`、daemon `127.0.0.1:40751`）。
- 公開Tunnel `ai-design.mirai-dx-platform.com` は**APIが無認証で公開されるため停止した**。外部公開する場合は Cloudflare Access の設定が必要。
- 本MVPの設計は添付サンプルを基準に確定済み。OpenDesignで追加の設計を行う場合は、変更点を提示して再承認を得る。


## 追記（DBブリッジ）

- 主WebUIはサンプル原本（`/raw`でハッシュ一致）に `db-bridge.js` を配信時注入し、コアデータ（台帳・審査・受払・監査）をDBへ接続した。
- 画面・操作・デザインはサンプルのまま。DBスキーマのない画面（ポリシー/実行監視/脆弱性調査/資産台帳）はデモデータのまま。
- 検証: `docs/verification/2026-12-04-sample-db-bridge.md`。

## 追記（本番表示）

2026-12-04、ユーザーの承認（「2. デモ部分を隠す」）により、主WebUIはDBとつながる7画面だけを表示する。デモの4画面・計測していない値・自動解説デモ・シミュレーションは表示しない（`docs/verification/2026-12-04-webui-menus.md`）。

