import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  GUARDS,
  ROLE_LABEL,
  SCOPES,
  STEP_LABEL,
  type ReviewStep,
  type Role,
} from '@agenthub/shared';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { useMasters } from '../masters';
import { useFetch } from '../hooks';
import { actionLabel, fmtDateTime } from '../format';
import {
  Badge,
  ErrorState,
  Field,
  LevelBadge,
  LoadingBlock,
  PageHead,
  StatusBadge,
} from '../components/ui';
import { Icon } from '../components/Icon';
import { useToast } from '../toast';

const CHECKLIST = [
  '権限は最小限で、依頼者の権限を超えていない',
  '個人情報・機密の扱いと外部送信先を確認した',
  'テスト結果・自動チェック・承認ルートの証跡が揃っている',
];

function stepBadge(step: ReviewStep) {
  const map: Record<string, { tone: string; label: string }> = {
    approved: { tone: 'green', label: '承認済み' },
    rejected: { tone: 'red', label: '差し戻し' },
    current: { tone: 'amber', label: '対応中' },
    waiting: { tone: 'slate', label: '待機' },
    skipped: { tone: 'slate', label: '対象外' },
  };
  const item = map[step.status] ?? map.waiting;
  return <Badge tone={item.tone}>{item.label}</Badge>;
}

export function ReviewDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { masters } = useMasters();
  const { push } = useToast();
  const { data, error, loading, reload } = useFetch(() => (id ? api.agent(id) : Promise.resolve(null)), [id]);
  const [checks, setChecks] = useState<boolean[]>([false, false, false]);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const agent = data?.agent ?? null;
  const currentStep = useMemo(() => agent?.reviews.find((review) => review.status === 'current') ?? null, [agent]);
  const allowedRoles = currentStep
    ? currentStep.stepKey === 'final' && currentStep.requiredApprovals > 1
      ? (['admin', 'security'] as Role[])
      : [currentStep.assigneeRole as Role]
    : [];
  const alreadyApprovedRole = currentStep
    ? currentStep.decisions.some((decision) => decision.decision === 'approved' && decision.actorRole === user?.role)
    : false;
  const isCreator = !!agent && !!user && agent.createdBy === user.id;
  const canAct =
    !!agent &&
    agent.status === 'in_review' &&
    !!currentStep &&
    !!user &&
    allowedRoles.includes(user.role) &&
    !isCreator &&
    !(currentStep.requiredApprovals > 1 && alreadyApprovedRole);

  const decide = async (decision: 'approved' | 'rejected') => {
    if (!agent || !currentStep) return;
    setActionError(null);
    if (decision === 'rejected' && comment.trim().length < 3) {
      setActionError('差し戻しには理由（3文字以上）が必要です');
      return;
    }
    if (decision === 'approved' && !checks.every(Boolean)) {
      setActionError('承認前にチェックリストをすべて確認してください');
      return;
    }
    setBusy(true);
    try {
      const result = await api.decide(agent.id, currentStep.stepKey, decision, comment.trim());
      if (result.result.published) {
        push('ok', `公開しました（${result.result.agentCode}）`);
      } else if (decision === 'rejected') {
        // 差し戻した瞬間に審査担当者は詳細を参照できなくなる。
        push('ok', '差し戻しました。開発者は工房で理由を確認できます');
        navigate('/review', { replace: true });
        return;
      } else {
        push('ok', '承認しました。次の段階へ進みます');
      }
      setComment('');
      setChecks([false, false, false]);
      reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : '通信に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !agent) return <LoadingBlock lines={5} label="審査対象を読み込み中..." />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!agent) return null;

  return (
    <>
      <PageHead
        title={agent.name}
        description={`${agent.agentId ?? 'ID未発行'} / 版 v${agent.version} / 提出 ${fmtDateTime(agent.submittedAt)}`}
        actions={
          <Link to="/review" className="btn sm">
            審査一覧へ
          </Link>
        }
      />

      <div className="row" style={{ marginBottom: 12 }}>
        <StatusBadge status={agent.status} />
        <LevelBadge level={agent.riskLevel} />
        <span className="small muted">{agent.department} / 責任者 {agent.ownerName}</span>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <h3>承認ルート</h3>
          <div className="sp" />
          <span className="small muted">現在: {currentStep ? STEP_LABEL[currentStep.stepKey] : '完了'}</span>
        </div>
        <div className="card-body">
          <div className="row">
            {agent.reviews.map((review, index) => (
              <div key={review.id} className="row" style={{ gap: 6 }}>
                <span className={`step-pill ${review.status === 'current' ? 'on' : review.status === 'approved' ? 'done' : ''}`}>
                  <span className="n">{index + 1}</span>
                  {STEP_LABEL[review.stepKey]}
                  {review.requiredApprovals > 1 ? ` ${review.approvalCount}/${review.requiredApprovals}` : ''}
                </span>
                {index < agent.reviews.length - 1 ? <span className="muted" aria-hidden="true">›</span> : null}
              </div>
            ))}
          </div>
          <div className="divider" />
          <div className="stack">
            {agent.reviews.map((review) => (
              <div key={`${review.id}-detail`} className="between" style={{ alignItems: 'flex-start' }}>
                <div>
                  <b>{STEP_LABEL[review.stepKey]}</b>
                  <div className="small muted">
                    {review.assigneeRole === 'system' ? '基盤（自動）' : ROLE_LABEL[review.assigneeRole as keyof typeof ROLE_LABEL]}
                    {review.requiredApprovals > 1 ? ` / ${review.approvalCount}/${review.requiredApprovals}名` : ''}
                    {review.dueAt ? ` / 期限 ${fmtDateTime(review.dueAt)}` : ''}
                  </div>
                  {review.decisions.map((decision) => (
                    <div className="small" key={decision.id} style={{ marginTop: 3 }}>
                      {decision.actorName}（{ROLE_LABEL[decision.actorRole]}）: {decision.decision === 'approved' ? '承認' : '差し戻し'}
                      {decision.comment ? ` — ${decision.comment}` : ''}
                    </div>
                  ))}
                </div>
                {stepBadge(review)}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid k2" style={{ marginBottom: 14 }}>
        <section className="card">
          <div className="card-head"><h3>設計内容</h3></div>
          <div className="card-body">
            <p>{agent.purpose}</p>
            <dl className="kv" style={{ marginBottom: 10 }}>
              <dt>責任部署</dt><dd>{agent.department}</dd>
              <dt>責任者 / 代わり</dt><dd>{agent.ownerName} / {agent.deputyName}</dd>
              <dt>利用範囲</dt><dd>{SCOPES.find((scope) => scope.key === agent.userScope)?.label}</dd>
              <dt>使用モデル</dt><dd>{masters?.models.find((model) => model.key === agent.modelKey)?.name ?? agent.modelKey}</dd>
            </dl>
            <h4 className="flabel">指示</h4>
            <div className="pre">{agent.instructions}</div>
            <h4 className="flabel" style={{ marginTop: 10 }}>禁止事項</h4>
            <div className="pre" style={{ maxHeight: 120 }}>{agent.prohibitions || '—'}</div>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h3>道具・知識・安全装置</h3></div>
          <div className="card-body">
            <h4 className="flabel">道具</h4>
            <div className="row" style={{ marginBottom: 10 }}>
              {agent.tools.length === 0 ? <span className="small muted">なし</span> : agent.tools.map((key) => {
                const tool = masters?.tools.find((item) => item.key === key);
                return <span className="tag" key={key}>{tool?.name ?? key}（L{tool?.level ?? '-'}）</span>;
              })}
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
            <h4 className="flabel">サンドボックステスト（ルール判定）</h4>
            <div className="stack">
              {agent.sandboxTests.map((test) => (
                <div className="row" key={test.key}>
                  <span style={{ color: test.passed ? 'var(--green)' : 'var(--red)', fontWeight: 800 }}>{test.passed ? '✓' : '✕'}</span>
                  <span className="small">{test.label}</span>
                  <Badge tone={test.severity === 'critical' ? 'red' : 'slate'}>{test.severity === 'critical' ? '重要' : '通常'}</Badge>
                  <span className="small muted">{test.detail}</span>
                </div>
              ))}
            </div>
            <h4 className="flabel" style={{ marginTop: 10 }}>自動チェック</h4>
            <div className="stack">
              {agent.autoChecks.map((check) => (
                <div className="row" key={check.key}>
                  <span style={{ color: check.status === 'pass' ? 'var(--green)' : check.status === 'warn' ? 'var(--amber)' : 'var(--red)', fontWeight: 800 }}>
                    {check.status === 'pass' ? '✓' : check.status === 'warn' ? '!' : '✕'}
                  </span>
                  <span className="small">{check.label}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      <div className="grid k2">
        <section className="card">
          <div className="card-head"><h3>判断</h3></div>
          <div className="card-body">
            {canAct && currentStep ? (
              <>
                {currentStep.stepKey === 'final' && currentStep.requiredApprovals > 1 ? (
                  <div className="alert info">
                    <Icon name="info" size={15} />
                    <span>L4の最終承認は2名必要です（現在 {currentStep.approvalCount}/{currentStep.requiredApprovals}名）。同一ロールで2回承認することはできません。</span>
                  </div>
                ) : null}
                <h4 className="flabel" style={{ marginBottom: 6 }}>チェックリスト</h4>
                <div className="stack" style={{ marginBottom: 12 }}>
                  {CHECKLIST.map((label, index) => (
                    <label key={label} className={`check ${checks[index] ? 'on' : ''}`}>
                      <input
                        type="checkbox"
                        checked={checks[index]}
                        onChange={(event) => {
                          setChecks((prev) => prev.map((value, i) => (i === index ? event.target.checked : value)));
                          setActionError(null);
                        }}
                      />
                      <span><b>{label}</b></span>
                    </label>
                  ))}
                </div>
                <Field label="コメント" htmlFor="review-comment" hint="承認時は任意、差し戻し時は理由（3文字以上）が必須です。">
                  <textarea id="review-comment" className="textarea" style={{ minHeight: 74 }} value={comment} onChange={(event) => setComment(event.target.value)} maxLength={1000} />
                </Field>
                {actionError ? <div className="alert critical" role="alert">{actionError}</div> : null}
                <div className="row">
                  <button type="button" className="btn danger" disabled={busy} onClick={() => decide('rejected')}>
                    差し戻す
                  </button>
                  <button type="button" className="btn primary" disabled={busy || !checks.every(Boolean)} onClick={() => decide('approved')}>
                    <Icon name="check" size={14} /> {busy ? '処理中...' : '承認する'}
                  </button>
                </div>
              </>
            ) : (
              <div className="alert info">
                <Icon name="lock" size={15} />
                <span>
                  {agent.status !== 'in_review'
                    ? `このエージェントは現在「${agent.status === 'published' ? '公開中' : agent.status === 'rejected' ? '差し戻し' : agent.status}」のため、判断できません。`
                    : isCreator
                      ? '自分が提出した申請は審査できません（職務分離）。'
                      : currentStep && currentStep.requiredApprovals > 1 && alreadyApprovedRole
                        ? '同じロールで2回目の承認はできません。もう一方の担当ロールが承認してください。'
                        : `現在の段階（${currentStep ? STEP_LABEL[currentStep.stepKey] : '—'}）は ${allowedRoles.map((role) => ROLE_LABEL[role]).join('・')} が担当です。`}
                </span>
              </div>
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-head"><h3>タイムライン</h3></div>
          <div className="card-body">
            <ul className="timeline">
              {agent.timeline.map((event) => (
                <li key={event.seq}>
                  <span className="dot" aria-hidden="true" />
                  <span className="small muted">{fmtDateTime(event.at)} / {event.actorName}</span>
                  <div>{actionLabel(event.action)}</div>
                  {event.detail && Object.keys(event.detail).length > 0 ? (
                    <div className="small muted">
                      {typeof event.detail.step === 'string' ? `段階: ${STEP_LABEL[event.detail.step as keyof typeof STEP_LABEL] ?? event.detail.step} ` : ''}
                      {typeof event.detail.reason === 'string' ? `理由: ${event.detail.reason}` : ''}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </>
  );
}
