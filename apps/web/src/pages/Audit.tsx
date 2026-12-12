import { useState } from 'react';
import { ROLE_LABEL, type AuditEvent } from '@agenthub/shared';
import { api } from '../api';
import { useAuth } from '../auth';
import { useFetch } from '../hooks';
import { actionLabel, fmtDateTime } from '../format';
import { Badge, EmptyState, ErrorState, JsonBlock, LoadingBlock, Modal, PageHead } from '../components/ui';
import { Icon } from '../components/Icon';

export function AuditPage() {
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<AuditEvent | null>(null);
  const [verification, setVerification] = useState<{
    valid: boolean;
    count: number;
    firstInvalidSeq: number | null;
    checkedAt: string;
    expectedHead: string | null;
    actualHead: string | null;
    brokenReason: string | null;
  } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const { data, error, loading, reload } = useFetch(() => api.auditLogs({ page, pageSize: 20 }), [page]);

  if (!user) return null;
  if (!['admin', 'security', 'auditor'].includes(user.role)) {
    return <EmptyState icon="lock" title="権限がありません" description="監査ログは基盤管理者・監査担当・セキュリティ担当のみ閲覧できます。" />;
  }
  if (loading && !data) return <LoadingBlock lines={5} label="監査ログを読み込み中..." />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;

  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize));

  const verify = async () => {
    setVerifying(true);
    setVerifyError(null);
    try {
      const result = await api.verifyAudit();
      setVerification(result.verification);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : '検証に失敗しました');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <>
      <PageHead
        title="監査ログ・レポート"
        description="すべての操作を追記専用で記録し、SHA-256のハッシュ鎖で改ざんを検知します。"
        actions={
          <>
            <button type="button" className="btn sm" onClick={reload}>
              <Icon name="refresh" size={14} /> 更新
            </button>
            <button type="button" className="btn sm" onClick={verify} disabled={verifying}>
              <Icon name="shield" size={14} /> {verifying ? '検証中...' : '整合性を検証'}
            </button>
            <a className="btn sm" href="/api/audit-logs/export">
              <Icon name="download" size={14} /> 全件CSV出力
            </a>
            <a className="btn sm" href="/api/audit-logs/export?format=json">
              <Icon name="download" size={14} /> 全件JSON出力
            </a>
          </>
        }
      />

      {verification ? (
        <div className={`alert ${verification.valid ? 'info' : 'critical'}`} role="status">
          <Icon name={verification.valid ? 'check' : 'alert'} size={15} />
          <span style={{ flex: 1 }}>
            <b>{verification.valid ? 'ハッシュ鎖は整合しています' : 'ハッシュ鎖の破損を検出しました'}</b>
            <br />
            件数 {verification.count} / 検証時刻 {fmtDateTime(verification.checkedAt)}
            {verification.valid ? (
              <>
                <br />
                末尾ハッシュ: <span className="mono">{verification.actualHead?.slice(0, 24)}…</span>
              </>
            ) : (
              <>
                <br />
                最初の破損: seq {verification.firstInvalidSeq}（{verification.brokenReason}）
              </>
            )}
          </span>
        </div>
      ) : null}
      {verifyError ? <div className="alert critical">{verifyError}</div> : null}

      <div className="card">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>日時</th>
                <th>実行者</th>
                <th>操作</th>
                <th>対象</th>
                <th>ハッシュ</th>
              </tr>
            </thead>
            <tbody>
              {data.logs.map((log) => (
                <tr key={log.seq} className="clickable" onClick={() => setSelected(log)}>
                  <td className="num">{log.seq}</td>
                  <td className="small nowrap">{fmtDateTime(log.at)}</td>
                  <td className="nowrap">
                    {log.actorName}
                    <div className="small muted">{log.actorRole === 'system' ? '基盤' : ROLE_LABEL[log.actorRole as keyof typeof ROLE_LABEL] ?? log.actorRole}</div>
                  </td>
                  <td>{actionLabel(log.action)}</td>
                  <td className="mono small">{log.targetType}</td>
                  <td className="mono small">{log.hash.slice(0, 12)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.logs.length === 0 ? <EmptyState icon="audit" title="監査ログがありません" /> : null}
        <div className="card-head" style={{ borderTop: '1px solid var(--line)', borderBottom: 0, justifyContent: 'space-between' }}>
          <span className="small muted">
            {data.total}件中 {data.logs.length}件（ページ {data.page}/{totalPages}）
          </span>
          <div className="row">
            <button type="button" className="btn sm" disabled={page <= 1} onClick={() => setPage((prev) => Math.max(1, prev - 1))}>
              前へ
            </button>
            <button type="button" className="btn sm" disabled={page >= totalPages} onClick={() => setPage((prev) => prev + 1)}>
              次へ
            </button>
          </div>
        </div>
      </div>

      {selected ? (
        <Modal title={`監査ログ #${selected.seq}`} onClose={() => setSelected(null)} wide footer={<button type="button" className="btn primary" onClick={() => setSelected(null)}>閉じる</button>}>
          <dl className="kv" style={{ marginBottom: 10 }}>
            <dt>日時</dt><dd>{fmtDateTime(selected.at)}</dd>
            <dt>実行者</dt><dd>{selected.actorName}（{selected.actorRole}）</dd>
            <dt>操作</dt><dd>{actionLabel(selected.action)}（{selected.action}）</dd>
            <dt>対象</dt><dd className="mono">{selected.targetType} / {selected.targetId}</dd>
            <dt>hash</dt><dd className="mono small">{selected.hash}</dd>
            <dt>prev_hash</dt><dd className="mono small">{selected.prevHash}</dd>
          </dl>
          <h4 className="flabel" style={{ marginBottom: 6 }}>detail</h4>
          <JsonBlock value={selected.detail} />
          <div className="note" style={{ marginTop: 8 }}>
            この行の hash は「domain|prev_hash|canonical JSON」の SHA-256 です。前の行の hash と一致しない場合は鎖が壊れています。
          </div>
        </Modal>
      ) : null}

      <div className="note" style={{ marginTop: 10 }}>
        <Badge tone="slate">読み取り専用</Badge> 監査担当は閲覧とCSV・JSON出力のみ行えます（変更はできません）。
      </div>
    </>
  );
}
