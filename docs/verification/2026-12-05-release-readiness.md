# 検証記録: リリース宣言前の未完了事項への対応（2026-12-05）

ユーザーの選択（数字選択）: PC外への保存「1. R2へ保存する」、問い合わせ先「1. 管理者名のみ」、利用者「1. 当面けんさんのみ」、PC停止中「1. 案内表示＋監視」。
手順は `docs/deployment.md` の「PC の外への複製」「稼働確認（5分ごと）と停止中の案内」。

## 変更と配備した版

| 項目 | 値 |
| --- | --- |
| PR | #25（merge `185ceaa`）。verify / security 成功後に自動マージ。独立レビュー（Medium 2件・Low 3件）はマージ前に修正 |
| Worker | `agenthub` Version `72ad9838-367c-487d-a01c-73801c4ac8d3`（`185ceaa` から配備、独自ドメイン） |
| 本番API | 再起動なし（API のコード変更なし）。本番チェックアウト `185ceaa` |
| R2 | バケット `agenthub-prod-backups`（APAC、非公開: r2.dev 無効・独自ドメインなし、ライフサイクル `expire-14d`） |
| 導入したユニット | `agenthub-offsite.service`（バックアップ成功時に起動）、`agenthub-healthcheck.timer`（5分ごと） |
| 暗号化の鍵 | age。秘密鍵は PC 上（600）と、管理者へファイルで渡した控え（PC の外で保管）。送付用の一時コピーは削除済み |

## 確認

| # | 確認 | 結果 | 根拠 |
| --- | --- | --- | --- |
| 1 | PC の外への複製 | 成功 | `agenthub-offsite.service` を実行 → R2 に `.dump.age` を保存、取り直して SHA-256 一致、復号して元と一致 |
| 2 | バックアップ → 複製の連動 | 成功 | `agenthub-backup.service` の成功後に `agenthub-offsite.service` が自動で起動し、新しいバックアップを送った |
| 3 | PC の外からの復元 | 成功 | R2 から取得 → 復号 → 別DBへ `pg_restore` → `APP_MODE=production` の `db:verify` で ok、監査ログ 11件が本番と一致。別DBと一時ファイルは削除 |
| 4 | 稼働確認 | 成功 | `agenthub-healthcheck.service` を実行して ok（API・DB・production・サービス・バックアップ・複製）。タイマーは5分ごと |
| 5 | 停止と復旧の記録 | 成功 | 試験用の状態ディレクトリで、届かない → `DOWN`、戻る → `UP` が `availability.log` に残ることを確認 |
| 6 | 停止中の案内（主WebUI） | 成功 | サンプル E2E 17/17（追加2件: 503 UPSTREAM と通信失敗で案内が出て、復旧で消えて自動で再開） |
| 7 | Worker の判定 | 成功 | 模擬上流9ケース: 例外・JSON でない 5xx は 503 UPSTREAM、API の JSON 応答（health の 503、500、404、401、200）は素通し |
| 8 | 既存の検証 | 成功 | typecheck / lint / test 60件 / build / edge dry-run、CI verify / security、main CI |
| 9 | 公開側の保護 | 成功 | 未認証は Access へ 302（変更なし）、本番API health 200 |

## 途中で見つかったこと

- 本番のバックアップを `APP_MODE` なしの `db:verify` で確かめると、デモの基準で「no agents seeded」となる（本番はエージェント未登録のため）。本番の基準（`APP_MODE=production`）では ok。復元手順の記述に `APP_MODE=production` を加えた。
- Cloudflare の操作ツールでは R2 用の認証情報を作る権限がなかったため、Wrangler のログインで R2 へ送る方式にした（新しい認証情報は作っていない）。ログインが切れると複製が失敗し、稼働確認で「no offsite copy within 26h」として検出される。

## 未確認

- 本番の Worker（Version 72ad9838）での停止中の案内の表示は、本番を止めて確かめてはいない（E2E とステージングで確認）。通常の経路（画面・API の中継）は変更していない。
- コンソールのログイン画面の停止中の案内は、ブラウザでは確認していない（型検査・ビルドのみ）。

## 戻し方

- Worker: `wrangler rollback` で Version `3de2bf45` へ。
- `systemctl --user disable --now agenthub-healthcheck.timer`、`agenthub-backup.service` から `OnSuccess` を外して `daemon-reload`。
- R2 バケットは空にしてから削除できる（中身は暗号化済み、14日で自動削除）。
