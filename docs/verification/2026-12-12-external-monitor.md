# Agent Hub 外形監視の検証（2026-12-12）

Windows PC から本番の公開入口と Linux 側の内部状態を読み取り、異常と復旧をこの PC の利用者に知らせる。監視からサービスを操作せず、状態や通知は外部へ送信しない。

## 確認した範囲

2026-12-12 17時23分（日本時間）、Windows PowerShell 5.1 で `watch-windows.ps1 -CheckOnly` を実行し、6項目すべて正常、終了コード 0 を確認した。確認モードではファイル作成と画面通知を行わない。

| 項目 | 判定条件 | 結果 |
| --- | --- | --- |
| `entrance` | [本番入口](https://agenthub.mirai-dx-platform.com/) が 302 を返し、転送先が HTTPS の `winter-lake-f4c9.cloudflareaccess.com` と対象の `/cdn-cgi/access/login/agenthub.mirai-dx-platform.com` に一致 | 正常 |
| `ssh` | 既存の OpenSSH でホスト鍵を照合して非対話接続し、確認コマンドの完了を検出 | 正常 |
| `health` | 接続先の `127.0.0.1:19850/api/health` が HTTP 200、`mode=production`、`status=ok` | 正常 |
| `database` | 同じ応答に `db=ok` がある | 正常 |
| `api` | `agenthub-prod-api` が `active` | 正常 |
| `tunnel` | `agenthub-prod-tunnel` が `active` | 正常 |

公開入口は最初のリダイレクトだけを確認する。Access 認証後の画面、Worker 経由の API、利用者の操作はこの監視の確認範囲外。SSH 到達不能時は内部項目も未確認のため false になる。DB 停止と断定せず、最初に SSH の到達性を確認する。

## 隔離試験と登録前確認

- `test-watch-windows.ps1` の19項目が成功。別テナント、別アプリ、HTTP ステータス違い、不正な応答、本番以外のモード、DB 異常、API と Tunnel の個別停止、SSH 到達不能を模擬した。
- 一時ディレクトリで正常 → 障害 → 障害継続 → 復旧 → 正常を再現した。通知関数を記録用に差し替え、障害発生と復旧の各1回だけ呼ばれた。状態ファイルが破損した場合も、異常があれば通知する。一時ファイルとフォルダは試験後に除去した。
- 初回試験で Windows PowerShell 5.1 がファイル置換のバックアップ先に空文字を渡す問題を検出した。`NullString` を明示して既存状態の置換を再検証した。スクリプト3本は UTF-8 BOM 付き。
- `install-watch-windows.ps1 -WhatIf` は成功し、この時点で登録先のタスクと保存先に衝突がなかった。登録前検証ではタスク登録、定期起動、実際の画面通知、実サービスの停止を行っていない。

## 運用と切り戻し

登録処理は同名タスクまたは保存先があれば停止する。既存ユーザーのログオン中に限り、制限付き権限で `AgentHub-ExternalMonitor` が登録約1分後から5分ごとに非表示で動く。同時実行は抑止し、1回の上限は2分。PC がオフ、スリープ、ログオフの場合は監視できない。通知領域のバルーンは OS の集中モードや通知設定で表示されない場合がある。

`%LOCALAPPDATA%\AgentHub\ExternalMonitor` に監視スクリプトをコピーし、`state.json` に直近の UTC 時刻、全体判定、6項目の真偽値だけを保存する。転送先のクエリ、HTTP 本文、SSH 出力、資格情報は保存しない。終了コードは 0 が正常、1 が異常、2 が監視処理の失敗。

切り戻す場合はタスクのパス、アクションと実行ユーザーが登録内容と一致することを確認し、このタスクだけを無効化する。既存の Linux 側の監視、データベース、Access 設定、SSH 設定は変更しない。
