# WebUI E2E テスト計画（実装後・Playwright）

最終更新: 2026-12-04
前提: `docs/ui-design.md` の設計承認後に実装し、Playwrightで実行する。APIレベルの3フローは `docs/verification/2026-12-04-preview-api-e2e.md` で検証済み。

## 1. 対象と環境

- URL: Preview（Tunnel: `https://agenthub-mvp.mirai-dx-platform.com`、Pages: `agenthub-mvp.pages.dev`）
- DB: 専用 `agenthub_mvp`（架空Seed）。テストは `[E2E]` 接頭辞のデータを作り、最後に専用DBを再Seedして初期化する。
- ブラウザ: Chromium（Playwright）。PC幅 1280x800 と 1024x768。
- 認証: デモユーザー（admin/developer/security/approver/user/auditor、PIN 1234）。

## 2. セレクタ規約

- 優先: `getByRole` / `getByLabel` / `getByText`。
- 動的リスト・集計値: `data-testid`（例: `agent-row-<id>`, `kpi-published`, `key-once-dialog`）。
- 状態: `data-status`（draft/in_review/published/suspended）を要素に付与し、文字バッジと併用する。

## 3. シナリオ

### A. ログインと権限表示

1. 未ログインで `/` を開くと `/login` へ遷移する。
2. 誤PINでエラーメッセージが出る（PINは表示されない）。
3. 各ロールでログインし、サイドバーの表示が `docs/ui-design.md` 第2節の表と一致する。
4. developer で `/kill-switch` を直接開くと権限メッセージが出て操作できない。
5. ログアウト後、保護ページへ戻れない。

### B. フロー1: 作成 → 審査 → 公開

1. developer で工房 → 新規作成。7ステップを順に入力する。
   - ステップ2で目的10文字未満は次へ進めない（項目下にエラー）。
   - ステップ3で `password:` を含む指示を入れると警告が出る。提出すると自動チェックで不合格になる。
2. L2（機器設定の読み取り）を選ぶと、リスクレベルと承認ルートが即時表示される。
3. テスト実行で6種の結果が表示され、重要項目の合否が分かる。
4. 提出すると「審査中」になり、工房一覧に現在の段階が出る。
5. security → approver → admin の順に承認すると「公開中」になり、Agent ID `AGT-YYYY-NNNN` が表示される。
6. 再読み込みしても状態・Agent ID・審査履歴が残る。
7. 差し戻し: security が理由付きで差し戻す → developer に理由が表示され、修正して第2版として再提出できる。

### C. フロー2: カタログ → 申請 → 鍵 → 返却

1. user でカタログを開き、公開中のみ表示される。検索とレベル絞り込みが効く。
2. 詳細Drawerで道具・知識・安全装置・責任者が確認できる。
3. 期間の終了日 < 開始日で入力エラー。
4. 申請すると申請番号が表示され、S05の承認待ちに出る。
5. L2は approver では承認ボタンが無効（理由表示）。admin で承認すると鍵が**一度だけ**モーダル表示される。
6. モーダルを閉じて再読み込みしても鍵は再表示されない（先頭12文字のみ）。
7. user で返却すると状態が「返却済み」になる。

### D. フロー3: 緊急停止 → 再開

1. admin でS09を開き、公開中エージェントの有効な貸出数を確認する。
2. 理由5文字未満では停止できない。理由を入れて「1体」を停止すると、状態が停止中になり、失効した鍵の件数が表示される。
3. 停止中はカタログから消え、user の申請は409のエラー表示になる。
4. admin が理由付きで再開すると公開中に戻る。
5. security は1体停止できるが、全体停止は選べない（無効＋理由）。

### E. 状態（Loading / Empty / 入力エラー / 通信エラー / 成功）

1. Loading: API応答を500ms遅延させ、スケルトンが表示される。
2. Empty: 検索0件で説明と「条件をクリア」が出る。
3. 入力エラー: 最初のエラー項目へフォーカスが移る。
4. 通信エラー: `page.route('**/api/agents**', route => route.abort())` でエラーバナーと再試行が出る。
5. 成功: Toastが出て、一覧が再取得される（楽観更新しない）。

### F. キーボード・アクセシビリティ

1. Tabだけでログイン→カタログ→詳細→申請まで到達できる。
2. Modal/DrawerはEscで閉じ、フォーカスが元の要素へ戻る。
3. すべての入力にラベルがあり、エラーは `aria-describedby` で結ばれる。
4. 状態バッジは色だけでなく文字でも区別できる。
5. `@axe-core/playwright` で重大な違反がない（対象: 主要5画面）。

### G. セキュリティ表示

1. `document.cookie` にセッショントークンが現れない（HttpOnly）。
2. PIN・鍵の平文がURL・localStorageに残らない。
3. 403/500の画面に内部エラーや秘密情報が出ない。

## 4. 実行と証跡

- `pnpm --filter @agenthub/web test:e2e`（Playwright）。失敗時は trace / screenshot / video を保存。
- 結果は `docs/verification/<date>-ui-e2e.md` に、実行URL・SHA・時刻・合否・スクリーンショットへの参照を記録する。
- 全シナリオ成功後、専用DBを再Seedしてデモ初期状態へ戻す。

## 5. 完了条件

- A〜Gの必須シナリオがすべて成功する。
- Preview URL（Tunnel）でB/C/Dを再実行し、スクリーンショットとDBの状態（psql）を突き合わせる。
- 未実施・スキップがあれば理由を記録し、成功として扱わない。
