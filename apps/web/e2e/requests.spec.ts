import { expect, test, type Page } from '@playwright/test';
import { contextFor, uniqueName } from './helpers';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

function jstDay(offset: number): string {
  return new Date(Date.now() + 9 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
}

test('L4の再開申請は一次承認と最終承認を分け、同一人物の二重判断を表示しない', async ({ browser }) => {
  const approver = await contextFor(browser, 'approver');
  const admin = await contextFor(browser, 'admin');
  try {
    // 担当者の組み合わせと中間状態を固定。実際の申請・却下・再開はフロー3で確認する。
    const agentName = uniqueName('二段階再開');
    let needsReview = true;
    let samePerson = true;
    const first = await approver.newPage();
    const final = await admin.newPage();
    for (const page of [first, final]) {
      await page.route('**/api/resume-requests', (route) => route.fulfill({ json: { requests: [{
        id: 'resume-test', agentId: 'l4-test', agentName, requestedBy: '申請者', reason: '二段階の確認',
        needsReview, canDecide: page === first ? needsReview : !needsReview && !samePerson,
      }] } }));
    }
    await first.route('**/api/resume-requests/resume-test/decision', (route) => {
      needsReview = false;
      return route.fulfill({ json: { status: 'reviewed' } });
    });
    await final.goto('/requests');
    const finalGroup = final.getByRole('group', { name: agentName });
    await expect(finalGroup).toContainText('一次承認待ち');
    await expect(finalGroup.getByRole('button')).toHaveCount(0);
    await first.goto('/requests');
    const firstGroup = first.getByRole('group', { name: agentName });
    await firstGroup.getByRole('button', { name: '一次承認' }).click();
    await first.getByRole('dialog').getByRole('button', { name: '一次承認' }).click();
    await expect(firstGroup).toContainText('最終承認待ち');
    await expect(firstGroup.getByRole('button')).toHaveCount(0);
    await final.reload();
    await expect(finalGroup).toContainText('別の担当者による判断が必要です');
    await expect(finalGroup.getByRole('button')).toHaveCount(0);
    samePerson = false;
    await final.reload();
    await expect(finalGroup.getByRole('button', { name: '再開を承認' })).toBeEnabled();
  } finally {
    await Promise.all([approver.close(), admin.close()]);
  }
});

async function apply(page: Page, purpose: string, scheduled = false) {
  await page.goto('/catalog');
  await page.getByRole('button', { name: '社内文書QA の詳細を開く' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('利用目的').fill(purpose);
  if (scheduled) {
    await dialog.getByLabel('開始日').fill(jstDay(-2));
    await dialog.getByLabel('終了日').fill(jstDay(-1));
    await dialog.getByRole('button', { name: '利用申請を送信' }).click();
    await expect(dialog.getByRole('alert')).toContainText('終了日は本日以降');
    await dialog.getByLabel('開始日').fill(jstDay(2));
    await dialog.getByLabel('終了日').fill(jstDay(3));
  }
  await dialog.getByRole('button', { name: '利用申請を送信' }).click();
  await dialog.getByRole('link', { name: '受払・承認へ' }).click();
  const card = page.getByRole('article').filter({ hasText: purpose });
  await expect(card).toContainText('承認待ち');
  return card;
}

test('本人の決裁は禁止し、取り下げは本人が確認した場合だけ確定する', async ({ browser }) => {
  const approver = await contextFor(browser, 'approver');
  const admin = await contextFor(browser, 'admin');
  try {
    const applicant = await approver.newPage();
    const purpose = uniqueName('取り下げ確認');
    const own = await apply(applicant, purpose);
    await expect(own.getByRole('button', { name: '承認する' })).toBeDisabled();
    await expect(own.getByRole('button', { name: '却下する' })).toBeDisabled();
    await expect(own).toContainText('自分の申請は承認・却下できません');
    const other = await admin.newPage();
    await other.goto('/requests');
    const otherCard = other.getByRole('article').filter({ hasText: purpose });
    await expect(otherCard.getByRole('button', { name: '承認する' })).toBeEnabled();
    await expect(otherCard.getByRole('button', { name: '申請を取り下げる' })).toHaveCount(0);

    await applicant.bringToFront();
    const withdraw = own.getByRole('button', { name: '申請を取り下げる' });
    const modal = applicant.getByRole('dialog');
    await withdraw.click();
    await modal.getByRole('button', { name: 'キャンセル' }).click();
    await expect(withdraw).toBeEnabled();
    await withdraw.click();
    await modal.getByRole('button', { name: '申請を取り下げる' }).click();
    await expect(own).toContainText('取り下げ済み');
    await expect(own.getByRole('button')).toHaveCount(0);
    await other.reload();
    await other.getByRole('tab', { name: /終了・却下/ }).click();
    await expect(otherCard).toContainText('取り下げ済み');
    await expect(otherCard.getByRole('button')).toHaveCount(0);
  } finally {
    await Promise.all([approver.close(), admin.close()]);
  }
});

test('未来の利用期間は承認できるが、開始前に本人が鍵を受け取ることはできない', async ({ browser }) => {
  const user = await contextFor(browser, 'user');
  const approver = await contextFor(browser, 'approver');
  try {
    const applicant = await user.newPage();
    const purpose = uniqueName('利用開始日の確認');
    const own = await apply(applicant, purpose, true);
    const reviewer = await approver.newPage();
    await reviewer.goto('/requests');
    const card = reviewer.getByRole('article').filter({ hasText: purpose });
    await card.getByRole('button', { name: '承認する' }).click();
    await reviewer.getByRole('dialog').getByRole('button', { name: '承認する' }).click();
    await expect(reviewer.getByText('申請を承認しました')).toBeVisible();
    await applicant.reload();
    await applicant.getByRole('tab', { name: /受取待ち/ }).click();
    await expect(own).toContainText('利用開始前');
    await expect(own.getByRole('button')).toHaveCount(0);
    await applicant.getByRole('tab', { name: /貸出中/ }).click();
    await expect(own).toHaveCount(0);
  } finally {
    await Promise.all([user.close(), approver.close()]);
  }
});

test('別ロールの自己決裁・未受取の期限切れ・停止取消・受取直前のアカウント変更を区別する', async ({ browser }) => {
  const context = await contextFor(browser, 'admin');
  try {
    const page = await context.newPage();
    const common = {
      agentName: '状態の表示確認', riskLevel: 1, department: '検証', requesterName: '申請者',
      createdAt: '2026-01-01T00:00:00Z', periodStart: jstDay(-2), periodEnd: jstDay(1),
      isRequester: true, isSelfDecision: true, canClaim: false, lease: null,
    };
    await page.route('**/api/usage-requests', (route) => route.fulfill({ json: { requests: [
      { ...common, id: 'self', requestNo: 'SELF', status: 'pending', isRequester: false },
      { ...common, id: 'expired', requestNo: 'EXPIRED', status: 'approved', periodEnd: jstDay(-1), claimState: 'expired' },
      { ...common, id: 'stopped', requestNo: 'STOPPED', status: 'cancelled', cancellationReason: 'stopped' },
      { ...common, id: 'ready', requestNo: 'READY', status: 'approved', claimState: 'ready', canClaim: true },
    ] } }));
    await page.goto('/requests');
    const card = (name: string) => page.getByRole('article').filter({ hasText: name });
    await expect(card('SELF').getByRole('button', { name: '承認する' })).toBeDisabled();
    await expect(card('SELF').getByRole('button', { name: '却下する' })).toBeDisabled();
    await expect(card('SELF').getByRole('button', { name: '申請を取り下げる' })).toHaveCount(0);
    await page.getByRole('tab', { name: /終了・却下/ }).click();
    await expect(card('EXPIRED')).toContainText('受取期限切れ');
    await expect(card('STOPPED')).toContainText('停止による取消');
    await expect(page.getByRole('article').getByRole('button')).toHaveCount(0);
    await page.getByRole('tab', { name: /受取待ち/ }).click();
    await card('READY').getByRole('button', { name: '鍵を受け取る' }).click();
    let claims = 0;
    await page.route('**/api/usage-requests/*/claim', (route) => {
      claims++;
      return route.abort();
    });
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: { id: 'changed-account' } } }));
    const modal = page.getByRole('dialog');
    await modal.getByRole('button', { name: '鍵を受け取る' }).click();
    await expect(modal.getByRole('alert')).toContainText('ログイン状態');
    expect(claims).toBe(0);
  } finally {
    await context.close();
  }
});
