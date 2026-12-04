# Preview API E2E 検証記録（2026-12-04）

## 対象

- URL: `https://agenthub-api-mvp.mirai-dx-platform.com`（Cloudflare Tunnel → ローカル Fastify）
- DB: ローカル PostgreSQL 16.16 `agenthub_mvp`
- 実行: `pnpm --filter @agenthub/api e2e:preview`
- 実行時刻: 2026-12-04 13:45 JST
- 対象コード: ブランチ `feat/mvp-agent-hub`（本記録作成時点のHEAD）

## 結果: 19/19 PASS

| ステップ | 結果 | 証拠 |
| --- | --- | --- |
| health | PASS | 200 / db=ok |
| login 5 roles | PASS | developer/security/approver/admin/user |
| flow1 create draft | PASS | agent=6291c1f6-93dd-4ed2-9f02-a956fc67091e |
| flow1 submit（自動チェック＋サンドボックス） | PASS | status=in_review, risk=L2, route=auto_check>security>business>final>publish |
| flow1 security review | PASS | step=approved |
| flow1 business approval | PASS | agent=in_review |
| flow1 final approval → publish | PASS | agentCode=AGT-2026-0005 |
| flow1 detail persisted | PASS | status=published, stepsApproved=true |
| flow2 catalog lists published agent | PASS | count=4 |
| flow2 usage request | PASS | request=41b5b689-6d39-463f-aea0-806622041920 |
| flow2 approve + issue key | PASS | lease=LSE-2026-0003, prefix=ahk_31db2541 |
| flow3 suspend + revoke keys | PASS | suspended=1, revokedLeases=1 |
| flow3 blocked while suspended | PASS | 409 CONFLICT |
| flow3 resume | PASS | 200 |
| flow2 return lease | PASS | lease=LSE-2026-0004 |
| audit chain verify | PASS | valid=true, count=84 |
| db: agent persisted | PASS | status=published, agent_id=AGT-2026-0005, version=1 |
| db: lease key hashed, not plaintext | PASS | status=revoked, hashLen=64, prefixMatch=true |
| db: audit events for agent | PASS | events=8 |

## この検証で確認できたこと

- Cloudflare の HTTPS 経由で API に到達し、認証Cookieが機能する。
- 3つの主要フローが API レベルで最後まで通る。
- 結果が PostgreSQL に永続化され、再取得（detail / catalog）で反映される。
- 貸出鍵の平文はレスポンスのみで、DBにはSHA-256ハッシュと先頭12文字だけが保存される。
- 停止で有効な鍵が失効し、停止中の利用申請が409で拒否される。
- 監査ログのハッシュ鎖が84件で整合する。

## 未確認

- 画面（WebUI）からの操作。設計承認後に実装し、Playwrightで同じ3フローを検証する。
- Pages（`*.pages.dev`）経由の疎通。本ホストの外向きポリシーで到達できないため、Tunnel経由で代替確認する。

## 実行ログ（要約）

```
PASS health :: 200 db=ok
PASS login 5 roles
PASS flow1 create draft :: agent=6291c1f6...
PASS flow1 submit :: status=in_review risk=L2 route=auto_check>security>business>final>publish
PASS flow1 security review :: step=approved
PASS flow1 business approval
PASS flow1 final approval -> publish :: agentCode=AGT-2026-0005
PASS flow1 detail persisted :: status=published stepsApproved=true
PASS flow2 catalog lists published agent :: count=4
PASS flow2 usage request
PASS flow2 approve + issue key :: lease=LSE-2026-0003
PASS flow3 suspend + revoke keys :: revokedLeases=1
PASS flow3 blocked while suspended :: status=409
PASS flow3 resume
PASS flow2 return lease
PASS audit chain verify :: valid=true count=84
PASS db: agent persisted
PASS db: lease key hashed, not plaintext
PASS db: audit events for agent
".
```

## 再実行（セキュリティ強化後）

- 2026-12-04 13:47 JST / 19/19 PASS / agentCode=AGT-2026-0006
- 応答ヘッダー: `cache-control: no-store`、`referrer-policy: no-referrer`、`x-content-type-options: nosniff`、`x-frame-options: DENY` を確認
