import { useMemo, useState } from 'react';
import { ROLE_LABEL, type AgentSummary } from '@agenthub/shared';
import { api, ApiError, type SuspendResponse } from '../api';
import { useAuth } from '../auth';
import { useFetch } from '../hooks';
import { fmtDateTime } from '../format';
import { Badge, EmptyState, ErrorState, Field, LevelBadge, LoadingBlock, Modal, PageHead, StatusBadge } from '../components/ui';
import { Icon } from '../components/Icon';
import { ResumeRequests, useResumeRequests } from '../components/ResumeRequests';
import { useToast } from '../toast';

export function KillSwitchPage() {
  const { user } = useAuth();
  const { push } = useToast();
  const { data, error, loading, reload } = useFetch(
    () => Promise.all([api.agents({ view: 'operations' }), api.leases()]).then(([agents, leases]) => ({ agents: agents.agents, leases: leases.leases })),
    [],
  );
  const [suspendTarget, setSuspendTarget] = useState<AgentSummary | null>(null);
  const [resumeTarget, setResumeTarget] = useState<AgentSummary | null>(null);
  const [result, setResult] = useState<SuspendResponse['result'] | null>(null);
  // 再開申請の一覧が取得できなくても緊急停止は利用できるよう、読み込みを分ける。
  const resumes = useResumeRequests();
  const refresh = () => {
    reload();
    resumes.reload();
  };

  const activeCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const lease of data?.leases ?? []) {
      if (lease.status !== 'active') continue;
      map.set(lease.agentId, (map.get(lease.agentId) ?? 0) + 1);
    }
    return map;
  }, [data]);

  if (!user) return null;
  if (user.role !== 'admin' && user.role !== 'security') {
    return <EmptyState icon="lock" title="権限がありません" description="緊急停止は基盤管理者またはセキュリティ担当のみ操作できます。" />;
  }
  if (loading && !data) return <LoadingBlock lines={4} label="運用対象を読み込み中..." />;
  if (error) return <ErrorState error={error} onRetry={reload} />;

  const agents = data?.agents ?? [];

  return (
    <>
      <PageHead
        title="緊急停止"
        description="異常を検知したとき、1体・同一版・全体の3段階で停止できます。停止すると有効な鍵は即時に失効します。"
        actions={
          <button type="button" className="btn sm" onClick={refresh}>
            <Icon name="refresh" size={14} /> 更新
          </button>
        }
      />

      <div className="alert info">
        <Icon name="info" size={15} />
        <span>
          MVPには実行基盤がないため、「実行中ジョブの中断」は実測0件として記録します。鍵の失効・関所での遮断・監査ログの保全は実際に動作します。
        </span>
      </div>

      <ResumeRequests state={resumes} onDecision={reload} />

      {agents.length === 0 ? (
        <EmptyState icon="stop" title="公開中・停止中のエージェントがありません" description="公開されたエージェントがここに表示されます。" />
      ) : (
        <div className="card">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>エージェント</th>
                  <th>状態</th>
                  <th>レベル</th>
                  <th>有効な鍵</th>
                  <th>停止日時</th>
                  <th aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {agents.map((agent) => {
                  const count = activeCount.get(agent.id) ?? 0;
                  return (
                    <tr key={agent.id}>
                      <td>
                        <div style={{ fontWeight: 700 }}>{agent.name}</div>
                        <div className="small muted">{agent.agentId ?? 'ID未発行'} / {agent.department}</div>
                      </td>
                      <td>
                        <StatusBadge status={agent.status} />
                      </td>
                      <td>
                        <LevelBadge level={agent.riskLevel} />
                      </td>
                      <td>
                        <Badge tone={count > 0 ? 'amber' : 'slate'}>{count}件</Badge>
                      </td>
                      <td className="small muted">{agent.suspendedAt ? fmtDateTime(agent.suspendedAt) : '—'}</td>
                      <td>
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          {agent.status === 'published' ? (
                            <button type="button" className="btn danger sm" onClick={() => setSuspendTarget(agent)}>
                              <Icon name="stop" size={13} /> 停止
                            </button>
                          ) : null}
                          {agent.status === 'suspended' ? (
                            resumes.data?.requests.some((request) => request.agentId === agent.id) ?
                              <Badge tone="amber">再開申請中</Badge> :
                              <button type="button" className="btn sm" disabled={!resumes.data || resumes.loading || loading}
                                onClick={() => setResumeTarget(agent)}>再開を申請</button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {suspendTarget ? (
        <SuspendModal
          agent={suspendTarget}
          activeLeases={activeCount.get(suspendTarget.id) ?? 0}
          isAdmin={user.role === 'admin'}
          onClose={() => setSuspendTarget(null)}
          onDone={(outcome) => {
            setSuspendTarget(null);
            setResult(outcome);
            push('ok', '停止しました。有効な鍵を失効させました');
            refresh();
          }}
        />
      ) : null}

      {resumeTarget ? (
        <ResumeModal
          agent={resumeTarget}
          onClose={() => setResumeTarget(null)}
          onDone={() => {
            setResumeTarget(null);
            push('ok', '再開を申請しました。最終承認まで停止中です');
            resumes.reload();
          }}
        />
      ) : null}

      {result ? (
        <Modal
          title="停止処理が完了しました"
          onClose={() => setResult(null)}
          footer={
            <button type="button" className="btn primary" onClick={() => setResult(null)}>
              閉じる
            </button>
          }
        >
          <div className="stack">
            <div className="between">
              <span>停止したエージェント</span>
              <b>{result.suspended.length}件</b>
            </div>
            <div className="between">
              <span>失効した鍵</span>
              <b>{result.revokedLeases}件</b>
            </div>
            <div className="between">
              <span>関所での遮断</span>
              <b>{result.blockedAtGateway}件</b>
            </div>
            <div className="between">
              <span>実行中ジョブの中断</span>
              <b>{result.runningJobsCancelled}件（実測）</b>
            </div>
            <div className="between">
              <span>監査ログの保全</span>
              <Badge tone="green">記録済み</Badge>
            </div>
          </div>
          <div className="divider" />
          <p className="note">
            停止したエージェント: {result.suspended.map((item) => item.code ?? item.name).join('、') || '—'}
          </p>
        </Modal>
      ) : null}

      <div className="note" style={{ marginTop: 12 }}>
        {user ? `${ROLE_LABEL[user.role]}として操作中。` : ''}全体停止は基盤管理者のみ実行できます。
      </div>
    </>
  );
}

function SuspendModal({
  agent,
  activeLeases,
  isAdmin,
  onClose,
  onDone,
}: {
  agent: AgentSummary;
  activeLeases: number;
  isAdmin: boolean;
  onClose: () => void;
  onDone: (result: SuspendResponse['result']) => void;
}) {
  const [scope, setScope] = useState<'agent' | 'version' | 'all'>('agent');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (reason.trim().length < 5) {
      setError('停止理由は5文字以上で記入してください');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await api.suspend(agent.id, scope, reason.trim());
      onDone(response.result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '通信に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="緊急停止"
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            キャンセル
          </button>
          <button type="button" className="btn danger" onClick={submit} disabled={busy}>
            {busy ? '停止中...' : '停止する'}
          </button>
        </>
      }
    >
      <dl className="kv" style={{ marginBottom: 10 }}>
        <dt>エージェント</dt><dd>{agent.name}</dd>
        <dt>Agent ID</dt><dd className="mono">{agent.agentId ?? '—'}</dd>
        <dt>有効な鍵</dt><dd>{activeLeases}件（停止すると失効します）</dd>
      </dl>
      <Field label="停止範囲" htmlFor="suspend-scope" required>
        <select id="suspend-scope" className="select" value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
          <option value="agent">1体（このエージェント）</option>
          <option value="version">同一版（この版のすべて）</option>
          <option value="all" disabled={!isAdmin}>
            全体（公開中のすべて）{!isAdmin ? ' — 基盤管理者のみ' : ''}
          </option>
        </select>
      </Field>
      <Field label="停止理由" htmlFor="suspend-reason" required error={error} hint="5文字以上。監査ログに記録されます。">
        <textarea id="suspend-reason" className="textarea" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
      </Field>
      <div className="alert warn">
        <Icon name="alert" size={15} />
        <span>停止対象の鍵は失効し、承認済みで未受取の申請は取り消されます。停止中は新たな利用申請もできません。</span>
      </div>
    </Modal>
  );
}

function ResumeModal({ agent, onClose, onDone }: { agent: AgentSummary; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (reason.trim().length < 5) {
      setError('再開理由は5文字以上で記入してください');
      return;
    }
    setBusy(true);
    try {
      const result = await api.requestResume(agent.id, reason.trim());
      if (!result.id) {
        setError('申請結果を確認できません。閉じて一覧を更新してください。');
        return;
      }
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '通信に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="再開を申請"
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            キャンセル
          </button>
          <button type="button" className="btn primary" onClick={submit} disabled={busy}>
            {busy ? '処理中...' : '再開を申請'}
          </button>
        </>
      }
    >
      <p>
        <b>{agent.name}</b> の再開を申請します。原因確認と再発防止策を記入してください。
        {agent.riskLevel === 4 ? 'L4は承認者の一次承認と、別の担当者による基盤管理者の最終承認が必要です。'
          : '基盤管理者の最終承認後に公開を再開します。'}
      </p>
      <Field label="再開理由" htmlFor="resume-reason" required error={error} hint="5文字以上。監査ログに記録されます。">
        <textarea id="resume-reason" className="textarea" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
      </Field>
    </Modal>
  );
}
