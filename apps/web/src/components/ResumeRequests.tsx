import { useState } from 'react';
import { api, ApiError, type ResumeRequest } from '../api';
import { useAuth } from '../auth';
import { useFetch } from '../hooks';
import { useToast } from '../toast';
import { Badge, ErrorState, Field, LoadingBlock, Modal } from './ui';

export function useResumeRequests() {
  const { user } = useAuth();
  const allowed = user?.role === 'admin' || user?.role === 'approver' || user?.role === 'security';
  return useFetch(() => allowed ? api.resumeRequests() : Promise.resolve({ requests: [] }), [user?.id, allowed]);
}

type Target = { request: ResumeRequest; decision: 'approved' | 'rejected' };

export function ResumeRequests({ state, onDecision }: {
  state: ReturnType<typeof useResumeRequests>;
  onDecision?: () => void;
}) {
  const { user } = useAuth();
  const { push } = useToast();
  const [target, setTarget] = useState<Target | null>(null);
  const { data, error, loading, reload } = state;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <LoadingBlock label="再開申請を読み込み中..." lines={1} />;
  if (!data?.requests.length) return null;

  return (
    <section className="card" aria-label="再開申請" style={{ marginBottom: 16 }}>
      <div className="card-head"><h3>再開申請</h3><Badge tone="amber">{data.requests.length}件</Badge></div>
      <div className="card-body stack">
        {data.requests.map((request) => {
          const assigned = user?.role === (request.needsReview ? 'approver' : 'admin');
          return (
            <div key={request.id} className="row" role="group" aria-label={request.agentName}>
              <div style={{ flex: '1 1 280px', overflowWrap: 'anywhere' }}>
                <strong>{request.agentName}</strong>
                <div className="small muted">{request.requestedBy} が申請 ・ {request.needsReview ? '承認者の一次承認待ち' : '基盤管理者の最終承認待ち'}</div>
                <div>{request.reason}</div>
              </div>
              {assigned && request.canDecide ? (
                <>
                  <button type="button" className="btn primary sm" disabled={loading}
                    onClick={() => setTarget({ request, decision: 'approved' })}>
                    {request.needsReview ? '一次承認' : '再開を承認'}
                  </button>
                  <button type="button" className="btn sm" disabled={loading}
                    onClick={() => setTarget({ request, decision: 'rejected' })}>再開を却下</button>
                </>
              ) : assigned ? <span className="small muted">別の担当者による判断が必要です</span> : null}
            </div>
          );
        })}
      </div>
      {target ? <ResumeDecision target={target} onClose={() => setTarget(null)} onDone={(message) => {
        setTarget(null);
        push('ok', message);
        reload();
        onDecision?.();
      }} /> : null}
    </section>
  );
}

function ResumeDecision({ target, onClose, onDone }: {
  target: Target;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { request, decision } = target;
  const reject = decision === 'rejected';
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const action = reject ? '再開を却下' : request.needsReview ? '一次承認' : '再開を承認';
  const submit = async () => {
    if (reject && comment.trim().length < 5) {
      setError('却下理由は5文字以上で記入してください');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.decideResume(request.id, decision, comment.trim());
      const expected = reject ? 'rejected' : request.needsReview ? 'reviewed' : 'approved';
      if (result.status !== expected) {
        setError('判断結果を確認できません。閉じて一覧を更新してください。');
        return;
      }
      onDone(reject ? '再開申請を却下しました' : request.needsReview ? '一次承認しました。最終承認まで停止中です' : '再開しました');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '判断結果を確認できません。閉じて一覧を更新してください。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={action} onClose={() => { if (!busy) onClose(); }} footer={
      <>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>キャンセル</button>
        <button type="button" className={reject ? 'btn danger' : 'btn primary'} disabled={busy} onClick={submit}>
          {busy ? '処理中...' : action}
        </button>
      </>
    }>
      <dl className="kv">
        <dt>対象</dt><dd>{request.agentName}</dd>
        <dt>申請者</dt><dd>{request.requestedBy}</dd>
        <dt>再開理由</dt><dd>{request.reason}</dd>
      </dl>
      <p className="note">{reject ? '却下した場合は停止状態が続きます。'
        : request.needsReview ? '一次承認後、別の担当者による最終承認が必要です。'
          : '承認すると公開を再開します。失効した鍵や取り消された受取権限は復活しません。'}</p>
      <Field label={reject ? '却下理由' : 'コメント（任意）'} htmlFor="resume-comment" required={reject} error={error}>
        <textarea id="resume-comment" className="textarea" value={comment} maxLength={500}
          onChange={(event) => setComment(event.target.value)} />
      </Field>
    </Modal>
  );
}
