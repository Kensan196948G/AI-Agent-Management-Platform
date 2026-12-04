import { Link, useNavigate } from 'react-router-dom';
import { ROLE_LABEL } from '@agenthub/shared';
import { api } from '../api';
import { useAuth } from '../auth';
import { useFetch } from '../hooks';
import { fmtRelative, stepLabel } from '../format';
import { EmptyState, ErrorState, LevelBadge, LoadingBlock, PageHead, StatusBadge } from '../components/ui';
import { Icon } from '../components/Icon';

export function WorkshopPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useFetch(() => api.agents({ view: 'workshop' }), []);

  const isDeveloper = user?.role === 'developer';

  return (
    <>
      <PageHead
        title="エージェント工房"
        description={
          isDeveloper
            ? 'テンプレートから作成し、指示・知識・道具・安全装置を設定して審査に提出します。'
            : `${user ? ROLE_LABEL[user.role] : ''}として閲覧しています。作成・提出は開発者のみです。`
        }
        actions={
          <>
            <button type="button" className="btn sm" onClick={reload}>
              <Icon name="refresh" size={14} /> 更新
            </button>
            {isDeveloper ? (
              <Link to="/workshop/new" className="btn primary sm">
                <Icon name="plus" size={14} /> 新規作成
              </Link>
            ) : null}
          </>
        }
      />

      {loading && !data ? <LoadingBlock lines={4} /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}

      {data && data.agents.length === 0 ? (
        <EmptyState
          icon="workshop"
          title="エージェントがありません"
          description={isDeveloper ? '「新規作成」から最初のエージェントを作成してください。' : '審査中のエージェントはありません。'}
          action={
            isDeveloper ? (
              <Link to="/workshop/new" className="btn primary sm">
                新規作成
              </Link>
            ) : undefined
          }
        />
      ) : null}

      {data && data.agents.length > 0 ? (
        <div className="card">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>名前</th>
                  <th>状態</th>
                  <th>現在の段階</th>
                  <th>レベル</th>
                  <th>版</th>
                  <th>更新</th>
                  <th aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {data.agents.map((agent) => (
                  <tr key={agent.id} className="clickable" onClick={() => navigate(`/workshop/${agent.id}`)}>
                    <td>
                      <div style={{ fontWeight: 700 }}>{agent.name}</div>
                      <div className="small muted">{agent.purpose.slice(0, 60)}</div>
                    </td>
                    <td>
                      <StatusBadge status={agent.status} />
                    </td>
                    <td>{agent.status === 'in_review' ? stepLabel(agent.currentStep) : agent.status === 'rejected' ? '修正して再提出' : '—'}</td>
                    <td>
                      <LevelBadge level={agent.riskLevel} />
                    </td>
                    <td className="num">v{agent.version}</td>
                    <td className="small muted nowrap">{fmtRelative(agent.updatedAt)}</td>
                    <td>
                      <Link to={`/workshop/${agent.id}`} className="small" onClick={(event) => event.stopPropagation()}>
                        {agent.status === 'draft' || agent.status === 'rejected' ? '編集' : '詳細'}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </>
  );
}
