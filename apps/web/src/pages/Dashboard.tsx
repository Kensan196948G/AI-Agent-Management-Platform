import { Link } from 'react-router-dom';
import { LEVEL_DESCRIPTION, LEVEL_LABEL, ROLE_LABEL, type RiskLevel } from '@agenthub/shared';
import { api } from '../api';
import { useAuth } from '../auth';
import { useFetch } from '../hooks';
import { actionLabel, fmtDateTime, fmtRelative, levelBadge, stepLabel } from '../format';
import { EmptyState, ErrorState, LevelBadge, LoadingBlock } from '../components/ui';
import { Icon } from '../components/Icon';

export function DashboardPage() {
  const { user } = useAuth();
  const { data, error, loading, reload } = useFetch(() => api.dashboard(), []);

  if (loading && !data) return <LoadingBlock lines={5} label="ダッシュボードを読み込み中..." />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;

  const dashboard = data.dashboard;
  const counts = dashboard.counts;
  const hour = new Date().getHours();
  const greeting = hour < 11 ? 'おはようございます' : hour < 18 ? 'こんにちは' : 'こんばんは';
  const maxLevel = Math.max(1, ...dashboard.levelDistribution.map((item) => item.count));

  const kpis = [
    { label: '登録エージェント', value: counts.total, sub: '台帳の全件', to: '/catalog' },
    { label: '公開中', value: counts.published, sub: 'カタログ掲載', to: '/catalog' },
    { label: '審査中', value: counts.inReview, sub: '段階審査の進行', to: '/review' },
    { label: 'あなたの番', value: counts.pendingMyTurn, sub: `${user ? ROLE_LABEL[user.role] : ''}が対応`, to: '/review' },
    { label: '承認待ち申請', value: counts.pendingRequests, sub: '受払・承認', to: '/requests' },
    { label: '有効な貸出', value: counts.activeLeases, sub: '短期鍵', to: '/requests' },
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <h2>{greeting}、{user?.name}さん</h2>
          <p>
            {user ? ROLE_LABEL[user.role] : ''}としてログイン中。表示される数値はローカルPostgreSQLの実集計です（架空データ）。
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn sm" onClick={reload}>
            <Icon name="refresh" size={14} /> 更新
          </button>
        </div>
      </div>

      <div className="grid k3" style={{ marginBottom: 14 }}>
        {kpis.map((kpi) => (
          <Link key={kpi.label} to={kpi.to} className="kpi">
            <span className="lab">{kpi.label}</span>
            <span className="val">{kpi.value}</span>
            <span className="sub">{kpi.sub}</span>
          </Link>
        ))}
      </div>

      <div className="grid k2" style={{ marginBottom: 14 }}>
        <section className="card" aria-labelledby="my-turn">
          <div className="card-head">
            <h3 id="my-turn">あなたの番</h3>
            <span className="badge amber">{dashboard.pendingReviews.length}件</span>
            <div className="sp" />
            <Link to="/review" className="small">
              審査一覧へ →
            </Link>
          </div>
          {dashboard.pendingReviews.length === 0 ? (
            <EmptyState icon="check" title="対応待ちはありません" description="新しい申請が届くとここに表示されます。" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>エージェント</th>
                    <th>段階</th>
                    <th>レベル</th>
                    <th>期限</th>
                  </tr>
                </thead>
                <tbody>
                  {dashboard.pendingReviews.map((item) => (
                    <tr key={item.agentId} className="clickable">
                      <td>
                        <Link to={`/review/${item.agentId}`}>{item.agentName}</Link>
                      </td>
                      <td>{stepLabel(item.stepKey)}</td>
                      <td>
                        <LevelBadge level={item.riskLevel} />
                      </td>
                      <td>
                        {item.dueAt ? (
                          <span style={{ color: item.overdue ? 'var(--red)' : undefined }}>
                            {fmtDateTime(item.dueAt)}
                            {item.overdue ? '（超過）' : ''}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card" aria-labelledby="alerts">
          <div className="card-head">
            <h3 id="alerts">アラート</h3>
            <div className="sp" />
            <span className="small muted">停止・期限超過・鍵の期限</span>
          </div>
          <div className="card-body">
            {dashboard.alerts.length === 0 ? (
              <EmptyState icon="shield" title="アラートはありません" description="停止中のエージェントや期限超過はありません。" />
            ) : (
              <div className="stack">
                {dashboard.alerts.map((alert, index) => (
                  <div key={`${alert.kind}-${index}`} className={`alert ${alert.severity === 'critical' ? 'critical' : 'warn'}`}>
                    <span className="ico" aria-hidden="true">
                      <Icon name="alert" size={15} />
                    </span>
                    <span style={{ flex: 1 }}>{alert.message}</span>
                    {alert.kind === 'suspended' ? (
                      <Link to="/kill-switch" className="small">
                        停止画面へ
                      </Link>
                    ) : null}
                    {alert.kind === 'overdue' ? (
                      <Link to={`/review/${alert.targetId ?? ''}`} className="small">
                        審査へ
                      </Link>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      <div className="grid k2">
        <section className="card" aria-labelledby="levels">
          <div className="card-head">
            <h3 id="levels">リスクレベル分布</h3>
            <div className="sp" />
            <span className="small muted">L0〜L4</span>
          </div>
          <div className="card-body">
            <div className="levels">
              {dashboard.levelDistribution.map((item) => {
                const badge = levelBadge(item.level as RiskLevel);
                return (
                  <div className="level-row" key={item.level}>
                    <span className="small" style={{ fontWeight: 700, color: badge.color }}>
                      {LEVEL_LABEL[item.level as RiskLevel]}
                    </span>
                    <span className="level-track" role="img" aria-label={`${LEVEL_LABEL[item.level as RiskLevel]} ${item.count}件`}>
                      <span
                        className="level-fill"
                        style={{ width: `${Math.round((item.count / maxLevel) * 100)}%`, background: badge.color }}
                      />
                    </span>
                    <span className="small num" style={{ textAlign: 'right' }}>
                      {item.count}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="divider" />
            <div className="note">
              L2以上はセキュリティ審査、L3以上は試験運用の評価、L4は最終承認2名が必要です。
              {user ? ` 例: ${LEVEL_DESCRIPTION[2]}` : ''}
            </div>
          </div>
        </section>

        <section className="card" aria-labelledby="recent">
          <div className="card-head">
            <h3 id="recent">最近の動き</h3>
            <div className="sp" />
            <Link to="/audit" className="small">
              監査ログへ →
            </Link>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>時刻</th>
                  <th>実行者</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {dashboard.recentEvents.map((event) => (
                  <tr key={event.seq}>
                    <td className="nowrap small">{fmtRelative(event.at)}</td>
                    <td className="nowrap">{event.actorName}</td>
                    <td>{actionLabel(event.action)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
