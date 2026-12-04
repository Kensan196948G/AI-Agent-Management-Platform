import { Link, useNavigate } from 'react-router-dom';
import { ROLE_LABEL } from '@agenthub/shared';
import { api } from '../api';
import { useAuth } from '../auth';
import { useFetch } from '../hooks';
import { fmtDateTime, stepLabel } from '../format';
import { EmptyState, ErrorState, LevelBadge, LoadingBlock, PageHead } from '../components/ui';
import { Icon } from '../components/Icon';

export function ReviewPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useFetch(() => api.agents({ view: 'review' }), []);

  return (
    <>
      <PageHead
        title="審査・最終承認"
        description={`${user ? ROLE_LABEL[user.role] : ''}が対応する申請だけを表示しています。提出者本人は自分の申請を審査できません（職務分離）。`}
        actions={
          <button type="button" className="btn sm" onClick={reload}>
            <Icon name="refresh" size={14} /> 更新
          </button>
        }
      />

      {loading && !data ? <LoadingBlock lines={4} /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}

      {data && data.agents.length === 0 ? (
        <EmptyState
          icon="check"
          title="あなたの番はありません"
          description="新しい申請が届くか、前の段階が承認されるとここに表示されます。"
          action={<Link to="/" className="btn sm">ダッシュボードへ</Link>}
        />
      ) : null}

      {data && data.agents.length > 0 ? (
        <div className="grid k2">
          {data.agents.map((agent) => (
            <article
              key={agent.id}
              className="agent-card"
              tabIndex={0}
              role="button"
              aria-label={`${agent.name} の審査を開く`}
              onClick={() => navigate(`/review/${agent.id}`)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  navigate(`/review/${agent.id}`);
                }
              }}
            >
              <div className="between">
                <LevelBadge level={agent.riskLevel} />
                <span className="small muted">v{agent.version}</span>
              </div>
              <h3>{agent.name}</h3>
              <div className="desc">{agent.purpose}</div>
              <div className="foot">
                <span className="badge amber">{stepLabel(agent.currentStep)}</span>
                <span className="small muted">{agent.department}</span>
                <span className="small muted">提出: {fmtDateTime(agent.submittedAt)}</span>
              </div>
            </article>
          ))}
        </div>
      ) : null}
    </>
  );
}
