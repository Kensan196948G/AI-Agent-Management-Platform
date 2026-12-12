# セキュリティ確認（MVP）

最終更新: 2026-12-04
対象: `feat/mvp-agent-hub` のAPI・DB・Preview構成（WebUI実装前）

## 1. 資産と公開範囲

| 資産 | 保存場所 | 公開範囲 |
| --- | --- | --- |
| 架空の利用者・PINハッシュ | `app_users`（ローカルPostgreSQL） | 非公開 |
| セッション | `sessions`（トークンはSHA-256） | Cookie（HttpOnly / SameSite=Lax） |
| 貸出鍵 | `leases`（SHA-256と先頭12文字のみ） | 平文は発行レスポンスの一度だけ |
| 監査ログ | `audit_logs`（ハッシュ鎖） | 管理者・監査・セキュリティのみ |
| API | Cloudflare Tunnel `agenthub-api-mvp` | Cloudflare Accessの許可リストのみ（実データなし） |
| Web（Tunnel） | Cloudflare Tunnel `agenthub-mvp` / `agenthub-console` | Cloudflare Accessの許可リストのみ |
| Web（Pages） | `agenthub-mvp.pages.dev` | 公開URL（原本サンプル、実データなし） |
| Tunnel資格情報・DB接続情報 | `~/.cloudflared`、環境変数 | リポジトリ外 |

実データ・個人情報・秘密情報は投入していない。利用者は架空（PINはデモ値）。

## 2. 実装した統制

| 統制 | 実装 | 検証 |
| --- | --- | --- |
| 認証 | PIN（4桁）をscrypt（salt付き）で保存。セッションは32バイト乱数のSHA-256のみDB保存 | `api.test.ts` 認証、E2E login |
| セッション | HttpOnly / SameSite=Lax / Path=/ / 12時間TTL。期限切れはログイン時に削除 | コード、E2E Cookie |
| 認可 | 6ロールの権限表を共有契約に定義。APIでロール・作成者・段階担当を検査 | 37件のテスト、E2E |
| 職務分離 | 提出者本人は審査不可。段階の担当ロールのみ判断可。L4は同一ロール2回不可 | `api.test.ts` |
| CSRF | 状態変更リクエストの `Origin` を許可リストで検査（Cookie認証のため） | 新規テスト（evil.example→403） |
| 入力検証 | zodで型・長さ・列挙を検証。本文上限512KB | バリデーションテスト |
| 秘密情報 | 指示文・禁止事項の秘密情報を提出時に検出して拒否 | ドメインテスト、APIテスト |
| 貸出鍵 | `ahk_` + 24バイト乱数。DBはハッシュのみ。一度だけ返却 | E2E「key hashed, not plaintext」 |
| CI | GitHub Actionsで型検査・Lint・テスト・ビルド・DB検証・E2E・依存監査・秘密情報スキャン | `.github/workflows/ci.yml` |
| 監査 | 追記専用＋SHA-256ハッシュ鎖。改ざん検知API | 改ざんテスト、E2E valid=true |
| 失敗ログイン | `auth.login_failed` を監査記録（PINは記録しない） | 新規テスト |
| エラー | 4xxは元のステータスで返し、内部例外は500＋汎用メッセージ。秘密情報を出さない | テスト |
| ヘッダー | `x-content-type-options`, `x-frame-options`, `referrer-policy`, `cache-control: no-store` | 新規テスト |
| CORS | 許可Originのみ（`CORS_ORIGINS` / `CORS_ORIGIN_SUFFIX`） | コード |
| レート制限 | ログイン10回/分（テスト環境は緩和） | コード |
| DB公開 | PostgreSQLは外部公開しない。TunnelはAPIのみ | 構成 |

## 3. 未解決・残存リスク

| リスク | 影響 | 対応 |
| --- | --- | --- |
| デモ認証（PIN 4桁・共通値） | なりすまし可能。ただし架空データのみ | 本番前にEntra IDへ置換（Backlog P1） |
| （解消済み）Previewが公開URL | Tunnelの3ホストは誰でもデモ操作できた | Cloudflare Accessアプリ `agenthub-preview` を追加（2026-12-04、承認済み） |
| Pagesは保護対象外 | 原本サンプルが閲覧できる。過去の配備のFunctionsはAPIホストへ中継するが、APIホスト側のAccessで止まる想定（本ホストからは未確認） | 不要になった配備の削除を検討 |
| 実行基盤・MCPゲートウェイ未実装 | 実際のエージェント操作は統制されない | MVPの範囲外。設計のみ（P1） |
| サンドボックステストがルール判定 | LLMの危険挙動を検出しない | UI/APIに明記。実LLM評価は将来 |
| （解消済み）依存の脆弱性 | zod 3.24のhigh（GHSA-mrhx-c7xc-m3w5） | zod 4.6.7へ更新 |
| （解消済み）開発依存の脆弱性 | vitest 2系経由の critical 3件・high 1件（以前の確認は `--prod` のみで未検出） | vitest 4.1.12へ更新し、開発依存を含む `pnpm audit` が0件。CIは high 以上で失敗する |
| （解消済み）まとめ取得APIの参照範囲 | `/api/sample/bootstrap` がロールに関係なく全監査ログ・全申請・他人の下書きを返していた | 個別APIと同じ範囲に制限し、テストを追加 |
| （解消済み）停止と鍵発行の競合 | 停止の確定直前に承認すると、停止中のエージェントに有効な鍵が残り得た | 承認時にエージェント行も共有ロックする |
| （解消済み）ログインのレート制限の回避 | `X-Forwarded-For` を変えると上限を回避できた（テストで再現） | Cloudflareが設定する `CF-Connecting-IP`、無ければ接続元で数える。APIをCloudflare以外へ公開する場合はこの前提が崩れる |
| （解消済み）バックアップ | 以前は手動のみ・同じPCのディスクのみだった | 本番DBを毎日 `pg_dump`（14日保持、最低7個）し、age で暗号化して R2（非公開）へ複製。CIで復元と暗号化の往復を検証。秘密鍵の控えは管理者が PC の外で保管 |

## DB連携画面の保存と認証（2026-12-12）

- 主WebUIの配信時に原本の画面状態の復元・定期保存・リセット処理を外す。テーマ設定は維持する。認証モードが真偽値で確定するまで自動ログインしない。
- 旧版が端末に保存した可能性のあるデータは消去していない。オフライン原本の保存領域と共用していたため、過去の状態を消す場合は利用者データへの影響確認と承認が必要。`/raw` は原本のバイト列を維持し、同一オリジンの保存領域を参照しないよう、Worker とローカルの配信サーバーでは [CSP sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox) を適用する。
- [検証した範囲と残課題](verification/2026-12-12-mvp.md)

## 4. 秘密情報の扱い

- リポジトリに `.env`・Tunnel資格情報・トークンを含めない（`.gitignore` 済み）。
- `.env.example` はキー名と用途のみ。
- 監査ログ・テスト・PR本文にPINや鍵の平文を含めない（テストで確認）。
- Cloudflare Tunnelの資格情報は `~/.cloudflared`（600）に置き、リポジトリへコピーしない。

## 5. 参照した検証

- `pnpm test` 37件（`docs/test.md`）
- `docs/verification/2026-12-04-preview-api-e2e.md`（Cloudflare Tunnel経由 19/19 PASS）
- `pnpm db:verify`（監査鎖 valid）
