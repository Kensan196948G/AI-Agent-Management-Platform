<div align="center">

<img src="docs/assets/readme/hero.svg" alt="Agent Hub — AIエージェントの作る・配る・縛る・見張る・止めるを1か所で" width="100%">

![status](https://img.shields.io/badge/本番-稼働中（先行利用）-22c55e?style=for-the-badge)
![release](https://img.shields.io/badge/リリース-2026--12--05-3b82f6?style=for-the-badge)
![phase](https://img.shields.io/badge/企画構想案_V1.3-Phase_1-8b5cf6?style=for-the-badge)

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js_22-339933?logo=node.js&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-000000?logo=fastify&logoColor=white)
![React](https://img.shields.io/badge/React_+_Vite-61DAFB?logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL_16-4169E1?logo=postgresql&logoColor=white)
![Cloudflare](https://img.shields.io/badge/Cloudflare_Workers-F38020?logo=cloudflare&logoColor=white)
![tests](https://img.shields.io/badge/自動テスト-86_件-success)
![e2e](https://img.shields.io/badge/E2E-54_件-success)

**全社のAIエージェントを1つの台帳で管理し、「作る・配る・縛る・見張る・止める」を安全に回す基盤**

</div>

---

## 🧭 読む人ごとの入口

| あなたは | まず読むところ | 所要時間 |
| :-- | :-- | :-: |
| 👔 **DX推進室・経営層** | [1分でわかる Agent Hub](#-1分でわかる-agent-hub) → [いまの状態](#-いまの状態) → [これから](#-これからロードマップ) | ⏱ 3分 |
| 🛡 **IT/DXシステム管理者** | [本番構成](#-本番構成) → [運用](#-運用毎日自動で回るもの) → [セキュリティ](#-セキュリティ管理策) → [障害時の対応](#-障害時の対応) | ⏱ 10分 |
| 🔬 **専門ドメイン技術者** | [業務の流れ](#-業務の流れ) → [データモデル](#-データモデル) → [開発の始め方](#-開発の始め方) → [テスト](#-テストと品質ゲート) | ⏱ 15分 |

---

## 💡 1分でわかる Agent Hub

<table>
<tr>
<td width="50%" valign="top">

### 😟 いま起きている課題

- 🧩 エージェントごとに **責任者・権限・審査履歴がバラバラ**
- ❓ 誰が、何を、どこまで許されているか **追えない**
- 🔑 停止や鍵の失効が **属人的**
- 📄 監査のたびに証跡を **かき集める**

</td>
<td width="50%" valign="top">

### 😊 Agent Hub で変わること

- 📒 **1つの台帳** に責任者・版・リスク・状態が集まる
- 🚦 **リスクに応じた審査ルート** が自動で決まる
- ⛔ **ボタン1つで停止**、鍵も同時に失効
- 🔗 すべての判断が **改ざん検知つきの監査ログ** に残る

</td>
</tr>
</table>

<img src="docs/assets/readme/lifecycle.svg" alt="エージェントのライフサイクル: 作成、自動チェック、段階審査、公開と貸出、監査、緊急停止" width="100%">

### 🎯 経営の観点での価値

```mermaid
flowchart LR
    A["🤖 AIエージェントの<br/>利用拡大"] --> B{"Agent Hub"}
    B --> C["🛡 統制<br/>審査・権限・停止を一元化"]
    B --> D["⚡ スピード<br/>危険な操作だけ人が判断"]
    B --> E["🔍 説明責任<br/>証跡がそのまま監査資料"]
    C & D & E --> F["✅ 安心して<br/>全社展開できる"]
    style B fill:#1d4ed8,color:#fff,stroke:#93c5fd
    style F fill:#15803d,color:#fff,stroke:#86efac
```

---

## 📊 いまの状態

| | 環境 | URL | 利用者 | データ |
| :-: | :-- | :-- | :-- | :-- |
| 🟢 | **本番** | https://agenthub.mirai-dx-platform.com | 指定5アドレス（全6ロールが3件、利用者専用が2件） | 本番DB（デモデータなし） |
| 🟡 | ステージング（主WebUI） | https://agenthub-mvp.mirai-dx-platform.com | 確認用 | 架空のデモデータ |
| 🟡 | ステージング（コンソール） | https://agenthub-console.mirai-dx-platform.com | 確認用 | 架空のデモデータ |

> [!NOTE]
> すべての URL は **Cloudflare Access（メール認証・許可リスト）** で保護されています。本番のリリース宣言は [docs/release/2026-12-05-production-release.md](docs/release/2026-12-05-production-release.md) を参照してください。

```mermaid
timeline
    title Agent Hub のあゆみ
    2026-12-04 : MVP（台帳・カタログ・工房・審査・受払）
               : ステージング公開・E2E・CI 必須化
               : 本番構築・受入 12 項目すべて合格
    2026-12-05 : 独自ドメイン・タブのアイコン
               : 毎日のバックアップ・自動起動
               : PC外への暗号化バックアップ・稼働監視
               : 🎉 本番リリース（先行利用）
```

---

## 🤝 業務の流れ

### 👥 6つのロールと職務分離

| ロール | アイコン | できること |
| :-- | :-: | :-- |
| 基盤管理者 | 🏛 | 最終承認、L2以上の利用申請の承認、緊急停止（全体を含む）・再開 |
| エージェント開発者 | 🛠 | 工房でエージェントを作成・提出・再提出（自分の提出は審査できない） |
| セキュリティ担当 | 🛡 | L2以上のセキュリティ審査、L4 最終承認の2人目、緊急停止（1体・同一版） |
| 承認者 | ✅ | 業務部門としての承認（登録・利用申請。利用申請は L1 まで） |
| 利用者 | 🙋 | カタログからの利用申請・借りた鍵の返却、L3以上の試験運用の評価 |
| 監査担当 | 🔍 | 監査ログの閲覧・改ざん検知・CSV出力（変更はできない） |

> 🔒 **職務分離**: 提出した本人は審査できません。ロールが違う審査は 403 で拒否されます。

### 🚦 リスクレベルで変わる審査ルート

リスクレベルは「使う道具と知識のうち、最も高いレベル」で自動的に決まります。

```mermaid
flowchart LR
    S(["📝 提出"]) --> AC["🧪 自動チェック<br/>7項目 + テスト6種"]
    AC --> LV{"リスク<br/>レベル"}
    LV -- "L0 / L1" --> BIZ["✅ 業務承認"]
    LV -- "L2" --> SEC["🛡 セキュリティ審査"] --> BIZ
    LV -- "L3" --> SEC3["🛡 セキュリティ審査"] --> TRIAL["🧫 試験運用"] --> BIZ
    LV -- "L4" --> SEC4["🛡 セキュリティ審査"] --> TRIAL4["🧫 試験運用"] --> BIZ4["✅ 業務承認"] --> FIN2["🏛🛡 最終承認<br/>2名（管理者＋セキュリティ）"]
    BIZ --> FIN["🏛 最終承認"]
    FIN --> PUB(["📦 公開<br/>AGT-YYYY-NNNN"])
    FIN2 --> PUB
    style PUB fill:#15803d,color:#fff
    style LV fill:#1d4ed8,color:#fff
```

### 🔄 エージェントの状態

```mermaid
stateDiagram-v2
    direction LR
    [*] --> draft: 作成
    draft --> in_review: 提出
    in_review --> rejected: 差し戻し（理由必須）
    rejected --> in_review: 再提出（版 +1）
    in_review --> published: 最終承認
    published --> suspended: ⛔ 緊急停止
    suspended --> published: 再開
    published --> retired: 廃止
    suspended --> retired: 廃止
    retired --> [*]
```

### 🔑 利用申請から鍵の返却まで

```mermaid
sequenceDiagram
    autonumber
    actor U as 🙋 利用者
    participant H as 📒 Agent Hub
    actor A as ✅ 承認者
    participant L as 🔗 監査ログ
    U->>H: カタログで選んで利用申請（目的・期間）
    H->>L: 申請を記録
    H-->>A: 承認待ちに表示
    A->>H: 承認（L2以上は基盤管理者）
    H->>L: 決裁を記録（本人の自己決裁は禁止）
    U->>H: 利用期間内に本人が鍵を請求
    H-->>U: 貸出鍵を一度だけ表示
    H->>L: 貸出を記録
    U->>H: 利用後に返却
    H->>L: 返却を記録
    Note over H,L: 緊急停止すると、そのエージェントの鍵はすべて失効
```

| 操作 | 確認する場所 |
| --- | --- |
| 🔑 発行した鍵の確認 | 受払・承認で、承認済みの本人が利用期間中に一度だけ受け取る。画面を閉じると再表示できません |
| ↩️ 返却 | 両画面の「貸出中」から申請者本人か基盤管理者が操作 |
| 🛑 停止 | 主WebUIにAPIが確定した停止対象数と失効件数を表示。エラー時は状態を確認してから再試行 |
| 📋 履歴 | 失効・期限切れ・返却は「終了・却下」で確認。再開しても失効した鍵は復活しません |

### 🖼 画面イメージ

<details>
<summary>📸 クリックしてスクリーンショットを表示（ステージング・架空データ）</summary>

| ダッシュボード | カタログ |
| :-: | :-: |
| ![ダッシュボード](docs/verification/screenshots/02-dashboard.png) | ![カタログ](docs/verification/screenshots/03-catalog-drawer.png) |
| **審査** | **緊急停止** |
| ![審査](docs/verification/screenshots/04-review-detail.png) | ![緊急停止](docs/verification/screenshots/06-kill-switch.png) |
| **監査ログ** | **工房** |
| ![監査ログ](docs/verification/screenshots/07-audit.png) | ![工房](docs/verification/screenshots/08-workshop.png) |

</details>

---

## 🏗 本番構成

<img src="docs/assets/readme/architecture.svg" alt="本番構成: ブラウザから Cloudflare Access と Worker を経て、Workers VPC と Tunnel で社内PCの API と PostgreSQL へ。毎日のバックアップは暗号化して R2 へ" width="100%">

| 層 | 構成要素 | 役割 |
| :-- | :-- | :-- |
| 🔐 入口 | Cloudflare Access | メール認証＋許可リスト。未認証は全パスで認証画面へ |
| ⚡ エッジ | Cloudflare Worker `agenthub` | 主WebUI・`/console`・`/favicon.svg` の配信、`/api` の中継。API 停止中は `503 UPSTREAM` |
| 🚇 経路 | Workers VPC ＋ Cloudflare Tunnel | PC からの外向き接続のみ。PC のポートは公開しない |
| 🧩 アプリ | Agent Hub API（Fastify） | `127.0.0.1:19850`、`APP_MODE=production`、起動時の安全確認つき |
| 🐘 データ | PostgreSQL 16（本番DB） | 最小権限のロールで接続。監査ログは追記専用 |

> 📐 設計判断の経緯は [ADR-0003](docs/adr/0003-production-architecture.md)、手順と ID は [docs/deployment.md](docs/deployment.md) の「本番」にあります。

---

## ⚙ 運用（毎日自動で回るもの）

```mermaid
flowchart LR
    subgraph PC["🖥 社内PC（systemd ユーザーサービス）"]
        direction TB
        API["🧩 本番API<br/>自動起動・異常終了で再起動"]
        TUN["🚇 Tunnel<br/>自動起動・切断時は再接続"]
        HC["💓 稼働確認<br/>5分ごと"]
        BK["🗄 バックアップ<br/>毎日 03:30・14日保持"]
        OFF["🔒 暗号化して複製<br/>バックアップ成功時"]
        BK -- 成功 --> OFF
        HC -. 監視 .-> API & TUN & BK & OFF
    end
    OFF --> R2[("☁ R2<br/>非公開・14日で自動削除")]
    HC --> LOG["📝 availability.log<br/>停止・復旧の時刻"]
    style R2 fill:#f59e0b,color:#000
    style HC fill:#15803d,color:#fff
```

| ⏰ いつ | 🔧 何が | 📍 結果の場所 |
| :-- | :-- | :-- |
| PC 起動時・異常終了時 | 本番API と Tunnel を自動で起動 | `systemctl --user status agenthub-prod-api agenthub-prod-tunnel` |
| 5分ごと | API・DB・サービス・バックアップの新しさを確認、停止と復旧を記録 | `~/.local/state/agenthub/healthcheck.json`・`availability.log` |
| 毎日 03:30 | 本番DBを `pg_dump`（版16に固定、読み戻し確認つき） | `~/.local/state/agenthub/backups/` |
| バックアップ成功時 | age で暗号化して R2 へ送り、取り直して照合 | R2 `agenthub-prod-backups`・`offsite.json` |

> [!IMPORTANT]
> 本番のサーバー部分は **PC 1台** で動いています。電源やネットワークが止まっている間は利用できません。その間は画面上部に「現在、サーバーが停止しています」と表示され、復旧すると自動で再開します。

---

## 🛡 セキュリティ管理策

| 分類 | 管理策 | 確認方法 |
| :-- | :-- | :-- |
| 🔐 アクセス | Cloudflare Access（メール認証・許可リスト）＋アプリのログイン（PIN） | 未認証で全パス 302 |
| 🍪 セッション | Cookie は `Secure`・`HttpOnly`・`SameSite=Lax`、別 Origin からの変更系は 403 | 本番受入で確認 |
| 🚫 総当たり対策 | ログインは送信元ごとに回数制限（Cloudflare の接続元 IP で判定） | `x-ratelimit-remaining` で確認 |
| 🗝 鍵 | 貸出鍵は一度だけ表示、DB にはハッシュと先頭12文字のみ。停止で失効 | API テスト |
| 🔗 改ざん検知 | 監査ログは追記専用＋SHA-256 ハッシュ鎖。`/api/audit-logs/verify` で検証 | 改ざん検知テスト |
| 🧱 最小権限 | 実行用 DB ロールはテーブル作成・削除、監査ログの更新・削除ができない | 本番受入で確認 |
| 🚧 本番の安全装置 | デモDB・デモアカウント・不足した設定では本番API が起動を拒否 | 本番設定テスト 12件 |
| 🔒 バックアップ | age で暗号化して PC の外へ。復号の鍵は管理者が PC の外で保管 | 復元訓練（復号→復元→検証） |
| 🕵 秘密情報 | `.env`・PIN・トークン・鍵はリポジトリに置かない。CI で gitleaks（全履歴） | CI `security` |
| 📦 依存関係 | `pnpm audit`（high 以上で失敗、開発依存を含む） | CI `security` |

詳細と残存リスクは [docs/security.md](docs/security.md) にあります。

---

## 🚑 障害時の対応

```mermaid
flowchart TD
    A["🔴 画面に「サーバーが停止しています」"] --> B{"PC は<br/>動いている？"}
    B -- いいえ --> C["🔌 PC を起動<br/>API・Tunnel は自動で起動"]
    B -- はい --> D{"稼働確認の結果<br/>healthcheck.json"}
    D -- "api health unreachable" --> E["systemctl --user status agenthub-prod-api<br/>ログ: ~/.local/state/agenthub/prod-api.log"]
    D -- "api db is not ok" --> F["🐘 PostgreSQL を確認"]
    D -- "service agenthub-prod-tunnel" --> G["🚇 Tunnel のログを確認<br/>prod-tunnel.log"]
    D -- "no offsite copy" --> H["☁ Wrangler のログインを確認"]
    C & E & F & G --> I["✅ 復旧すると画面は自動で再開<br/>availability.log に UP が残る"]
```

| 状況 | 戻し方 |
| :-- | :-- |
| 配備した Worker に問題 | `wrangler rollback` で直前のバージョンへ |
| データの復旧が必要 | 別DBへ復元して `APP_MODE=production pnpm db:verify` で確かめてから入れ替え（[手順](docs/deployment.md)） |
| PC を失った | R2 から `.dump.age` を取得 → 管理者が保管する鍵で復号 → 復元 |

---

## 🔬 開発者向け

### 🗂 リポジトリ構成

```mermaid
flowchart LR
    subgraph apps
        API["apps/api<br/>Fastify + node-postgres"]
        WEB["apps/web<br/>Vite + React（コンソール）"]
        SAMPLE["apps/web/sample<br/>主WebUI 原本 + db-bridge.js"]
        EDGE["apps/edge<br/>本番 Worker"]
    end
    SHARED["packages/shared<br/>ロール・レベル・承認ルート・検証ルール"]
    SHARED --> API & WEB
    WEB -- build --> EDGE
    SAMPLE -- 注入して配信 --> EDGE
    EDGE -- "/api 中継" --> API
    API --> DB[("PostgreSQL")]
```

| パス | 内容 |
| :-- | :-- |
| `apps/api` | API（TypeScript）。`db/` に Migration・Seed・DB 検証・本番初期化 |
| `apps/web` | コンソール SPA（PCブラウザ、1024px 以上）、`e2e/`・`e2e-sample/` |
| `apps/web/sample` | 主WebUI の原本（**変更禁止**、SHA-256 を検査）と DB ブリッジ |
| `apps/edge` | 本番 Worker（静的配信と `/api` の中継） |
| `packages/shared` | API・UI・テスト共通の契約 |
| `scripts/` | 配信・ビルド（`sample-preview.mjs`・`build-edge.mjs`）、運用（`ops/`） |
| `ops/systemd` | 本番の自動起動・バックアップ・稼働確認のユニット |
| `docs/` | 要件・UI 設計・API・DB・テスト・配備・ADR・検証記録・リリース |

### 🧱 データモデル

```mermaid
erDiagram
    app_users ||--o{ sessions : "ログイン"
    app_users ||--o{ usage_requests : "申請者"
    agents ||--o{ agent_tools : "道具"
    agents ||--o{ agent_knowledge : "知識"
    agents ||--o{ agent_guards : "安全装置"
    agents ||--o{ review_steps : "承認ルート"
    review_steps ||--o{ review_decisions : "判断"
    agents ||--o{ auto_checks : "自動チェック"
    agents ||--o{ sandbox_tests : "テスト"
    agents ||--o{ usage_requests : "利用申請"
    usage_requests ||--o| leases : "貸出・鍵（ハッシュ）"
    tools ||--o{ agent_tools : "参照"
    knowledge_sources ||--o{ agent_knowledge : "参照"
    audit_logs {
        bigint seq
        text prev_hash
        text hash
    }
```

詳細は [docs/db.md](docs/db.md)（テーブル・状態遷移・ハッシュ鎖）と [docs/api.md](docs/api.md)（API 契約）にあります。

### 🚀 開発の始め方

**必要なもの**: Node.js 22 以上 ／ pnpm 10 ／ PostgreSQL 16 以上（ローカル）

```bash
pnpm install

# 専用DB（初回のみ。既存DBを初期化しない）
createdb agenthub_mvp
createdb agenthub_test

pnpm db:migrate
pnpm db:seed
pnpm db:verify

pnpm dev:api     # http://127.0.0.1:19750
pnpm dev:web     # http://127.0.0.1:19751 （/api は API へプロキシ）
```

<details>
<summary>🔧 環境変数（<code>.env.example</code> 参照。値はコミットしない）</summary>

| 名前 | 用途 |
| --- | --- |
| `PORT` / `HOST` | API の待受（既定 19750 / 127.0.0.1） |
| `DATABASE_URL` | DB の接続文字列。未指定時は `PGHOST`/`PGDATABASE`/`PGUSER` |
| `TEST_DATABASE_URL` / `TEST_PGDATABASE` | 自動テスト用 DB |
| `SESSION_SECRET` | セッション署名用（32文字以上）。既定値は開発専用 |
| `CORS_ORIGINS` / `CORS_ORIGIN_SUFFIX` | 直接アクセスを許可する Origin（本番では SUFFIX を使わない） |
| `COOKIE_SECURE` | HTTPS 配備で `1`（未指定でも HTTPS リクエスト時は Secure） |
| `LOGIN_RATE_LIMIT_MAX` | ログイン試行の上限（既定 10回/分） |
| `APP_MODE` | `demo`（既定）/ `production`（デモPINの案内と内部エラー文を出さない。起動時の安全確認） |

</details>

<details>
<summary>🧑‍💻 デモログイン（ステージング・ローカルのみ）</summary>

| ログイン | 名前 | ロール |
| --- | --- | --- |
| `admin` | 佐藤 基盤 | 🏛 基盤管理者 |
| `developer` | 田中 開発 | 🛠 エージェント開発者 |
| `security` | 高橋 守 | 🛡 セキュリティ担当 |
| `approver` | 鈴木 承認 | ✅ 承認者 |
| `user` | 山田 太郎 | 🙋 利用者 |
| `auditor` | 伊藤 監査 | 🔍 監査担当 |

PIN は全員 `1234`（デモ専用）。本番には共通PINのアカウントはなく、デモPINは使えません。

</details>

### 🧪 テストと品質ゲート

```mermaid
flowchart LR
    PR["🔀 Pull Request"] --> V["verify<br/>typecheck・lint・test 86<br/>build・Worker dry-run<br/>DB 移行・検証<br/>バックアップ→復元→検証<br/>暗号化の往復<br/>主WebUI E2E 35・コンソール 19"]
    PR --> S["security<br/>pnpm audit（high）<br/>gitleaks（全履歴）"]
    V & S --> M{"必須チェック<br/>すべて成功"}
    M -- yes --> MAIN["✅ main へ自動マージ"]
    M -- no --> FIX["🔁 修正して再検証"]
    style MAIN fill:#15803d,color:#fff
    style FIX fill:#b91c1c,color:#fff
```

```bash
pnpm typecheck
pnpm lint
pnpm test                                    # 86件（ドメイン・API・整合性と参照範囲・ログイン制限・本番設定）
pnpm build                                   # コンソール + 本番 Worker のビルドと wrangler dry-run
pnpm --filter @agenthub/web test:e2e         # コンソール E2E 19件（API/Web の起動が必要）
pnpm --filter @agenthub/web test:e2e:sample  # 主WebUI × DB ブリッジ E2E 35件
```

API試験は使い捨ての専用DB `agenthub_test` で実行します。試験ごとに独立したスキーマを作ります。既存の表は初期化せず、試験後もスキーマを残すため、継続利用には一時環境のCIを推奨します。[12月12日の変更と検証](docs/verification/2026-12-12-mvp.md)

🔑 [個人認証・貸出・下書き・再開・監査の変更](docs/verification/2026-12-12-release.md) と [Windowsの外形監視](docs/verification/2026-12-12-external-monitor.md) を確認できます。[本番のアクセス設定](docs/verification/2026-12-12-access.md)では、指定した5アドレスに限定しています。3アドレスは全6ロール、2アドレスは利用者ロールだけを選べます。同じアドレスでロールを切り替えても利用申請を自己決裁できません。

📋 [公開カタログの検証記録](docs/verification/2026-12-12-catalog.md) では、6ロールの公開範囲・検索・明細と、利用申請から鍵の返却までを確認しています。

🔎 [申請先の照合と提出・承認の失敗時に関する回帰試験](docs/verification/2026-12-12-p1.md) では、応答順を逆転させて実際の申請先を確認し、競合時の誤通知も監視します。

検証記録は [docs/verification/](docs/verification/) にあります（本番受入・運用強化・リリース前確認・E2E・DB 復旧など）。

---

## 🗺 これから（ロードマップ）

```mermaid
flowchart LR
    subgraph NOW["✅ Phase 1（完了）"]
        direction TB
        n1["台帳・カタログ・工房"]
        n2["段階審査・利用申請・鍵"]
        n3["緊急停止・監査ログ"]
        n4["本番・バックアップ・監視"]
    end
    subgraph NEXT["🔜 次の候補"]
        direction TB
        x1["利用者の段階的な拡大"]
        x2["社内 ID 連携（Entra ID）"]
        x3["通知（承認依頼・異常）"]
        x4["定期の復旧訓練"]
    end
    subgraph LATER["🔭 将来"]
        direction TB
        l1["MCP ゲートウェイ・実行基盤"]
        l2["実行監視・脆弱性の一斉調査"]
        l3["実 LLM での評価"]
    end
    NOW --> NEXT --> LATER
```

### ⚠ 現在の制限

- 🔑 認証は Cloudflare Access ＋ アプリの PIN です。Microsoft Entra ID 連携はしていません。
- 🧪 サンドボックステストは提出内容のルール判定です（LLM の実行結果ではありません）。
- 🧱 MCP ゲートウェイ・実行基盤・脆弱性調査・外部通知は未実装です（[docs/backlog.md](docs/backlog.md)）。
- 🖼 主WebUI はサンプルの UI に DB ブリッジを注入しています。権限・ポリシー／実行監視／脆弱性一斉調査／資産台帳はデモのため、本番では表示しません。
- 🖥 本番のサーバー部分は PC 1台です。PC が止まっている間は監視も止まります（PC の外からの通知はありません）。

---

## 📚 ドキュメント

| | 文書 | 内容 |
| :-: | :-- | :-- |
| 📋 | [requirements.md](docs/requirements.md) | 目的・主要フロー・受入条件・対象外 |
| 🎨 | [ui-design.md](docs/ui-design.md) | 画面・状態・デザイントークン |
| 🔌 | [api.md](docs/api.md) | API 契約 |
| 🐘 | [db.md](docs/db.md) | スキーマ・状態遷移・監査ハッシュ鎖・再現手順 |
| 🛡 | [security.md](docs/security.md) | セキュリティ確認と残存リスク |
| 🧪 | [test.md](docs/test.md) ／ [ui-test-plan.md](docs/ui-test-plan.md) | テスト計画と結果 |
| 🚀 | [deployment.md](docs/deployment.md) | ステージング・本番の手順、バックアップ・監視 |
| 🧭 | [adr/](docs/adr/) | 設計判断（アーキテクチャ、UI 設計、本番構成） |
| 📝 | [backlog.md](docs/backlog.md) | 改善項目 |
| ✅ | [verification/](docs/verification/) | 検証記録 |
| 🎉 | [release/](docs/release/) | リリース宣言 |

<div align="center">

---

<sub>🤖 Agent Hub — AIエージェントを、安心して全社で使うために。</sub>

</div>
