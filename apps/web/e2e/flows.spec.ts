import { expect, test, type Browser } from '@playwright/test';
import { contextFor, uniqueName } from './helpers';

// 3つの主要フローを、役割ごとのCookie（.auth/*.json）で順番に実行する。
test.describe.configure({ mode: 'serial' });
// 鍵の表示や受取応答を、失敗時の添付ファイルにも保存しない。
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const state: { name: string; agentCode: string | null } = {
  name: '',
  agentCode: null,
};

test('フロー1: 作成→自動チェック→段階審査→最終承認→公開', async ({ browser }) => {
  const developerContext = await contextFor(browser, 'developer');
  const page = await developerContext.newPage();

  // 工房の7ステップ
  await page.goto('/workshop/new', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /システム調査/ }).click();
  await page.getByRole('button', { name: '次へ' }).click();

  state.name = uniqueName('設定診断');
  await expect(page.getByLabel(/^名前/)).toBeVisible();
  await page.getByLabel(/^名前/).fill(state.name);
  await page.getByLabel(/^代わりの人/).fill('佐藤 基盤');
  await page.getByRole('button', { name: '次へ' }).click();

  await expect(page.getByLabel(/^エージェントへの指示/)).toBeVisible();
  await page.getByRole('button', { name: '次へ' }).click();

  await expect(page.getByText('道具（MCP相当）')).toBeVisible();
  await page.getByRole('button', { name: '次へ' }).click();

  await expect(page.getByText('5. 安全装置')).toBeVisible();
  await page.getByRole('button', { name: '次へ' }).click();

  await expect(page.getByText('6. サンドボックステスト')).toBeVisible();
  await page.getByRole('button', { name: /テストを実行/ }).click();
  await expect(page.getByText('指示の乗っ取り')).toBeVisible();
  await expect(page.getByText('暴走の防止')).toBeVisible();
  await page.getByRole('button', { name: '次へ' }).click();

  await expect(page.getByText('7. 確認・提出')).toBeVisible();
  await expect(page.getByText('承認ルート')).toBeVisible();
  await page.getByRole('button', { name: '審査に提出' }).click();
  await page.waitForURL('**/workshop');
  await expect(page.getByText(state.name).first()).toBeVisible();
  await expect(page.getByText('審査中').first()).toBeVisible();

  // セキュリティ審査
  const securityContext = await contextFor(browser, 'security');
  const security = await securityContext.newPage();
  await security.goto('/review', { waitUntil: 'networkidle' });
  await security.getByText(state.name).first().click();
  await security.waitForURL(/\/review\/[0-9a-f-]+$/);
  const securityChecks = security.getByRole('checkbox');
  await expect(securityChecks).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) await securityChecks.nth(index).check();
  await security.getByLabel('コメント').fill('E2E: 読み取り専用で権限は最小限です');
  await security.getByRole('button', { name: '承認する' }).click();
  await expect(security.getByText('承認しました')).toBeVisible();
  await securityContext.close();

  // 業務部門の承認
  const approverContext = await contextFor(browser, 'approver');
  const approver = await approverContext.newPage();
  await approver.goto('/review', { waitUntil: 'networkidle' });
  await approver.getByText(state.name).first().click();
  await approver.waitForURL(/\/review\/[0-9a-f-]+$/);
  const approverChecks = approver.getByRole('checkbox');
  for (let index = 0; index < 3; index += 1) await approverChecks.nth(index).check();
  await approver.getByLabel('コメント').fill('E2E: 業務目的を確認しました');
  await approver.getByRole('button', { name: '承認する' }).click();
  await expect(approver.getByText('承認しました')).toBeVisible();
  await approverContext.close();

  // 最終承認 → 公開
  const adminContext = await contextFor(browser, 'admin');
  const admin = await adminContext.newPage();
  await admin.goto('/review', { waitUntil: 'networkidle' });
  await admin.getByText(state.name).first().click();
  await admin.waitForURL(/\/review\/[0-9a-f-]+$/);
  const adminChecks = admin.getByRole('checkbox');
  for (let index = 0; index < 3; index += 1) await adminChecks.nth(index).check();
  await admin.getByLabel('コメント').fill('E2E: 公開を承認します');
  await admin.getByRole('button', { name: '承認する' }).click();
  await expect(admin.getByText(/公開しました/)).toBeVisible();
  const toastText = await admin.getByText(/公開しました/).innerText();
  const match = toastText.match(/AGT-\d{4}-\d{4}/);
  state.agentCode = match ? match[0] : null;
  expect(state.agentCode).toMatch(/^AGT-\d{4}-\d{4}$/);

  // カタログに掲載され、Agent IDが表示される
  await admin.goto('/catalog', { waitUntil: 'networkidle' });
  await admin.getByLabel('検索').fill(state.name);
  await expect(admin.getByText(state.name).first()).toBeVisible();
  await admin.getByText(state.name).first().click();
  await expect(admin.getByRole('dialog')).toContainText(state.agentCode as string);
  await adminContext.close();
  await developerContext.close();
});

async function issueLease(browser: Browser, leavePage = false): Promise<string> {
  const userContext = await contextFor(browser, 'user');
  const user = await userContext.newPage();
  await user.goto('/catalog', { waitUntil: 'networkidle' });
  await user.getByLabel('検索').fill(state.name);
  await user.getByText(state.name).first().click();
  await user.getByLabel('利用目的').fill('E2E: 現場の設定確認に利用するため');
  await user.getByRole('button', { name: /利用申請を送信/ }).click();
  const requestDialog = user.getByRole('dialog');
  await expect(requestDialog).toContainText('利用申請を受け付けました');
  const requestText = await requestDialog.innerText();
  const requestMatch = requestText.match(/REQ-\d{4}-\d{4}/);
  if (!requestMatch) throw new Error('利用申請の受付番号がありません');
  const requestNo = requestMatch[0];
  await requestDialog.locator('.modal-foot').getByRole('button', { name: '閉じる' }).click();
  // 基盤管理者の承認ではまだ貸出・鍵発行を行わない。
  const adminContext = await contextFor(browser, 'admin');
  const admin = await adminContext.newPage();
  await admin.goto('/requests', { waitUntil: 'networkidle' });
  const requestCard = admin.locator('article.card').filter({ hasText: requestNo });
  await expect(requestCard).toBeVisible();
  await requestCard.getByRole('button', { name: '承認する' }).click();
  const decisionDialog = admin.getByRole('dialog');
  await decisionDialog.getByLabel(/コメント/).fill('E2E: L2のため基盤管理者が承認');
  await decisionDialog.getByRole('button', { name: '承認する' }).click();
  await expect(admin.getByText('申請を承認しました')).toBeVisible();
  await expect(admin.getByRole('dialog')).toHaveCount(0);
  await admin.getByRole('tab', { name: /受取待ち/ }).click();
  await expect(requestCard).toContainText('受取待ち');
  await expect(requestCard.getByRole('button')).toHaveCount(0);
  await admin.getByRole('tab', { name: /貸出中/ }).click();
  await expect(requestCard).toHaveCount(0);

  // 利用期間内の申請者本人が一度だけ受け取る。アサーションに鍵そのものを渡さない。
  await user.bringToFront();
  await user.goto('/requests');
  await user.getByRole('tab', { name: /受取待ち/ }).click();
  const own = user.getByRole('article').filter({ hasText: requestNo });
  await own.getByRole('button', { name: '鍵を受け取る' }).click();
  await user.getByRole('dialog').getByRole('button', { name: '鍵を受け取る' }).click();
  const keyDialog = user.getByRole('dialog', { name: '貸出鍵を発行しました' });
  await expect(keyDialog.getByText(/この鍵は一度だけ表示されます/)).toBeVisible();
  expect(await keyDialog.locator('.pre').evaluate((el) => (el.textContent ?? '').length > 12)).toBe(true);
  if (leavePage) {
    await user.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    const notice = user.getByRole('dialog', { name: '鍵を受け取る' });
    await expect(notice.getByRole('alert')).toContainText('再表示できません');
    await expect(notice.locator('.pre')).toHaveCount(0);
    await notice.locator('.modal-foot').getByRole('button', { name: '閉じる' }).click();
    await user.getByRole('tab', { name: /貸出中/ }).click();
  } else {
    await keyDialog.locator('.modal-foot').getByRole('button', { name: '閉じる' }).click();
  }
  await expect(keyDialog).toHaveCount(0);
  await expect(own.getByRole('button', { name: '返却する' })).toBeVisible();
  await user.reload();
  await user.getByRole('tab', { name: /受取待ち/ }).click();
  await expect(own).toHaveCount(0);
  await expect(user.getByRole('dialog')).toHaveCount(0);
  await userContext.close();
  await admin.getByRole('button', { name: '更新' }).click();
  await expect(requestCard.getByRole('button', { name: '返却する' })).toBeVisible();
  await adminContext.close();
  return requestNo;
}

test('フロー2: カタログ→利用申請→承認→申請者本人の鍵受取→返却', async ({ browser }) => {
  const requestNo = await issueLease(browser);

  // セキュリティ担当は他人の鍵を失効できるが、代理返却はできない。
  const securityContext = await contextFor(browser, 'security');
  const security = await securityContext.newPage();
  await security.goto('/requests');
  await security.getByRole('tab', { name: /貸出中/ }).click();
  const otherLease = security.getByRole('article').filter({ hasText: requestNo });
  await expect(otherLease.getByRole('button', { name: '鍵を失効' })).toBeVisible();
  await expect(otherLease.getByRole('button', { name: '返却する' })).toHaveCount(0);
  await securityContext.close();

  // 利用者が返却する
  const userAgain = await contextFor(browser, 'user');
  const userPage = await userAgain.newPage();
  await userPage.goto('/requests', { waitUntil: 'networkidle' });
  await userPage.getByRole('tab', { name: /貸出中/ }).click();
  const leaseCard = userPage.locator('article.card').filter({ hasText: requestNo });
  await expect(leaseCard).toBeVisible();
  await expect(leaseCard.getByRole('button', { name: '鍵を失効' })).toHaveCount(0);
  await leaseCard.getByRole('button', { name: '返却する' }).click();
  const returnDialog = userPage.getByRole('dialog');
  await returnDialog.getByLabel('理由').fill('E2E: 利用終了');
  await returnDialog.getByRole('button', { name: '返却する' }).click();
  await expect(userPage.getByText('返却しました').first()).toBeVisible();
  await userPage.getByRole('tab', { name: /終了・却下/ }).click();
  await expect(leaseCard.getByText('返却済み', { exact: true })).toBeVisible();
  await userAgain.close();
});

test('フロー3: 緊急停止→鍵失効→再開→監査ログの整合性', async ({ browser }) => {
  // フロー2の鍵は返却済みなので、停止時に失効させる新しい鍵を発行する。
  const requestNo = await issueLease(browser, true);
  const adminContext = await contextFor(browser, 'admin');
  const admin = await adminContext.newPage();
  await admin.goto('/kill-switch', { waitUntil: 'networkidle' });
  const row = admin.getByRole('row').filter({ hasText: state.name });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /停止/ }).click();
  const suspendDialog = admin.getByRole('dialog');
  await suspendDialog.getByLabel(/^停止理由/).fill('E2E: 異常を検知した想定で停止します');
  await suspendDialog.getByRole('button', { name: '停止する' }).click();
  const resultDialog = admin.getByRole('dialog');
  await expect(resultDialog).toContainText('停止処理が完了しました');
  await expect(resultDialog.locator('.between').filter({ hasText: '失効した鍵' }).locator('b')).toHaveText('1件');
  await resultDialog.locator('.modal-foot').getByRole('button', { name: '閉じる' }).click();
  await expect(admin.getByRole('row').filter({ hasText: state.name })).toContainText('停止中');

  // 停止中はカタログに出ない
  const userContext = await contextFor(browser, 'user');
  const user = await userContext.newPage();
  await user.goto('/catalog', { waitUntil: 'networkidle' });
  await user.getByLabel('検索').fill(state.name);
  await expect(user.getByText('公開中のエージェントがありません')).toBeVisible();
  await userContext.close();

  // セキュリティ担当が再開を申請。最終承認までは停止を維持し、却下には理由が必要。
  const securityContext = await contextFor(browser, 'security');
  const security = await securityContext.newPage();
  await security.goto('/kill-switch');
  const securityRow = security.getByRole('row').filter({ hasText: state.name });
  await securityRow.getByRole('button', { name: '再開を申請' }).click();
  const securityDialog = security.getByRole('dialog');
  await securityDialog.getByLabel(/^再開理由/).fill('E2E: 初回の点検を完了');
  await securityDialog.getByRole('button', { name: '再開を申請' }).click();
  await expect(securityRow).toContainText('再開申請中');
  await expect(securityRow).toContainText('停止中');
  await expect(security.getByRole('button', { name: '再開を承認' })).toHaveCount(0);
  await securityContext.close();

  await admin.goto('/requests');
  const pending = admin.getByRole('group', { name: state.name, exact: true });
  await expect(pending).toContainText('E2E: 初回の点検を完了');
  await pending.getByRole('button', { name: '再開を却下' }).click();
  const rejectDialog = admin.getByRole('dialog');
  await rejectDialog.getByRole('button', { name: '再開を却下' }).click();
  await expect(rejectDialog.getByRole('alert')).toContainText('却下理由は5文字以上');
  await rejectDialog.getByLabel(/^却下理由/).fill('E2E: 再発防止策を明記してください');
  await rejectDialog.getByRole('button', { name: '再開を却下' }).click();
  await expect(admin.getByText('再開申請を却下しました')).toBeVisible();
  await expect(pending).toHaveCount(0);

  // 基盤管理者が再申請し、再読込を挟んでから最終承認する。
  await admin.goto('/kill-switch');
  await expect(row).toContainText('停止中');
  await row.getByRole('button', { name: '再開を申請' }).click();
  const resumeDialog = admin.getByRole('dialog');
  await resumeDialog.getByLabel(/^再開理由/).fill('E2E: 原因を確認し再発防止策を実施しました');
  await resumeDialog.getByRole('button', { name: '再開を申請' }).click();
  await expect(row).toContainText('再開申請中');
  await admin.reload();
  await expect(row).toContainText('停止中');
  await pending.getByRole('button', { name: '再開を承認' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: '再開を承認' }).click();
  await expect(admin.getByText('再開しました').first()).toBeVisible();
  await expect(admin.getByRole('row').filter({ hasText: state.name })).toContainText('公開中');

  // 再開しても失効した鍵は復活しない。
  await admin.goto('/requests');
  await admin.getByRole('tab', { name: /貸出中/ }).click();
  const revoked = admin.getByRole('article').filter({ hasText: requestNo });
  await expect(revoked).toHaveCount(0);
  await admin.getByRole('tab', { name: /終了・却下/ }).click();
  await expect(revoked.getByText('失効', { exact: true })).toBeVisible();
  await expect(revoked.getByRole('button')).toHaveCount(0);

  // 監査ログのハッシュ鎖
  await admin.goto('/audit', { waitUntil: 'networkidle' });
  await admin.getByRole('button', { name: /整合性を検証/ }).click();
  await expect(admin.getByText('ハッシュ鎖は整合しています')).toBeVisible();
  await adminContext.close();
});
