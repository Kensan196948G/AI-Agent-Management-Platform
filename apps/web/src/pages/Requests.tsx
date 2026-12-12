import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ROLE_LABEL, USAGE_STATUS_LABEL, type LeaseStatus, type LeaseView, type UsageRequestView } from '@agenthub/shared';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { useFetch } from '../hooks';
import { fmtDate, fmtDateTime } from '../format';
import { Badge, EmptyState, ErrorState, Field, LevelBadge, LoadingBlock, Modal, PageHead } from '../components/ui';
import { Icon } from '../components/Icon';
import { useToast } from '../toast';

type Tab = 'pending' | 'active' | 'closed';

const LEASE_LABEL: Record<LeaseStatus, string> = {
  active: '有効',
  revoked: '失効',
  expired: '期限切れ',
  returned: '返却済み',
};

// 承認は申請の履歴。貸出中かどうかは、その申請で発行した鍵の状態で決まる。
function requestTab(request: UsageRequestView): Tab {
  if (request.status === 'pending') return 'pending';
  if (request.status === 'approved' && request.lease?.status === 'active') return 'active';
  return 'closed';
}

function RequestBadge({ request }: { request: UsageRequestView }) {
  const { status, lease } = request;
  if (status === 'approved' && lease?.status !== 'active') {
    return <Badge tone={lease?.status === 'revoked' ? 'red' : 'slate'}>{lease ? LEASE_LABEL[lease.status] : '承認済み（貸出なし）'}</Badge>;
  }
  const tone = { pending: 'amber', approved: 'green', rejected: 'red', returned: 'slate', cancelled: 'slate' };
  return <Badge tone={tone[status]}>{USAGE_STATUS_LABEL[status]}</Badge>;
}

export function RequestsPage() {
  const { user } = useAuth();
  const { push } = useToast();
  const [tab, setTab] = useState<Tab>('pending');
  const { data, error, loading, reload } = useFetch(
    () => Promise.all([api.usageRequests(), api.leases()]).then(([requests, leases]) => ({ requests: requests.requests, leases: leases.leases })),
    [],
  );
  const [decisionTarget, setDecisionTarget] = useState<{ request: UsageRequestView; decision: 'approved' | 'rejected' } | null>(null);
  const [keyInfo, setKeyInfo] = useState<{ plainKey: string; lease: LeaseView } | null>(null);
  const [leaseTarget, setLeaseTarget] = useState<{ lease: LeaseView; action: 'return' | 'revoke' } | null>(null);

  const leases = data?.leases ?? [];
  const grouped: Record<Tab, UsageRequestView[]> = { pending: [], active: [], closed: [] };
  for (const request of data?.requests ?? []) grouped[requestTab(request)].push(request);
  const tabs: Array<{ key: Tab; label: string; count: number }> = [
    { key: 'pending', label: '承認待ち', count: grouped.pending.length },
    { key: 'active', label: '貸出中', count: grouped.active.length },
    { key: 'closed', label: '終了・却下', count: grouped.closed.length },
  ];
  const visible = grouped[tab];

  const canDecide = (request: UsageRequestView): { allowed: boolean; reason?: string } => {
    if (!user) return { allowed: false };
    if (request.riskLevel >= 2 && user.role !== 'admin') {
      return { allowed: false, reason: 'L2以上の申請は基盤管理者のみ承認できます' };
    }
    if (user.role !== 'admin' && user.role !== 'approver') {
      return { allowed: false, reason: `承認は承認者または基盤管理者が行います（現在: ${ROLE_LABEL[user.role]}）` };
    }
    return { allowed: true };
  };

  if (loading && !data) return <LoadingBlock lines={4} label="受払の情報を読み込み中..." />;
  if (error) return <ErrorState error={error} onRetry={reload} />;

  return (
    <>
      <PageHead
        title="受払・承認"
        description="利用申請の承認、短期鍵の発行、返却・失効を管理します。鍵の平文は発行時に一度だけ表示されます。"
        actions={
          <button type="button" className="btn sm" onClick={reload}>
            <Icon name="refresh" size={14} /> 更新
          </button>
        }
      />

      <div className="tabs" role="tablist" aria-label="申請の状態">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`tab ${tab === item.key ? 'on' : ''}`}
            onClick={() => setTab(item.key)}
          >
            {item.label}
            <span className="count">{item.count}</span>
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <EmptyState
          icon="requests"
          title={tab === 'pending' ? '承認待ちの申請はありません' : tab === 'active' ? '貸出中の申請はありません' : '終了・却下された申請はありません'}
          description="カタログから利用申請すると、ここに表示されます。"
          action={<Link to="/catalog" className="btn sm">カタログへ</Link>}
        />
      ) : null}

      <div className="grid k2">
        {visible.map((request) => {
          const permission = canDecide(request);
          const lease = request.lease;
          return (
            <article key={request.id} className="card">
              <div className="card-head">
                <span className="mono">{request.requestNo}</span>
                <RequestBadge request={request} />
                <div className="sp" />
                <LevelBadge level={request.riskLevel} />
              </div>
              <div className="card-body">
                <h3 style={{ fontSize: 14 }}>{request.agentName}</h3>
                <div className="small muted" style={{ marginBottom: 8 }}>
                  {request.department} / 申請者 {request.requesterName} / {fmtDateTime(request.createdAt)}
                </div>
                <p className="small">{request.purpose}</p>
                <div className="small muted">
                  期間: {fmtDate(request.periodStart)} 〜 {fmtDate(request.periodEnd)}
                </div>

                {lease ? (
                  <div className="alert info" style={{ marginTop: 10 }}>
                    <Icon name="key" size={15} />
                    <span>
                      {lease.leaseNo} / 鍵 {lease.keyPrefix}… / {LEASE_LABEL[lease.status]}
                      <br />
                      期限: {fmtDateTime(lease.expiresAt)}
                    </span>
                  </div>
                ) : null}

                {request.comment ? <div className="small muted" style={{ marginTop: 6 }}>コメント: {request.comment}</div> : null}

                {request.status === 'pending' ? (
                  <div className="row" style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn primary sm"
                      disabled={!permission.allowed}
                      title={permission.reason}
                      onClick={() => setDecisionTarget({ request, decision: 'approved' })}
                    >
                      承認する
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={!permission.allowed}
                      title={permission.reason}
                      onClick={() => setDecisionTarget({ request, decision: 'rejected' })}
                    >
                      却下する
                    </button>
                    {!permission.allowed ? <span className="small muted">{permission.reason}</span> : null}
                  </div>
                ) : null}

                {request.status === 'approved' && lease ? (
                  <div className="row" style={{ marginTop: 10 }}>
                    {lease.status === 'active' ? (
                      <>
                        {request.isRequester || user?.role === 'admin' ? (
                          <button type="button" className="btn sm" onClick={() => setLeaseTarget({ lease, action: 'return' })}>
                            返却する
                          </button>
                        ) : null}
                        {user?.role === 'admin' || user?.role === 'security' ? (
                          <button type="button" className="btn sm danger" onClick={() => setLeaseTarget({ lease, action: 'revoke' })}>
                            鍵を失効
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <span className="small muted">この貸出は終了しています</span>
                    )}
                  </div>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>

      {decisionTarget ? (
        <DecisionModal
          target={decisionTarget}
          onClose={() => setDecisionTarget(null)}
          onDone={(result) => {
            setDecisionTarget(null);
            if (result.plainKey && result.lease) {
              setKeyInfo({ plainKey: result.plainKey, lease: result.lease });
            } else {
              push('ok', '申請を却下しました');
            }
            reload();
          }}
        />
      ) : null}

      {keyInfo ? (
        <Modal
          title="貸出鍵を発行しました"
          onClose={() => setKeyInfo(null)}
          footer={
            <button type="button" className="btn primary" onClick={() => setKeyInfo(null)}>
              閉じる
            </button>
          }
        >
          <div className="alert warn">
            <Icon name="alert" size={15} />
            <span>この鍵は<strong>いま一度だけ</strong>表示されます。閉じると再表示できません。</span>
          </div>
          <dl className="kv" style={{ marginBottom: 10 }}>
            <dt>貸出番号</dt><dd className="mono">{keyInfo.lease.leaseNo}</dd>
            <dt>エージェント</dt><dd>{keyInfo.lease.agentName}</dd>
            <dt>有効期限</dt><dd>{fmtDateTime(keyInfo.lease.expiresAt)}</dd>
          </dl>
          <div className="pre" style={{ fontSize: 12, wordBreak: 'break-all' }}>{keyInfo.plainKey}</div>
          <div className="row" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                navigator.clipboard?.writeText(keyInfo.plainKey).then(
                  () => push('ok', '鍵をコピーしました'),
                  () => push('err', 'コピーできませんでした。手動で控えてください'),
                );
              }}
            >
              コピー
            </button>
          </div>
        </Modal>
      ) : null}

      {leaseTarget ? (
        <LeaseActionModal
          target={leaseTarget}
          onClose={() => setLeaseTarget(null)}
          onDone={() => {
            setLeaseTarget(null);
            reload();
          }}
        />
      ) : null}

      {leases.length > 0 && user?.role !== 'user' ? (
        <section className="card" style={{ marginTop: 16 }}>
          <div className="card-head">
            <h3>貸出台帳</h3>
            <div className="sp" />
            <span className="small muted">{leases.length}件</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>貸出番号</th>
                  <th>エージェント</th>
                  <th>部署</th>
                  <th>鍵（先頭）</th>
                  <th>期限</th>
                  <th>状態</th>
                </tr>
              </thead>
              <tbody>
                {leases.map((lease) => (
                  <tr key={lease.id}>
                    <td className="mono small">{lease.leaseNo}</td>
                    <td>{lease.agentName}</td>
                    <td>{lease.department}</td>
                    <td className="mono small">{lease.keyPrefix}…</td>
                    <td className="small">{fmtDateTime(lease.expiresAt)}</td>
                    <td>
                      <Badge tone={lease.status === 'active' ? 'green' : lease.status === 'revoked' ? 'red' : 'slate'}>
                        {LEASE_LABEL[lease.status]}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

    </>
  );
}

function DecisionModal({
  target,
  onClose,
  onDone,
}: {
  target: { request: UsageRequestView; decision: 'approved' | 'rejected' };
  onClose: () => void;
  onDone: (result: { plainKey: string | null; lease: LeaseView | null }) => void;
}) {
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (target.decision === 'rejected' && comment.trim().length < 3) {
      setError('却下には理由（3文字以上）が必要です');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.decideUsage(target.request.id, target.decision, comment.trim());
      onDone({ plainKey: result.plainKey, lease: result.lease });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '通信に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={target.decision === 'approved' ? '利用申請を承認' : '利用申請を却下'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            キャンセル
          </button>
          <button type="button" className={`btn ${target.decision === 'approved' ? 'primary' : 'danger'}`} onClick={submit} disabled={busy}>
            {busy ? '処理中...' : target.decision === 'approved' ? '承認して鍵を発行' : '却下する'}
          </button>
        </>
      }
    >
      <dl className="kv" style={{ marginBottom: 10 }}>
        <dt>申請番号</dt><dd className="mono">{target.request.requestNo}</dd>
        <dt>エージェント</dt><dd>{target.request.agentName}</dd>
        <dt>申請者</dt><dd>{target.request.requesterName}（{target.request.department}）</dd>
        <dt>期間</dt><dd>{fmtDate(target.request.periodStart)} 〜 {fmtDate(target.request.periodEnd)}</dd>
        <dt>目的</dt><dd>{target.request.purpose}</dd>
      </dl>
      <Field
        label={target.decision === 'approved' ? 'コメント（任意）' : '却下理由（必須）'}
        htmlFor="decision-comment"
        error={target.decision === 'rejected' && error ? error : null}
      >
        <textarea id="decision-comment" className="textarea" value={comment} onChange={(event) => setComment(event.target.value)} maxLength={1000} />
      </Field>
      {target.decision === 'approved' ? (
        <p className="note">承認すると、申込期間の終了日まで有効な短期鍵を発行します。鍵はこの直後に一度だけ表示されます。</p>
      ) : null}
      {error && !(target.decision === 'rejected') ? <div className="alert critical">{error}</div> : null}
    </Modal>
  );
}

function LeaseActionModal({
  target,
  onClose,
  onDone,
}: {
  target: { lease: LeaseView; action: 'return' | 'revoke' };
  onClose: () => void;
  onDone: () => void;
}) {
  const { push } = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (reason.trim().length < 3) {
      setError('理由（3文字以上）を入力してください');
      return;
    }
    setBusy(true);
    try {
      if (target.action === 'return') await api.returnLease(target.lease.id, reason.trim());
      else await api.revokeLease(target.lease.id, reason.trim());
      push('ok', target.action === 'return' ? '返却しました' : '鍵を失効しました');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '通信に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={target.action === 'return' ? '貸出を返却' : '鍵を失効'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>キャンセル</button>
          <button type="button" className={`btn ${target.action === 'revoke' ? 'danger' : 'primary'}`} onClick={submit} disabled={busy}>
            {busy ? '処理中...' : target.action === 'return' ? '返却する' : '失効する'}
          </button>
        </>
      }
    >
      <dl className="kv" style={{ marginBottom: 10 }}>
        <dt>貸出番号</dt><dd className="mono">{target.lease.leaseNo}</dd>
        <dt>エージェント</dt><dd>{target.lease.agentName}</dd>
        <dt>鍵（先頭）</dt><dd className="mono">{target.lease.keyPrefix}…</dd>
      </dl>
      <Field label="理由" htmlFor="lease-reason" error={error}>
        <textarea id="lease-reason" className="textarea" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
      </Field>
      {target.action === 'revoke' ? (
        <p className="note">失効すると、この鍵は即時に使えなくなります（関所で遮断）。</p>
      ) : null}
    </Modal>
  );
}
