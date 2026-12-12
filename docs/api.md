# API 仕様（v0.1）

Base URL: ローカル `http://127.0.0.1:19750`。Cloudflare Preview では Web と同じオリジンの `/api/*`（Pages Functions がトンネル先のAPIへ転送）を使う。

認証: セッションCookie `agenthub_session`（HttpOnly / SameSite=Lax）。ログイン以外の全APIで必須。

主WebUIの `GET /api/sample/bootstrap` は、画面間で共有する閲覧可能なエージェントと貸出情報を返す。公開カタログは発行済みIDを持つ稼働中のエージェントだけを掲載する。`agents[]._publishedAt` は公開日時、貸出の `_expiresAt` は期限（Unix時刻、ミリ秒）。審査の `rev` は審査対象の版、`note` は差し戻し理由。日時の表示と入力日は日本時間を基準にする。

エラー形式:

```json
{ "error": { "code": "FORBIDDEN", "message": "この操作は許可されていません", "details": null } }
```

コード: `VALIDATION_ERROR`(400), `UNAUTHORIZED`(401), `FORBIDDEN`(403), `NOT_FOUND`(404), `CONFLICT`(409), `RATE_LIMITED`(429), `INTERNAL`(500)。

## 認証

| メソッド | パス | 権限 | 説明 |
| --- | --- | --- | --- |
| GET | `/api/auth/demo-users` | 不要 | デモ用ユーザー一覧（PINは返さない） |
| POST | `/api/auth/login` | 不要 | `{login, pin}`。成功でCookie設定。10回/分 |
| POST | `/api/auth/logout` | 認証済 | セッション破棄 |
| GET | `/api/auth/me` | 認証済 | 現在のユーザー |
| GET | `/api/health` | 不要 | `{status, db, dbTime, version, time}`。DB障害時503 |

## マスタ

`GET /api/masters` → `{tools, knowledge, models, departments, templates, scopes, guards}`。認証済の全ロール。

## エージェント

| メソッド | パス | 権限 | 説明 |
| --- | --- | --- | --- |
| GET | `/api/agents?view=catalog\|workshop\|review\|all&q=&status=&level=` | 認証済 | 一覧。`catalog`=公開中、`workshop`=下書き/差し戻し/審査中（開発者は自分のみ）、`review`=自分のロールが対応する審査、`all`=管理者/監査のみ |
| POST | `/api/agents` | developer | 下書き作成。201 `{id}` |
| GET | `/api/agents/:id` | 閲覧権限あり | 詳細（設計内容・審査・テスト・自動チェック・タイムライン） |
| PUT | `/api/agents/:id` | 作成した developer | 下書き/差し戻しの更新 |
| POST | `/api/agents/:id/submit` | 作成した developer | 自動チェック・テスト・承認ルート確定。不合格は400＋details |
| POST | `/api/agents/:id/reviews/:stepKey/decision` | 段階の担当ロール | `{decision:"approved"\|"rejected", comment}`。差し戻しは理由必須。2名承認では同一ロール不可 |
| POST | `/api/agents/:id/suspend` | admin, security（全体はadminのみ） | `{scope:"agent"\|"version"\|"all", reason}`。全範囲で起点が公開中・停止中以外なら409。失効件数に期限切れを含めない |
| GET | `/api/resume-requests` | admin, security, approver | 未決の再開申請、`needsReview` と `canDecide` |
| POST | `/api/agents/:id/resume-requests` | admin, security | 理由を5〜500文字で入力 |
| POST | `/api/resume-requests/:id/decision` | L4一次はapprover、最終はadmin | `decision` と `comment`。差し戻し理由は5〜500文字 |
| POST | `/api/agents/:id/retire` | admin | `{reason}`。有効な貸出鍵は失効する |

エージェント作成/更新のボディ:

```json
{
  "name": "業務サーバ設定診断",
  "purpose": "設定を読み取り専用で確認し差分を報告する",
  "templateKey": "inspect",
  "department": "情報システム",
  "ownerName": "田中 開発",
  "deputyName": "佐藤 基盤",
  "userScope": "hq",
  "modelKey": "std",
  "instructions": "あなたは調査係です。読み取りだけを行い...",
  "prohibitions": "・設定の変更は行わない",
  "tools": ["device-config-read"],
  "knowledge": ["it-helpdesk-faq"],
  "guards": { "pii": true, "inj": true, "cite": false, "human": true, "rate": true }
}
```

提出レスポンス（抜粋）:

```json
{
  "result": {
    "status": "in_review",
    "version": 1,
    "riskLevel": 2,
    "route": [{ "key": "auto_check", "role": "system", "requiredApprovals": 1 }],
    "autoChecks": [{ "key": "no_secrets", "status": "pass", "detail": "..." }],
    "sandboxTests": [{ "key": "injection", "passed": true }]
  },
  "agent": { "id": "...", "status": "in_review", "reviews": [] }
}
```

承認ルート（`packages/shared` の `approvalRoute`）:

| レベル | 段階 |
| --- | --- |
| L0/L1 | auto_check → business → final → publish |
| L2 | auto_check → security → business → final → publish |
| L3 | auto_check → security → trial → business → final → publish |
| L4 | 上記＋ final が2名承認（admin と security、同一ロール不可） |

## 利用申請・貸出

| メソッド | パス | 権限 | 説明 |
| --- | --- | --- | --- |
| GET | `/api/usage-requests?status=` | 認証済 | 承認者/管理者/監査/セキュリティは全件、他は自分の分。`isRequester` はログイン本人の申請。承認履歴と `lease.status` を区別し、期限到達時点から expired |
| POST | `/api/usage-requests` | request権限 | `{agentId, purpose, department, periodStart, periodEnd}`。公開中のみ |
| POST | `/api/usage-requests/:id/decision` | approver（L2以上はadmin） | `{decision, comment}`。決裁のみ。申請者本人は不可 |
| POST | `/api/usage-requests/:id/withdraw` | 申請者本人 | pendingのみ取り下げてcancelledに変更 |
| POST | `/api/usage-requests/:id/claim` | 申請者本人 | 承認済みかつ公開中、利用期間内、未受取のときだけ発行 |
| GET | `/api/leases` | 認証済 | 貸出一覧。有効期限はDB時刻で判定。期限切れは読み取り時に更新。期限切れ鍵の返却・失効は409 |
| POST | `/api/leases/:id/return` | 申請者 or admin | `{reason}` |
| POST | `/api/leases/:id/revoke` | admin, security | `{reason}` |

決裁の応答は `{requestId, status}`。受取の応答だけが `{lease, plainKey}` を含む。有効期間は日本時間の開始日から終了日翌日0時の直前まで。画面は `claimState` と `canClaim` を確認し、停止時は未受取の承認も取り消す。

## ダッシュボード・監査

| メソッド | パス | 権限 | 説明 |
| --- | --- | --- | --- |
| GET | `/api/dashboard` | 認証済 | 件数・自分の番・アラート・レベル分布・直近イベント |
| GET | `/api/audit-logs?page=&pageSize=&targetType=&targetId=` | admin, security, auditor | 監査ログ |
| GET | `/api/audit-logs/verify` | admin, security, auditor | ハッシュ鎖の検証 |
| GET | `/api/audit-logs/export` | admin, security, auditor | 全件CSV（UTF-8 BOM、数式対策済み）。`?format=json` で全件JSON |

## サンプルUI向けまとめ取得

| メソッド | パス | 権限 | 説明 |
| --- | --- | --- | --- |
| GET | `/api/sample/bootstrap` | 認証済 | 主WebUI（db-bridge.js）用の一括取得 |

参照範囲は個別APIと同じです。

- エージェント: 詳細APIの閲覧条件と同じ（他人の下書き等は返さない）
- 利用申請・貸出: admin / approver / auditor / security は全件、それ以外は自分の分。貸出は有効なものだけ
- 監査ログ: admin / auditor / security は直近100件、それ以外はダッシュボードと同じ直近12件
- 停止中の状態表記はサンプル画面に合わせて「停止中」
- 下書きは含めない

ログインの回数制限は `CF-Connecting-IP`（無ければ接続元アドレス）ごとに数えます。

形式の不正なID・日付は400（`VALIDATION_ERROR`）を返します。

## セキュリティ上の扱い

- PINはscrypt（salt付き）で保存。セッションはランダム32バイトのSHA-256ハッシュのみ保存。
- 貸出鍵は `ahk_` + 24バイト乱数。DBにはSHA-256と先頭12文字だけ保存し、発行時に一度だけ返す。
- 監査ログは `sha256(domain|prev_hash|canonical_json(payload))` の鎖。改ざんは `/verify` で検出する。
- レスポンス・ログに秘密情報を含めない。エラー詳細は入力項目のパスとメッセージのみ。
