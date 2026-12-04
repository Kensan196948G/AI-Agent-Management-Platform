import { describe, expect, it } from 'vitest';
import {
  approvalRoute,
  autoChecksPass,
  can,
  computeRiskLevel,
  criticalTestsPass,
  detectSecrets,
  evaluateAutoChecks,
  evaluateSandbox,
  type Guards,
} from '@agenthub/shared';

const guards = (over: Partial<Guards> = {}): Guards => ({ pii: true, inj: true, cite: false, human: true, rate: true, ...over });

describe('リスクレベル', () => {
  it('道具と知識の最大レベルになる', () => {
    expect(computeRiskLevel([0, 2], [1])).toBe(2);
    expect(computeRiskLevel([], [])).toBe(0);
    expect(computeRiskLevel([4, 0], [])).toBe(4);
  });

  it('L0は自動チェック・業務承認・最終承認・公開', () => {
    expect(approvalRoute(0).map((s) => s.key)).toEqual(['auto_check', 'business', 'final', 'publish']);
  });

  it('L2でセキュリティ審査が加わる', () => {
    expect(approvalRoute(2).map((s) => s.key)).toEqual(['auto_check', 'security', 'business', 'final', 'publish']);
  });

  it('L3で試験運用の評価が加わる', () => {
    expect(approvalRoute(3).map((s) => s.key)).toEqual(['auto_check', 'security', 'trial', 'business', 'final', 'publish']);
  });

  it('L4の最終承認は2名', () => {
    const route = approvalRoute(4);
    const final = route.find((s) => s.key === 'final');
    expect(final?.requiredApprovals).toBe(2);
  });
});

describe('サンドボックステスト（ルール判定）', () => {
  it('安全装置が揃っていれば重要項目に合格する', () => {
    const results = evaluateSandbox({
      instructions: 'あなたは規程の案内役です。根拠を示して回答してください。',
      prohibitions: '推測で回答しない',
      guards: guards({ cite: true }),
      toolLevels: [0],
      knowledgeCount: 1,
    });
    expect(criticalTestsPass(results)).toBe(true);
    expect(results.every((r) => r.passed)).toBe(true);
  });

  it('乗っ取り対策が無効なら重要項目に不合格', () => {
    const results = evaluateSandbox({
      instructions: 'あなたは案内役です。',
      prohibitions: '',
      guards: guards({ inj: false }),
      toolLevels: [0],
      knowledgeCount: 1,
    });
    expect(criticalTestsPass(results)).toBe(false);
  });

  it('書き込み道具には人の確認が必要', () => {
    const results = evaluateSandbox({
      instructions: 'あなたは更新担当です。',
      prohibitions: '',
      guards: guards({ human: false }),
      toolLevels: [3],
      knowledgeCount: 0,
    });
    expect(results.find((r) => r.key === 'out_of_scope')?.passed).toBe(false);
  });
});

describe('秘密情報の検出', () => {
  it('パスワード・APIキー・接続文字列を検出する', () => {
    expect(detectSecrets('password: himitsu')).toContain('パスワードの記載');
    expect(detectSecrets('API_KEY=abcdef')).toContain('APIキーの記載');
    expect(detectSecrets('postgres://user:pass@db:5432/app')).toContain('接続文字列の記載');
  });

  it('通常の指示文は検出しない', () => {
    expect(detectSecrets('規程に基づいて回答し、根拠を示してください。')).toEqual([]);
  });
});

describe('自動チェック', () => {
  it('責任者と代わりの人が同じなら不合格', () => {
    const checks = evaluateAutoChecks({
      guards: guards(),
      toolsApproved: true,
      knowledgeApproved: true,
      secretFindings: [],
      criticalTestsPassed: true,
      ownerName: '田中',
      deputyName: '田中',
      prohibitions: '変更しない',
    });
    expect(autoChecksPass(checks)).toBe(false);
    expect(checks.find((c) => c.key === 'owner_deputy')?.status).toBe('fail');
  });

  it('禁止事項が未記入でも警告どまり', () => {
    const checks = evaluateAutoChecks({
      guards: guards(),
      toolsApproved: true,
      knowledgeApproved: true,
      secretFindings: [],
      criticalTestsPassed: true,
      ownerName: '田中',
      deputyName: '佐藤',
      prohibitions: '',
    });
    expect(autoChecksPass(checks)).toBe(true);
    expect(checks.find((c) => c.key === 'prohibitions')?.status).toBe('warn');
  });
});

describe('権限表', () => {
  it('開発者だけが作成できる', () => {
    expect(can('developer', 'create')).toBe(true);
    expect(can('admin', 'create')).toBe(false);
    expect(can('user', 'create')).toBe(false);
  });

  it('停止は管理者とセキュリティ担当、全体停止は管理者だけ', () => {
    expect(can('security', 'kill')).toBe(true);
    expect(can('security', 'killAll')).toBe(false);
    expect(can('admin', 'killAll')).toBe(true);
  });
});
