import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ROLE_LABEL, USAGE_STATUS_LABEL, type LeaseStatus, type LeaseView, type UsageRequestView } from '@agenthub/shared';
import { api, ApiError, type UsageClaimResponse } from '../api';
import { useAuth } from '../auth';
import { useFetch } from '../hooks';
import { fmtDate, fmtDateTime } from '../format';
import { Badge, EmptyState, ErrorState, Field, LevelBadge, LoadingBlock, Modal, PageHead } from '../components/ui';
import { Icon } from '../components/Icon';
import { ResumeRequests, useResumeRequests } from '../components/ResumeRequests';
import { useToast } from '../toast';

type Tab = 'pending' | 'waiting' | 'active' | 'closed';
type RequesterAction = { request: UsageRequestView; action: 'withdraw' | 'claim' };

const expiryFormat = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'medium', hour12: false,
});

function expiryText(iso: string) {
  return expiryFormat.format(new Date(iso)) + '（日本時間）';
}

const LEASE_LABEL: Record<LeaseStatus, string> = {
  active: '有効',
  revoked: '失効',
  expired: '期限切れ',
  returned: '返却済み',
};

// 承認は申請の履歴。貸出中かどうかは、その申請で発行した鍵の状態で決まる。
function requestTab(request: UsageRequestView): Tab {
  if (request.status === 'pending') return 'pending';
  if (request.status === 'approved' && !request.lease && request.claimState !== 'expired') return 'waiting';
  if (request.status === 'approved' && request.lease?.status === 'active') return 'active';
  return 'closed';
}

function RequestBadge({ request }: { request: UsageRequestView }) {
  const { status, lease } = request;
  if (status === 'approved') {
    if (lease?.status === 'active') return <Badge tone="green">貸出中</Badge>;
    if (lease) return <Badge tone={lease.status === 'revoked' ? 'red' : 'slate'}>{LEASE_LABEL[lease.status]}</Badge>;
    if (request.claimState === 'scheduled') return <Badge tone="blue">利用開始前</Badge>;
    if (request.claimState === 'expired') return <Badge>受取期限切れ</Badge>;
    if (request.claimState === 'ready') return <Badge tone="teal">受取待ち</Badge>;
    return <Badge>受取不可</Badge>;
  }
  if (status === 'cancelled') return <Badge>{request.cancellationReason === 'stopped' ? '停止による取消' : '取り下げ済み'}</Badge>;
  const tone = { pending: 'amber', rejected: 'red', returned: 'slate' };
  return <Badge tone={tone[status]}>{USAGE_STATUS_LABEL[status]}</Badge>;
}

export function RequestsPage() {
  const { user } = useAuth();
  const { push } = useToast();
  const [tab, setTab] = useState<Tab>('pending');
  const resumes = useResumeRequests();
  const { data, error, loading, reload } = useFetch(
    () => Promise.all([api.usageRequests(), api.leases()]).then(([requests, leases]) => ({ requests: requests.requests, leases: leases.leases })),
    [],
  );
  const [decisionTarget, setDecisionTarget] = useState<{ request: UsageRequestView; decision: 'approved' | 'rejected' } | null>(null);
  const [requesterTarget, setRequesterTarget] = useState<RequesterAction | null>(null);
  const [leaseTarget, setLeaseTarget] = useState<{ lease: LeaseView; action: 'return' | 'revoke' } | null>(null);

  const leases = data?.leases ?? [];
  const grouped: Record<Tab, UsageRequestView[]> = { pending: [], waiting: [], active: [], closed: [] };
  for (const request of data?.requests ?? []) grouped[requestTab(request)].push(request);
  const tabs: Array<{ key: Tab; label: string; count: number }> = [
    { key: 'pending', label: '承認待ち', count: grouped.pending.length },
    { key: 'waiting', label: '受取待ち', count: grouped.waiting.length },
    { key: 'active', label: '貸出中', count: grouped.active.length },
    { key: 'closed', label: '終了・却下', count: grouped.closed.length },
  ];
  const visible = grouped[tab];
  const emptyTitle = {
    pending: '承認待ちの申請はありません', waiting: '受取待ちの申請はありません',
    active: '貸出中の申請はありません', closed: '終了・却下された申請はありません',
  };

  const canDecide = (request: UsageRequestView): { allowed: boolean; reason?: string } => {
    if (!user) return { allowed: false };
    if (request.isRequester || request.isSelfDecision) return { allowed: false, reason: '自分の申請は承認・却下できません' };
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
        description="承認後、申請者本人が「受取待ち」から鍵を受け取ります。鍵の表示は受取時の一度だけです。"
        actions={
          <button type="button" className="btn sm" onClick={() => { reload(); resumes.reload(); }}>
            <Icon name="refresh" size={14} /> 更新
          </button>
        }
      />

      <ResumeRequests state={resumes} />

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
          title={emptyTitle[tab]}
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
                  利用期間（日本時間） {fmtDate(request.periodStart)} 〜 {fmtDate(request.periodEnd)}
                </div>

                {lease ? (
                  <div className="alert info" style={{ marginTop: 10 }}>
                    <Icon name="key" size={15} />
                    <span>
                      {lease.leaseNo} / 鍵 {lease.keyPrefix}… / {LEASE_LABEL[lease.status]}
                      <br />
                      失効日時 {expiryText(lease.expiresAt)}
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
                    {request.isRequester ? (
                      <button type="button" className="btn sm" disabled={loading} onClick={() => setRequesterTarget({ request, action: 'withdraw' })}>
                        申請を取り下げる
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {request.status === 'approved' && !lease && request.claimState !== 'expired' ? (
                  <div className="row" style={{ marginTop: 10 }}>
                    {request.isRequester && request.canClaim && request.claimState === 'ready' ? (
                      <button type="button" className="btn primary sm" disabled={loading} onClick={() => setRequesterTarget({ request, action: 'claim' })}>
                        鍵を受け取る
                      </button>
                    ) : (
                      <span className="small muted">
                        {request.claimState === 'scheduled' ? '利用開始日から申請者本人が受け取れます。'
                          : !request.isRequester ? '受け取れるのは申請者本人だけです。' : '現在この鍵は受け取れません。'}
                      </span>
                    )}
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
          onDone={() => {
            push('ok', decisionTarget.decision === 'approved' ? '申請を承認しました' : '申請を却下しました');
            setDecisionTarget(null);
            reload();
          }}
        />
      ) : null}

      {requesterTarget && user ? (
        <RequesterModal
          key={user.id}
          target={requesterTarget}
          userId={user.id}
          onClose={(nextTab) => {
            setRequesterTarget(null);
            if (nextTab) setTab(nextTab);
            reload();
          }}
        />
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
                    <td className="small">{expiryText(lease.expiresAt)}</td>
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

function RequesterModal({ target, userId, onClose }: {
  target: RequesterAction;
  userId: string;
  onClose: (tab?: Tab) => void;
}) {
  const { request, action } = target;
  const claim = action === 'claim';
  const { push } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 鍵はこのモーダルだけが保持する。一覧の再取得は閉じた後に行う。
  const [issued, setIssued] = useState<UsageClaimResponse | null>(null);
  const invalidated = useRef(false);
  useEffect(() => {
    if (!claim) return;
    invalidated.current = false;
    const discard = () => {
      invalidated.current = true;
      setIssued(null);
      setError('画面を離れたため受取を終了しました。貸出中の鍵は再表示できません。必要に応じて返却して再申請してください。');
    };
    const onVisibility = () => { if (document.hidden) discard(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', discard);
    return () => {
      invalidated.current = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', discard);
    };
  }, [claim]);

  const sameSession = async () => (await api.me()).user.id === userId && !document.hidden && !invalidated.current;
  const submit = async () => {
    if (busy || error || issued || !request.isRequester) return;
    setBusy(true);
    try {
      if (!(await sameSession())) {
        setError('ログイン状態を確認できません。再度ログインしてください。');
        return;
      }
      if (!claim) {
        const result = await api.withdrawUsage(request.id);
        if (result.requestId !== request.id || result.status !== 'cancelled') {
          setError('取り下げ結果を確認できません。閉じて一覧をご確認ください。');
          return;
        }
        push('ok', '申請を取り下げました');
        onClose('closed');
        return;
      }
      const result = await api.claimUsage(request.id);
      if (!result.plainKey || result.lease?.agentId !== request.agentId || result.lease.status !== 'active') {
        setError('受取結果を確認できません。閉じて貸出状況をご確認ください。');
        return;
      }
      if (!(await sameSession())) {
        setError('ログイン状態が変わったため鍵を表示できません。再度ログインして貸出状況をご確認ください。');
        return;
      }
      setIssued(result);
    } catch (err) {
      setError(err instanceof ApiError && err.status < 500 ? err.message : '結果を確認できません。閉じて一覧をご確認ください。');
    } finally {
      setBusy(false);
    }
  };

  const close = () => { if (!busy) onClose(issued ? 'active' : undefined); };
  if (issued) {
    return (
      <Modal title="貸出鍵を発行しました" onClose={close}
        footer={<button type="button" className="btn primary" onClick={close}>閉じる</button>}>
        <div className="alert warn">
          <Icon name="alert" size={15} />
          <span>この鍵は一度だけ表示されます。閉じると再表示できません。タブを切り替えても表示を終了します。</span>
        </div>
        <dl className="kv" style={{ marginBottom: 10 }}>
          <dt>貸出番号</dt><dd className="mono">{issued.lease.leaseNo}</dd>
          <dt>エージェント</dt><dd>{issued.lease.agentName}</dd>
          <dt>失効日時</dt><dd>{expiryText(issued.lease.expiresAt)}</dd>
        </dl>
        <div className="pre" style={{ fontSize: 12, wordBreak: 'break-all' }}>{issued.plainKey}</div>
        <button type="button" className="btn sm" style={{ marginTop: 8 }} onClick={async () => {
          try {
            await navigator.clipboard.writeText(issued.plainKey);
            push('ok', '鍵をコピーしました');
          } catch {
            push('err', 'コピーできませんでした。手動で控えてください');
          }
        }}>コピー</button>
      </Modal>
    );
  }

  const title = claim ? '鍵を受け取る' : '申請を取り下げる';
  return (
    <Modal title={title} onClose={close} footer={
      <>
        <button type="button" className="btn" onClick={close} disabled={busy}>{error ? '閉じる' : 'キャンセル'}</button>
        {!error ? <button type="button" className={claim ? 'btn primary' : 'btn danger'} onClick={submit} disabled={busy}>
          {busy ? '処理中...' : title}
        </button> : null}
      </>
    }>
      <dl className="kv">
        <dt>申請番号</dt><dd>{request.requestNo}</dd>
        <dt>エージェント</dt><dd>{request.agentName}</dd>
        <dt>期間（日本時間）</dt><dd>{fmtDate(request.periodStart)} 〜 {fmtDate(request.periodEnd)}</dd>
      </dl>
      {error ? <div role="alert" className="alert critical">{error}</div> :
        <p className="note">{claim
          ? '鍵は受取時に一度だけ表示します。画面を閉じたりタブを切り替えたりすると再表示できません。安全な保管先を準備してから受け取ってください。'
          : '取り下げた申請は元に戻せません。再度利用する場合はカタログから申請してください。'}</p>}
    </Modal>
  );
}

function DecisionModal({
  target,
  onClose,
  onDone,
}: {
  target: { request: UsageRequestView; decision: 'approved' | 'rejected' };
  onClose: () => void;
  onDone: () => void;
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
      if (result.requestId !== target.request.id || result.status !== target.decision) {
        setError('判断結果を確認できません。閉じて一覧を更新してください。');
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
      title={target.decision === 'approved' ? '利用申請を承認' : '利用申請を却下'}
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            キャンセル
          </button>
          <button type="button" className={`btn ${target.decision === 'approved' ? 'primary' : 'danger'}`} onClick={submit} disabled={busy}>
            {busy ? '処理中...' : target.decision === 'approved' ? '承認する' : '却下する'}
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
        <p className="note">承認後、利用期間内（日本時間）に申請者本人が「受取待ち」で鍵を発行します。承認者には鍵を表示しません。</p>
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
