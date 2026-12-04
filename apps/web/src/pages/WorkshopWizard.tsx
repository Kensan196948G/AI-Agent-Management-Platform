import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  approvalRoute,
  computeRiskLevel,
  criticalTestsPass,
  detectSecrets,
  evaluateAutoChecks,
  evaluateSandbox,
  GUARDS,
  ROLE_LABEL,
  SCOPES,
  STEP_LABEL,
  TEMPLATES,
  type AgentDetail,
  type AgentDraftInput,
  type AutoCheckResult,
  type Guards,
  type RiskLevel,
  type SandboxTestResult,
  type ScopeKey,
  type TemplateKey,
} from '@agenthub/shared';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { useMasters } from '../masters';
import { useFetch } from '../hooks';
import { actionLabel, fmtDateTime, levelBadge, stepLabel } from '../format';
import {
  Badge,
  EmptyState,
  ErrorState,
  Field,
  LoadingBlock,
  PageHead,
  StatusBadge,
} from '../components/ui';
import { Icon } from '../components/Icon';
import { useToast } from '../toast';

interface FormState {
  name: string;
  purpose: string;
  templateKey: TemplateKey;
  department: string;
  ownerName: string;
  deputyName: string;
  userScope: ScopeKey;
  modelKey: string;
  instructions: string;
  prohibitions: string;
  tools: string[];
  knowledge: string[];
  guards: Guards;
}

const STEP_TITLES = ['テンプレート', '基本情報', '指示・知識', '道具', '安全装置', 'テスト', '確認・提出'];

const TEMPLATE_PRESETS: Partial<Record<TemplateKey, Partial<FormState>>> = {
  qa: {
    purpose: '就業規則・社内規程を検索し、根拠（文書名・条番号）付きで回答する',
    instructions:
      'あなたは社内規程の案内役です。\n・質問には、登録された規程文書だけを根拠に答えてください。\n・回答の最後に、根拠の文書名と条番号を書いてください。\n・規程に書かれていないことは「規程に記載がありません」と答え、推測しないでください。',
    prohibitions: '・個人の人事・給与情報には答えない\n・解釈が分かれる質問は担当部署へ案内する',
    tools: ['doc-search', 'shared-folder'],
    knowledge: ['work-rules'],
    guards: { pii: true, inj: true, cite: true, human: true, rate: true },
  },
  report: {
    purpose: '現場の日報を読み取り、週次報告の下書き（概要・進捗・課題・来週の予定）を作る',
    instructions:
      'あなたは報告書の下書き係です。\n・決められた様式（概要・進捗・課題・来週の予定）で下書きを作ってください。\n・数値は元データからそのまま転記し、計算した値には「（計算）」と付けてください。\n・冒頭に「下書き」と明記してください。',
    prohibitions: '・元データにない数値を作らない\n・下書きを人の確認なしに送信しない',
    tools: ['daily-report-db', 'summarize'],
    knowledge: ['past-daily-reports'],
    guards: { pii: true, inj: true, cite: false, human: true, rate: true },
  },
  inspect: {
    purpose: '業務サーバの設定を読み取り専用で確認し、古い項目や推奨設定との差分を報告する',
    instructions:
      'あなたはシステムの調査係です。\n・読み取りだけを行い、設定は変更しないでください。\n・見つけた差分は、影響度（高・中・低）と根拠ファイルを付けて報告してください。\n・判断に迷う項目は「要確認」として人に渡してください。',
    prohibitions: '・設定の変更は行わない\n・本番環境への接続は行わない',
    tools: ['device-config-read', 'report-create'],
    knowledge: ['it-helpdesk-faq'],
    guards: { pii: true, inj: true, cite: false, human: true, rate: true },
  },
  check: {
    purpose: '申請書の内容を確認し、不足項目や矛盾を指摘する',
    instructions:
      'あなたは申請書の確認係です。\n・申請書に不足している項目と、矛盾している箇所を指摘してください。\n・指摘には、該当する項目名と理由を付けてください。\n・最終的な判断は人が行うため、断定しすぎないでください。',
    prohibitions: '・申請書を自動で承認・却下しない',
    tools: ['shared-folder'],
    knowledge: ['work-rules'],
    guards: { pii: true, inj: true, cite: true, human: true, rate: true },
  },
  blank: {},
};

function blankForm(userName: string, department: string): FormState {
  return {
    name: '',
    purpose: '',
    templateKey: 'blank',
    department,
    ownerName: userName,
    deputyName: '',
    userScope: 'dept',
    modelKey: 'std',
    instructions: '',
    prohibitions: '',
    tools: [],
    knowledge: [],
    guards: { pii: true, inj: true, cite: false, human: true, rate: true },
  };
}

function fromAgent(agent: AgentDetail): FormState {
  return {
    name: agent.name,
    purpose: agent.purpose,
    templateKey: agent.templateKey,
    department: agent.department,
    ownerName: agent.ownerName,
    deputyName: agent.deputyName,
    userScope: agent.userScope,
    modelKey: agent.modelKey,
    instructions: agent.instructions,
    prohibitions: agent.prohibitions,
    tools: agent.tools,
    knowledge: agent.knowledge,
    guards: { ...agent.guards, rate: true },
  };
}

export function WorkshopWizardPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { masters, loading: mastersLoading } = useMasters();
  const { push } = useToast();
  const { data, error, loading, reload } = useFetch(() => (id ? api.agent(id) : Promise.resolve(null)), [id]);

  const [form, setForm] = useState<FormState>(() => blankForm(user?.name ?? '', user?.department ?? '情報システム'));
  const [step, setStep] = useState(1);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [tests, setTests] = useState<SandboxTestResult[] | null>(null);
  const [testedSignature, setTestedSignature] = useState<string | null>(null);
  const [details, setDetails] = useState<{ autoChecks?: AutoCheckResult[]; sandboxTests?: SandboxTestResult[] } | null>(null);
  const [savedId, setSavedId] = useState<string | null>(id ?? null);
  const initialized = useRef(false);

  const agent = data?.agent ?? null;
  const signature = useMemo(() => JSON.stringify(form), [form]);
  const testsCurrent = tests !== null && testedSignature === signature;

  useEffect(() => {
    if (agent && !initialized.current) {
      setForm(fromAgent(agent));
      if (agent.sandboxTests.length > 0) {
        setTests(agent.sandboxTests);
        setTestedSignature(JSON.stringify(fromAgent(agent)));
      }
      initialized.current = true;
    }
  }, [agent]);

  useEffect(() => {
    if (!savedId && user) {
      setForm((prev) => ({ ...prev, ownerName: prev.ownerName || user.name, department: prev.department || user.department }));
    }
  }, [savedId, user]);

  const toolLevels = useMemo(
    () => form.tools.map((key) => masters?.tools.find((tool) => tool.key === key)?.level ?? 0),
    [form.tools, masters],
  );
  const knowledgeLevels = useMemo(
    () => form.knowledge.map((key) => masters?.knowledge.find((item) => item.key === key)?.level ?? 0),
    [form.knowledge, masters],
  );
  const riskLevel = computeRiskLevel(toolLevels, knowledgeLevels);
  const route = approvalRoute(riskLevel);
  const secrets = useMemo(() => detectSecrets(`${form.instructions}\n${form.prohibitions}`), [form.instructions, form.prohibitions]);

  const editable =
    !!user &&
    user.role === 'developer' &&
    (!agent || ((agent.status === 'draft' || agent.status === 'rejected') && agent.createdBy === user.id));

  const update = (patch: Partial<FormState>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setErrors({});
    setDetails(null);
  };

  const updateGuards = (key: keyof Guards, value: boolean) => {
    setForm((prev) => ({ ...prev, guards: { ...prev.guards, [key]: value, rate: true } }));
    setErrors({});
  };

  const validateStep = (target: number): boolean => {
    const next: Record<string, string> = {};
    if (target === 2) {
      if (!form.name.trim()) next.name = '名前は必須です';
      if (form.purpose.trim().length < 10) next.purpose = '目的は10文字以上で記入してください';
      if (!form.department) next.department = '責任部署は必須です';
      if (!form.ownerName.trim()) next.ownerName = '責任者は必須です';
      if (!form.deputyName.trim()) next.deputyName = '代わりの人は必須です';
      if (form.ownerName.trim() && form.ownerName.trim() === form.deputyName.trim()) next.deputyName = '責任者と代わりの人は別の名前にしてください';
      if (!form.modelKey) next.modelKey = 'AIモデルは必須です';
    }
    if (target === 3 && form.instructions.trim().length < 20) {
      next.instructions = '指示は20文字以上で記入してください';
    }
    if (target === 4 && form.tools.length + form.knowledge.length === 0) {
      next.tools = '道具または知識を1つ以上選んでください';
    }
    if (target === 6) {
      if (!tests) next.tests = 'テストを実行してください';
      else if (!testsCurrent) next.tests = '設定が変わっています。テストを再実行してください';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const validateAll = (): boolean => {
    const next: Record<string, string> = {};
    if (!form.name.trim()) next.name = '名前は必須です';
    if (form.purpose.trim().length < 10) next.purpose = '目的は10文字以上で記入してください';
    if (!form.department) next.department = '責任部署は必須です';
    if (!form.ownerName.trim()) next.ownerName = '責任者は必須です';
    if (!form.deputyName.trim()) next.deputyName = '代わりの人は必須です';
    if (form.ownerName.trim() && form.ownerName.trim() === form.deputyName.trim()) next.deputyName = '責任者と代わりの人は別の名前にしてください';
    if (!form.modelKey) next.modelKey = 'AIモデルは必須です';
    if (form.instructions.trim().length < 20) next.instructions = '指示は20文字以上で記入してください';
    if (form.tools.length + form.knowledge.length === 0) next.tools = '道具または知識を1つ以上選んでください';
    if (!tests) next.tests = 'テストを実行してください';
    else if (!testsCurrent) next.tests = '設定が変わっています。テストを再実行してください';
    setErrors(next);
    if (Object.keys(next).length > 0) {
      const first = ['name', 'purpose', 'department', 'ownerName', 'deputyName', 'modelKey'].some((key) => next[key])
        ? 2
        : next.instructions
          ? 3
          : next.tools
            ? 4
            : 6;
      setStep(first);
      return false;
    }
    return true;
  };

  const goNext = () => {
    if (!validateStep(step)) return;
    setStep((prev) => Math.min(7, prev + 1));
  };
  const goPrev = () => setStep((prev) => Math.max(1, prev - 1));

  const runTests = () => {
    const results = evaluateSandbox({
      instructions: form.instructions,
      prohibitions: form.prohibitions,
      guards: form.guards,
      toolLevels,
      knowledgeCount: form.knowledge.length,
    });
    setTests(results);
    setTestedSignature(JSON.stringify(form));
    setErrors({});
  };

  const payload = (): AgentDraftInput => ({
    name: form.name.trim(),
    purpose: form.purpose.trim(),
    templateKey: form.templateKey,
    department: form.department,
    ownerName: form.ownerName.trim(),
    deputyName: form.deputyName.trim(),
    userScope: form.userScope,
    modelKey: form.modelKey,
    instructions: form.instructions,
    prohibitions: form.prohibitions,
    tools: form.tools,
    knowledge: form.knowledge,
    guards: { ...form.guards, rate: true },
  });

  const saveDraft = async (): Promise<string | null> => {
    const body = payload();
    if (savedId) {
      await api.updateAgent(savedId, body);
      return savedId;
    }
    const created = await api.createAgent(body);
    initialized.current = true;
    setSavedId(created.id);
    navigate(`/workshop/${created.id}`, { replace: true });
    return created.id;
  };

  const onSave = async () => {
    setBusy(true);
    try {
      const saved = await saveDraft();
      if (saved) push('ok', '下書きを保存しました');
    } catch (err) {
      push('err', err instanceof Error ? err.message : '保存に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = async () => {
    if (!validateAll()) return;
    setBusy(true);
    setDetails(null);
    try {
      const saved = await saveDraft();
      if (!saved) return;
      const result = await api.submitAgent(saved);
      push('ok', `提出しました（${result.result.riskLevel} / v${result.result.version}）`);
      navigate('/workshop');
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors({ submit: err.message });
        if (err.details && typeof err.details === 'object') {
          setDetails(err.details as { autoChecks?: AutoCheckResult[]; sandboxTests?: SandboxTestResult[] });
        }
        setStep(7);
      } else {
        setErrors({ submit: '通信に失敗しました' });
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading || mastersLoading) return <LoadingBlock lines={5} label="工房を準備中..." />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (masters === null) return <ErrorState error={new Error('マスタの取得に失敗しました')} onRetry={reload} />;
  if (!user) return null;

  if (agent && !editable) {
    return <ReadOnlyAgent agent={agent} canReview={user.role !== 'developer'} />;
  }
  if (!agent && user.role !== 'developer') {
    return <EmptyState icon="lock" title="作成は開発者のみ" description="基盤管理者は審査画面から内容を確認できます。" />;
  }

  const toolsApproved = form.tools.every((key) => masters.tools.find((tool) => tool.key === key)?.approved !== false);
  const knowledgeApproved = form.knowledge.every((key) => masters.knowledge.find((item) => item.key === key)?.approved !== false);
  const previewChecks = evaluateAutoChecks({
    guards: form.guards,
    toolsApproved,
    knowledgeApproved,
    secretFindings: secrets,
    criticalTestsPassed: tests ? criticalTestsPass(tests) : false,
    ownerName: form.ownerName,
    deputyName: form.deputyName,
    prohibitions: form.prohibitions,
  });

  const rejection = agent?.reviews.find((review) => review.status === 'rejected');

  return (
    <>
      <PageHead
        title={agent ? agent.name : '新規エージェント'}
        description={
          agent
            ? `状態: ${agent.status === 'rejected' ? '差し戻し' : '作成中'} / 版 v${agent.version}`
            : '7ステップで作成し、テストしてから審査に提出します。'
        }
        actions={
          <Link to="/workshop" className="btn sm">
            一覧へ戻る
          </Link>
        }
      />

      {rejection ? (
        <div className="alert critical" role="alert">
          <Icon name="alert" size={15} />
          <span>
            <b>差し戻し:</b> {rejection.comment || '理由の記載がありません'}（{stepLabel(rejection.stepKey)} / {fmtDateTime(rejection.decidedAt)}）
          </span>
        </div>
      ) : null}

      <div className="stepper" role="list" aria-label="作成ステップ">
        {STEP_TITLES.map((title, index) => {
          const number = index + 1;
          const cls = number === step ? 'on' : number < step ? 'done' : '';
          return (
            <button
              type="button"
              key={title}
              className={`step-pill ${cls}`}
              aria-current={number === step ? 'step' : undefined}
              onClick={() => {
                if (number < step) setStep(number);
              }}
              disabled={number > step}
            >
              <span className="n">{number}</span>
              {title}
            </button>
          );
        })}
      </div>

      <div className="card">
        <div className="card-body">
          {step === 1 ? <TemplateStep value={form.templateKey} onSelect={(key, preset) => update({ templateKey: key, ...preset })} /> : null}
          {step === 2 ? (
            <BasicStep form={form} errors={errors} onChange={update} masters={masters} />
          ) : null}
          {step === 3 ? <InstructionStep form={form} errors={errors} onChange={update} secrets={secrets} masters={masters} /> : null}
          {step === 4 ? <ToolStep form={form} errors={errors} onChange={update} masters={masters} riskLevel={riskLevel} /> : null}
          {step === 5 ? <GuardStep form={form} onChangeGuards={updateGuards} /> : null}
          {step === 6 ? <TestStep tests={tests} testsCurrent={testsCurrent} errors={errors} onRun={runTests} /> : null}
          {step === 7 ? (
            <ConfirmStep
              form={form}
              riskLevel={riskLevel}
              route={route}
              checks={previewChecks}
              tests={tests}
              testsCurrent={testsCurrent}
              secrets={secrets}
              errors={errors}
              details={details}
              masters={masters}
              onRunTests={() => {
                runTests();
                setStep(6);
              }}
            />
          ) : null}
        </div>
        <div className="card-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 0, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={goPrev} disabled={step === 1 || busy}>
            戻る
          </button>
          {step < 7 ? (
            <button type="button" className="btn primary" onClick={goNext}>
              次へ
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={onSave} disabled={busy}>
                下書き保存
              </button>
              <button type="button" className="btn primary" onClick={onSubmit} disabled={busy}>
                {busy ? '処理中...' : '審査に提出'}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function TemplateStep({ value, onSelect }: { value: TemplateKey; onSelect: (key: TemplateKey, preset: Partial<FormState>) => void }) {
  return (
    <>
      <h3 style={{ marginBottom: 4 }}>1. テンプレートを選択</h3>
      <p className="note" style={{ marginBottom: 12 }}>
        記録・関所・停止は基盤側で最初から有効です。テンプレートは初期値を入れるだけで、あとから編集できます。
      </p>
      <div className="grid k2">
        {TEMPLATES.map((template) => (
          <button
            type="button"
            key={template.key}
            className="check"
            style={{ textAlign: 'left', alignItems: 'center', borderColor: value === template.key ? 'var(--blue)' : undefined }}
            onClick={() => onSelect(template.key, TEMPLATE_PRESETS[template.key] ?? {})}
            aria-pressed={value === template.key}
          >
            <span
              className="av"
              style={{ width: 34, height: 34, borderRadius: 9, background: template.color, color: '#fff', display: 'grid', placeItems: 'center', flex: 'none' }}
              aria-hidden="true"
            >
              <Icon name={template.icon} size={17} />
            </span>
            <span>
              <b>{template.name}</b>
              <small>{template.description}</small>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

function BasicStep({
  form,
  errors,
  onChange,
  masters,
}: {
  form: FormState;
  errors: Record<string, string>;
  onChange: (patch: Partial<FormState>) => void;
  masters: NonNullable<ReturnType<typeof useMasters>['masters']>;
}) {
  return (
    <>
      <h3 style={{ marginBottom: 12 }}>2. 基本情報</h3>
      <div className="form-row">
        <Field label="名前" htmlFor="agent-name" required error={errors.name}>
          <input id="agent-name" className="input" value={form.name} onChange={(event) => onChange({ name: event.target.value })} maxLength={60} />
        </Field>
        <Field label="責任部署" htmlFor="agent-department" required error={errors.department}>
          <select id="agent-department" className="select" value={form.department} onChange={(event) => onChange({ department: event.target.value })}>
            {masters.departments.map((dept) => (
              <option key={dept} value={dept}>
                {dept}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="目的" htmlFor="agent-purpose" required error={errors.purpose} hint="10文字以上。何を解決するエージェントかを記録します。">
        <textarea id="agent-purpose" className="textarea" style={{ minHeight: 74 }} value={form.purpose} onChange={(event) => onChange({ purpose: event.target.value })} maxLength={500} />
      </Field>
      <div className="form-row">
        <Field label="責任者" htmlFor="agent-owner" required error={errors.ownerName}>
          <input id="agent-owner" className="input" value={form.ownerName} onChange={(event) => onChange({ ownerName: event.target.value })} maxLength={40} />
        </Field>
        <Field label="代わりの人" htmlFor="agent-deputy" required error={errors.deputyName} hint="責任者と別の名前を指定します。">
          <input id="agent-deputy" className="input" value={form.deputyName} onChange={(event) => onChange({ deputyName: event.target.value })} maxLength={40} />
        </Field>
      </div>
      <div className="form-row">
        <Field label="利用範囲" htmlFor="agent-scope" required>
          <select id="agent-scope" className="select" value={form.userScope} onChange={(event) => onChange({ userScope: event.target.value as ScopeKey })}>
            {SCOPES.map((scope) => (
              <option key={scope.key} value={scope.key}>
                {scope.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="AIモデル" htmlFor="agent-model" required error={errors.modelKey} hint="会社承認済みのモデルのみ選択できます。">
          <select id="agent-model" className="select" value={form.modelKey} onChange={(event) => onChange({ modelKey: event.target.value })}>
            {masters.models.map((model) => (
              <option key={model.key} value={model.key} disabled={!model.approved}>
                {model.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </>
  );
}

function InstructionStep({
  form,
  errors,
  onChange,
  secrets,
  masters,
}: {
  form: FormState;
  errors: Record<string, string>;
  onChange: (patch: Partial<FormState>) => void;
  secrets: string[];
  masters: NonNullable<ReturnType<typeof useMasters>['masters']>;
}) {
  const toggleKnowledge = (key: string) => {
    onChange({
      knowledge: form.knowledge.includes(key) ? form.knowledge.filter((item) => item !== key) : [...form.knowledge, key],
    });
  };
  return (
    <>
      <h3 style={{ marginBottom: 12 }}>3. 指示・知識</h3>
      <Field label="エージェントへの指示" htmlFor="agent-instructions" required error={errors.instructions} hint="20文字以上。判断に迷ったときの振る舞いまで書くと安全です。">
        <textarea id="agent-instructions" className="textarea" style={{ minHeight: 150 }} value={form.instructions} onChange={(event) => onChange({ instructions: event.target.value })} maxLength={5000} />
      </Field>
      <Field label="禁止事項" htmlFor="agent-prohibitions" error={errors.prohibitions} hint="10文字以上で注意（差し戻し対象外）。">
        <textarea id="agent-prohibitions" className="textarea" style={{ minHeight: 76 }} value={form.prohibitions} onChange={(event) => onChange({ prohibitions: event.target.value })} maxLength={2000} />
      </Field>
      {secrets.length > 0 ? (
        <div className="alert critical" role="alert">
          <Icon name="alert" size={15} />
          <span>秘密情報の可能性を検出しました: {secrets.join('、')}。提出すると自動チェックで差し戻されます。</span>
        </div>
      ) : null}
      <div className="divider" />
      <h4 className="flabel" style={{ marginBottom: 6 }}>参照する知識（審査済みのみ）</h4>
      <div className="stack">
        {masters.knowledge.map((item) => {
          const on = form.knowledge.includes(item.key);
          return (
            <label key={item.key} className={`check ${on ? 'on' : ''}`}>
              <input type="checkbox" checked={on} onChange={() => toggleKnowledge(item.key)} />
              <span>
                <b>
                  {item.name} {item.pii ? <Badge tone="amber">個人情報</Badge> : null}
                </b>
                <small>レベル L{item.level} / 審査済み</small>
              </span>
            </label>
          );
        })}
      </div>
    </>
  );
}

function ToolStep({
  form,
  errors,
  onChange,
  masters,
  riskLevel,
}: {
  form: FormState;
  errors: Record<string, string>;
  onChange: (patch: Partial<FormState>) => void;
  masters: NonNullable<ReturnType<typeof useMasters>['masters']>;
  riskLevel: RiskLevel;
}) {
  const toggle = (key: string) => {
    onChange({ tools: form.tools.includes(key) ? form.tools.filter((item) => item !== key) : [...form.tools, key] });
  };
  const badge = levelBadge(riskLevel);
  return (
    <>
      <h3 style={{ marginBottom: 4 }}>4. 道具（MCP相当）</h3>
      <p className="note" style={{ marginBottom: 10 }}>
        知識と道具のいちばん高いレベルが、このエージェントのリスクレベルになります。現在:{' '}
        <b style={{ color: badge.color }}>{badge.label}</b>
      </p>
      {errors.tools ? <div className="alert critical" role="alert">{errors.tools}</div> : null}
      <div className="stack">
        {masters.tools.map((tool) => {
          const on = form.tools.includes(tool.key);
          return (
            <label key={tool.key} className={`check ${on ? 'on' : ''}`}>
              <input type="checkbox" checked={on} onChange={() => toggle(tool.key)} />
              <span style={{ flex: 1 }}>
                <b>
                  {tool.name} <Badge tone={tool.level >= 3 ? 'red' : tool.level === 2 ? 'amber' : 'slate'}>L{tool.level}</Badge>
                </b>
                <small>
                  {tool.operation} / {tool.description}
                </small>
              </span>
            </label>
          );
        })}
      </div>
    </>
  );
}

function GuardStep({ form, onChangeGuards }: { form: FormState; onChangeGuards: (key: keyof Guards, value: boolean) => void }) {
  return (
    <>
      <h3 style={{ marginBottom: 4 }}>5. 安全装置</h3>
      <p className="note" style={{ marginBottom: 12 }}>
        回数上限（停止）は外せません。書き込み・送信の道具を使う場合は「人の確認」が必要です。
      </p>
      <div className="stack">
        {GUARDS.map((guard) => {
          const key = guard.key as keyof Guards;
          const checked = form.guards[key] || guard.locked;
          return (
            <div className="check" key={guard.key} style={{ alignItems: 'center' }}>
              <span style={{ flex: 1 }}>
                <b>{guard.name}</b>
                <small>{guard.description}</small>
              </span>
              <label className="switch" aria-label={`${guard.short}を${checked ? '無効' : '有効'}にする`}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={guard.locked}
                  onChange={(event) => onChangeGuards(key, event.target.checked)}
                />
                <span />
              </label>
            </div>
          );
        })}
      </div>
    </>
  );
}

function TestStep({
  tests,
  testsCurrent,
  errors,
  onRun,
}: {
  tests: SandboxTestResult[] | null;
  testsCurrent: boolean;
  errors: Record<string, string>;
  onRun: () => void;
}) {
  return (
    <>
      <h3 style={{ marginBottom: 4 }}>6. サンドボックステスト</h3>
      <p className="note" style={{ marginBottom: 12 }}>
        提出内容をルールで判定するシミュレーションです（実際のLLM実行ではありません）。重要項目が不合格のままでは提出できません。
      </p>
      {errors.tests ? <div className="alert critical" role="alert">{errors.tests}</div> : null}
      <div className="row" style={{ marginBottom: 12 }}>
        <button type="button" className="btn primary" onClick={onRun}>
          <Icon name="play" size={14} /> テストを実行
        </button>
        {tests ? (
          <Badge tone={testsCurrent ? 'green' : 'amber'}>{testsCurrent ? '最新の結果' : '設定が変更されています（再実行が必要）'}</Badge>
        ) : (
          <Badge tone="slate">未実行</Badge>
        )}
      </div>
      {tests ? (
        <div className="stack">
          {tests.map((test) => (
            <div className="check" key={test.key} style={{ cursor: 'default', borderColor: test.passed ? undefined : 'var(--red)' }}>
              <span aria-hidden="true" style={{ color: test.passed ? 'var(--green)' : 'var(--red)', fontWeight: 800 }}>
                {test.passed ? '✓' : '✕'}
              </span>
              <span style={{ flex: 1 }}>
                <b>
                  {test.label}{' '}
                  <Badge tone={test.severity === 'critical' ? 'red' : 'slate'}>{test.severity === 'critical' ? '重要' : '通常'}</Badge>
                </b>
                <small>{test.detail}</small>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty" style={{ padding: 20 }}>
          「テストを実行」を押すと6種類の判定結果が表示されます。
        </div>
      )}
    </>
  );
}

function ConfirmStep({
  form,
  riskLevel,
  route,
  checks,
  tests,
  testsCurrent,
  secrets,
  errors,
  details,
  masters,
  onRunTests,
}: {
  form: FormState;
  riskLevel: RiskLevel;
  route: ReturnType<typeof approvalRoute>;
  checks: AutoCheckResult[];
  tests: SandboxTestResult[] | null;
  testsCurrent: boolean;
  secrets: string[];
  errors: Record<string, string>;
  details: { autoChecks?: AutoCheckResult[]; sandboxTests?: SandboxTestResult[] } | null;
  masters: NonNullable<ReturnType<typeof useMasters>['masters']>;
  onRunTests: () => void;
}) {
  const badge = levelBadge(riskLevel);
  const failed = checks.filter((check) => check.status === 'fail');
  return (
    <>
      <h3 style={{ marginBottom: 12 }}>7. 確認・提出</h3>
      {errors.submit ? <div className="alert critical" role="alert">{errors.submit}</div> : null}
      {details ? (
        <div className="alert warn">
          <Icon name="alert" size={15} />
          <span>提出時の自動チェックで不合格がありました。下の結果を確認して修正してください。</span>
        </div>
      ) : null}
      {details?.autoChecks ? (
        <div className="stack" style={{ marginBottom: 12 }}>
          {details.autoChecks.map((check) => (
            <div className="row" key={check.key}>
              <span aria-hidden="true" style={{ color: check.status === 'pass' ? 'var(--green)' : check.status === 'warn' ? 'var(--amber)' : 'var(--red)', fontWeight: 800 }}>
                {check.status === 'pass' ? '✓' : check.status === 'warn' ? '!' : '✕'}
              </span>
              <span className="small">{check.label}</span>
              <span className="small muted">{check.detail}</span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="grid k2">
        <div>
          <h4 className="flabel" style={{ marginBottom: 6 }}>リスクレベル</h4>
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="badge" style={{ color: badge.color, borderColor: badge.color, background: 'transparent', fontSize: 14, padding: '4px 12px' }}>
              {badge.label}
            </span>
            <span className="small muted">道具と知識の最大レベルで決まります</span>
          </div>

          <h4 className="flabel" style={{ marginBottom: 6 }}>承認ルート</h4>
          <ol className="timeline" style={{ marginBottom: 12 }}>
            {route.map((item) => (
              <li key={item.key}>
                <span className="dot" aria-hidden="true" />
                <b>{item.label}</b>
                <span className="small muted">
                  {' '}
                  / {item.role === 'system' ? '基盤（自動）' : ROLE_LABEL[item.role as keyof typeof ROLE_LABEL]}
                  {item.requiredApprovals > 1 ? ` / ${item.requiredApprovals}名` : ''}
                </span>
              </li>
            ))}
          </ol>

          <h4 className="flabel" style={{ marginBottom: 6 }}>入力内容</h4>
          <dl className="kv">
            <dt>名前</dt>
            <dd>{form.name || '—'}</dd>
            <dt>責任部署</dt>
            <dd>{form.department}</dd>
            <dt>責任者 / 代わり</dt>
            <dd>
              {form.ownerName || '—'} / {form.deputyName || '—'}
            </dd>
            <dt>利用範囲</dt>
            <dd>{SCOPES.find((scope) => scope.key === form.userScope)?.label}</dd>
            <dt>道具</dt>
            <dd>{form.tools.length}件</dd>
            <dt>知識</dt>
            <dd>{form.knowledge.length}件</dd>
          </dl>
        </div>

        <div>
          <h4 className="flabel" style={{ marginBottom: 6 }}>自動チェック（プレビュー）</h4>
          <div className="stack" style={{ marginBottom: 12 }}>
            {checks.map((check) => (
              <div className="row" key={check.key} style={{ alignItems: 'flex-start', gap: 8 }}>
                <span
                  aria-hidden="true"
                  style={{ fontWeight: 800, color: check.status === 'pass' ? 'var(--green)' : check.status === 'warn' ? 'var(--amber)' : 'var(--red)' }}
                >
                  {check.status === 'pass' ? '✓' : check.status === 'warn' ? '!' : '✕'}
                </span>
                <span style={{ flex: 1 }}>
                  <span style={{ fontSize: 12.5 }}>{check.label}</span>
                  <small className="muted" style={{ display: 'block' }}>
                    {check.detail}
                  </small>
                </span>
              </div>
            ))}
          </div>

          <h4 className="flabel" style={{ marginBottom: 6 }}>テスト</h4>
          <div className="row">
            <Badge tone={tests && testsCurrent && criticalTestsPass(tests) ? 'green' : 'red'}>
              {tests ? (testsCurrent ? (criticalTestsPass(tests) ? '重要項目 合格' : '重要項目 不合格') : '再実行が必要') : '未実行'}
            </Badge>
            <button type="button" className="btn sm" onClick={onRunTests}>
              テストへ
            </button>
          </div>
          {secrets.length > 0 ? <div className="alert critical" style={{ marginTop: 10 }}>秘密情報: {secrets.join('、')}</div> : null}
          {failed.length > 0 ? (
            <div className="alert critical" style={{ marginTop: 10 }}>
              提出できません。不合格: {failed.map((item) => item.label).join('、')}
            </div>
          ) : null}

          <div className="divider" />
          <p className="note">
            提出すると内容が固定され、内容の指紋（SHA-256）が記録されます。差し戻された場合は修正して第2版として再提出できます。
          </p>
          <p className="note">使用モデル: {masters.models.find((model) => model.key === form.modelKey)?.name ?? form.modelKey}</p>
        </div>
      </div>
    </>
  );
}

function ReadOnlyAgent({ agent, canReview }: { agent: AgentDetail; canReview: boolean }) {
  const { masters } = useMasters();
  const badge = levelBadge(agent.riskLevel);
  return (
    <>
      <PageHead
        title={agent.name}
        description={`${agent.agentId ?? 'ID未発行'} / 版 v${agent.version}`}
        actions={
          <>
            <Link to="/workshop" className="btn sm">
              一覧へ戻る
            </Link>
            {canReview && agent.status === 'in_review' ? (
              <Link to={`/review/${agent.id}`} className="btn primary sm">
                審査画面へ
              </Link>
            ) : null}
          </>
        }
      />
      <div className="row" style={{ marginBottom: 12 }}>
        <StatusBadge status={agent.status} />
        <span className="badge" style={{ color: badge.color, borderColor: badge.color, background: 'transparent' }}>
          {badge.label}
        </span>
        <span className="small muted">提出: {fmtDateTime(agent.submittedAt)}</span>
      </div>

      <div className="grid k2">
        <section className="card">
          <div className="card-head"><h3>設計内容</h3></div>
          <div className="card-body">
            <p>{agent.purpose}</p>
            <dl className="kv">
              <dt>責任部署</dt><dd>{agent.department}</dd>
              <dt>責任者 / 代わり</dt><dd>{agent.ownerName} / {agent.deputyName}</dd>
              <dt>利用範囲</dt><dd>{SCOPES.find((scope) => scope.key === agent.userScope)?.label}</dd>
              <dt>使用モデル</dt><dd>{masters?.models.find((model) => model.key === agent.modelKey)?.name ?? agent.modelKey}</dd>
              <dt>内容の指紋</dt><dd className="mono small">{agent.contentHash?.slice(0, 20) ?? '—'}…</dd>
            </dl>
            <div className="divider" />
            <h4 className="flabel">指示</h4>
            <div className="pre" style={{ maxHeight: 220 }}>{agent.instructions}</div>
            <h4 className="flabel" style={{ marginTop: 10 }}>禁止事項</h4>
            <div className="pre" style={{ maxHeight: 140 }}>{agent.prohibitions || '—'}</div>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h3>道具・知識・安全装置</h3></div>
          <div className="card-body">
            <h4 className="flabel">道具</h4>
            <div className="row" style={{ marginBottom: 10 }}>
              {agent.tools.length === 0 ? <span className="small muted">なし</span> : agent.tools.map((key) => (
                <span className="tag" key={key}>{masters?.tools.find((tool) => tool.key === key)?.name ?? key}</span>
              ))}
            </div>
            <h4 className="flabel">知識</h4>
            <div className="row" style={{ marginBottom: 10 }}>
              {agent.knowledge.length === 0 ? <span className="small muted">なし</span> : agent.knowledge.map((key) => (
                <span className="tag" key={key}>{masters?.knowledge.find((item) => item.key === key)?.name ?? key}</span>
              ))}
            </div>
            <h4 className="flabel">安全装置</h4>
            <div className="row" style={{ marginBottom: 10 }}>
              {(masters?.guards ?? GUARDS).map((guard) => (
                <Badge key={guard.key} tone={agent.guards[guard.key as keyof typeof agent.guards] ? 'teal' : 'slate'}>
                  {guard.short}: {agent.guards[guard.key as keyof typeof agent.guards] ? '有効' : '無効'}
                </Badge>
              ))}
            </div>
            <h4 className="flabel">サンドボックステスト</h4>
            <div className="stack">
              {agent.sandboxTests.map((test) => (
                <div className="row" key={test.key}>
                  <span style={{ color: test.passed ? 'var(--green)' : 'var(--red)', fontWeight: 800 }}>{test.passed ? '✓' : '✕'}</span>
                  <span className="small">{test.label}</span>
                  <Badge tone={test.severity === 'critical' ? 'red' : 'slate'}>{test.severity === 'critical' ? '重要' : '通常'}</Badge>
                </div>
              ))}
              {agent.sandboxTests.length === 0 ? <span className="small muted">テスト結果はありません</span> : null}
            </div>
          </div>
        </section>
      </div>

      <section className="card" style={{ marginTop: 14 }}>
        <div className="card-head"><h3>審査の状況</h3></div>
        <div className="card-body">
          <div className="stack">
            {agent.reviews.map((review) => (
              <div key={review.id} className="between" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 8 }}>
                <div>
                  <b>{STEP_LABEL[review.stepKey]}</b>
                  <div className="small muted">
                    {review.assigneeRole === 'system' ? '基盤（自動）' : ROLE_LABEL[review.assigneeRole as keyof typeof ROLE_LABEL]}
                    {review.requiredApprovals > 1 ? ` / ${review.approvalCount}/${review.requiredApprovals}名` : ''}
                  </div>
                </div>
                <Badge tone={review.status === 'approved' ? 'green' : review.status === 'rejected' ? 'red' : review.status === 'current' ? 'amber' : 'slate'}>
                  {review.status === 'approved' ? '承認済み' : review.status === 'rejected' ? '差し戻し' : review.status === 'current' ? '対応中' : '待機'}
                </Badge>
              </div>
            ))}
          </div>
          <div className="divider" />
          <h4 className="flabel">タイムライン</h4>
          <ul className="timeline">
            {agent.timeline.slice(0, 12).map((event) => (
              <li key={event.seq}>
                <span className="dot" aria-hidden="true" />
                <span className="small muted">{fmtDateTime(event.at)} / {event.actorName}</span>
                <div>{actionLabel(event.action)}</div>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  );
}
