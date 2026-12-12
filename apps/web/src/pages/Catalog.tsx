import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ROLE_LABEL, SCOPES, type AgentDetail, type AgentSummary } from '@agenthub/shared';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { useMasters } from '../masters';
import { useDebounced, useFetch } from '../hooks';
import { fmtDate, fmtDateTime, todayISO } from '../format';
import { Badge, Drawer, EmptyState, ErrorState, Field, LevelBadge, LoadingBlock, Modal, PageHead } from '../components/ui';
import { Icon } from '../components/Icon';
import { useToast } from '../toast';

const LEVEL_FILTERS: Array<{ key: string; label: string; value: number | undefined }> = [
  { key: 'all', label: 'すべて', value: undefined },
  { key: 'l0', label: 'L0', value: 0 },
  { key: 'l1', label: 'L1', value: 1 },
  { key: 'l2', label: 'L2', value: 2 },
  { key: 'l3', label: 'L3', value: 3 },
  { key: 'l4', label: 'L4', value: 4 },
];

export function CatalogPage() {
  const { user } = useAuth();
  const { masters } = useMasters();
  const { push } = useToast();
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState<number | undefined>(undefined);
  const debounced = useDebounced(query, 250);
  const { data, error, loading, reload } = useFetch(() => api.agents({ view: 'catalog', q: debounced, level }), [debounced, level]);

  const [selected, setSelected] = useState<(AgentSummary & { generation: number }) | null>(null);
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const selection = useRef(0);
  const [createdRequest, setCreatedRequest] = useState<string | null>(null);

  const toolName = useMemo(() => new Map((masters?.tools ?? []).map((tool) => [tool.key, tool])), [masters]);
  const knowledgeName = useMemo(
    () => new Map((masters?.knowledge ?? []).map((item) => [item.key, item])),
    [masters],
  );

  const openAgent = async (agent: AgentSummary) => {
    // 同じ対象を開き直した場合も、以前の通信結果で現在の表示を上書きしない。
    const current = ++selection.current;
    setSelected({ ...agent, generation: current });
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const { agent: loaded } = await api.agent(agent.id);
      if (current !== selection.current) return;
      if (loaded.id !== agent.id) {
        setDetailError('選択したエージェントと詳細が一致しません。一覧を更新してください。');
      } else if (loaded.status !== 'published') {
        setDetailError('このエージェントは公開中ではありません。一覧を更新してください。');
      } else {
        setDetail(loaded);
      }
    } catch (err) {
      if (current !== selection.current) return;
      setDetailError(err instanceof Error ? err.message : '詳細を取得できませんでした');
    } finally {
      if (current === selection.current) setDetailLoading(false);
    }
  };

  const close = () => {
    selection.current++;
    setSelected(null);
    setDetail(null);
    setDetailError(null);
  };

  const canRequest = user ? user.role !== 'auditor' : false;

  return (
    <>
      <PageHead
        title="エージェントカタログ"
        description="審査を通過して公開されたエージェントだけが表示されます。内容を確認して利用申請できます。"
        actions={
          <button type="button" className="btn sm" onClick={reload}>
            <Icon name="refresh" size={14} /> 更新
          </button>
        }
      />

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-body tight" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ position: 'relative', flex: '1 1 260px' }}>
            <label htmlFor="catalog-search" className="small muted">
              検索
            </label>
            <input
              id="catalog-search"
              className="input"
              placeholder="名前・目的・Agent IDで検索"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              style={{ paddingLeft: 32 }}
            />
            <span style={{ position: 'absolute', left: 9, top: 30, color: 'var(--mut)' }}>
              <Icon name="search" size={15} />
            </span>
          </div>
          <div className="row" role="group" aria-label="リスクレベルで絞り込む">
            {LEVEL_FILTERS.map((filter) => (
              <button
                key={filter.key}
                type="button"
                className={`btn sm ${level === filter.value ? 'primary' : 'ghost'}`}
                aria-pressed={level === filter.value}
                onClick={() => setLevel(filter.value)}
              >
                {filter.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading && !data ? <LoadingBlock lines={4} /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {data && data.agents.length === 0 ? (
        <EmptyState
          icon="catalog"
          title="公開中のエージェントがありません"
          description={query || level !== undefined ? '検索条件を変えてください。' : '審査を通過するとここに掲載されます。'}
          action={
            query || level !== undefined ? (
              <button type="button" className="btn sm" onClick={() => { setQuery(''); setLevel(undefined); }}>
                条件をクリア
              </button>
            ) : undefined
          }
        />
      ) : null}

      {data && data.agents.length > 0 ? (
        <div className="grid k3">
          {data.agents.map((agent) => (
            <article key={agent.id} className="agent-card" onClick={() => openAgent(agent)} onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openAgent(agent);
              }
            }} tabIndex={0} role="button" aria-label={`${agent.name} の詳細を開く`}>
              <div className="between">
                <LevelBadge level={agent.riskLevel} />
                <span className="small muted">v{agent.version}</span>
              </div>
              <h3>{agent.name}</h3>
              <div className="desc">{agent.purpose}</div>
              <div className="foot">
                <Badge tone="slate">{agent.agentId ?? 'ID未発行'}</Badge>
                <span className="small muted">{agent.department}</span>
                <span className="tag">道具 {agent.tools.length}</span>
                <span className="tag">知識 {agent.knowledge.length}</span>
              </div>
            </article>
          ))}
        </div>
      ) : null}

      {selected ? (
        <Drawer title={selected.name} onClose={close}>
          {detailLoading ? <LoadingBlock lines={4} /> : null}
          {detailError ? <ErrorState error={new Error(detailError)} /> : null}
          {detail && detail.id === selected.id ? (
            <>
              <div className="row" style={{ marginBottom: 10 }}>
                <LevelBadge level={detail.riskLevel} />
                <Badge tone="green">公開中</Badge>
                <Badge tone="slate">{detail.agentId}</Badge>
              </div>
              <p>{detail.purpose}</p>
              <dl className="kv" style={{ margin: '12px 0' }}>
                <dt>責任部署</dt>
                <dd>{detail.department}</dd>
                <dt>責任者</dt>
                <dd>{detail.ownerName}</dd>
                <dt>代わりの人</dt>
                <dd>{detail.deputyName}</dd>
                <dt>利用範囲</dt>
                <dd>{SCOPES.find((scope) => scope.key === detail.userScope)?.label ?? detail.userScope}</dd>
                <dt>AIモデル</dt>
                <dd>{masters?.models.find((model) => model.key === detail.modelKey)?.name ?? detail.modelKey}</dd>
                <dt>版 / 公開日</dt>
                <dd>
                  v{detail.version} / {fmtDateTime(detail.publishedAt)}
                </dd>
              </dl>

              <div className="divider" />
              <h4 className="flabel" style={{ marginBottom: 6 }}>使う道具</h4>
              <div className="row" style={{ marginBottom: 10 }}>
                {detail.tools.length === 0 ? <span className="small muted">なし</span> : null}
                {detail.tools.map((key) => {
                  const tool = toolName.get(key);
                  return (
                    <span className="tag" key={key} title={tool?.description ?? ''}>
                      {tool?.name ?? key}（{tool?.operation ?? '-'} / L{tool?.level ?? '-'}）
                    </span>
                  );
                })}
              </div>

              <h4 className="flabel" style={{ marginBottom: 6 }}>参照する知識</h4>
              <div className="row" style={{ marginBottom: 10 }}>
                {detail.knowledge.length === 0 ? <span className="small muted">なし</span> : null}
                {detail.knowledge.map((key) => {
                  const item = knowledgeName.get(key);
                  return (
                    <span className="tag" key={key}>
                      {item?.name ?? key}
                      {item?.pii ? '（個人情報）' : ''}
                    </span>
                  );
                })}
              </div>

              <h4 className="flabel" style={{ marginBottom: 6 }}>安全装置</h4>
              <div className="row" style={{ marginBottom: 12 }}>
                {(masters?.guards ?? []).map((guard) => {
                  const enabled = detail.guards[guard.key as keyof typeof detail.guards];
                  return (
                    <Badge key={guard.key} tone={enabled ? 'teal' : 'slate'}>
                      {guard.short}: {enabled ? '有効' : '無効'}
                    </Badge>
                  );
                })}
              </div>

              <div className="alert info">
                <Icon name="info" size={15} />
                <span>サンドボックステストは提出内容のルール判定です。実際のLLM実行結果ではありません。</span>
              </div>

              <div className="divider" />
              {canRequest ? (
                <RequestForm
                  agent={selected}
                  onDone={(requestNo) => {
                    if (selected.generation !== selection.current) {
                      push('ok', selected.name + ' の利用申請を受け付けました（' + requestNo + '）');
                      return;
                    }
                    push('ok', '利用申請を受け付けました');
                    setCreatedRequest(requestNo);
                    close();
                  }}
                />
              ) : (
                <p className="note">監査担当は利用申請を行えません。</p>
              )}
            </>
          ) : null}
        </Drawer>
      ) : null}

      {createdRequest ? (
        <Modal
          title="利用申請を受け付けました"
          onClose={() => setCreatedRequest(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setCreatedRequest(null)}>
                閉じる
              </button>
              <Link to="/requests" className="btn primary" onClick={() => setCreatedRequest(null)}>
                受払・承認へ
              </Link>
            </>
          }
        >
          <p>申請番号を控えてください。承認後、利用期間内に申請者本人が「受払・承認」の「受取待ち」から鍵を受け取れます。</p>
          <div className="pre" style={{ textAlign: 'center', fontWeight: 700, fontSize: 16 }}>
            {createdRequest}
          </div>
          <p className="note">承認待ちの間は「受払・承認」から申請を取り下げられます。</p>
        </Modal>
      ) : null}
    </>
  );
}

function RequestForm({ agent, onDone }: { agent: AgentSummary; onDone: (requestNo: string) => void }) {
  const { user } = useAuth();
  const { masters } = useMasters();
  const [purpose, setPurpose] = useState('');
  const [department, setDepartment] = useState(user?.department ?? '情報システム');
  const [start, setStart] = useState(todayISO(0));
  const [end, setEnd] = useState(todayISO(30));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    if (purpose.trim().length < 5) next.purpose = '利用目的は5文字以上で記入してください';
    if (!start) next.start = '開始日を入力してください';
    if (!end) next.end = '終了日を入力してください';
    else if (end < start) next.end = '終了日は開始日以降にしてください';
    else if (end < todayISO()) next.end = '終了日は本日以降にしてください（日本時間）';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    try {
      const result = await api.createUsageRequest({
        agentId: agent.id,
        purpose: purpose.trim(),
        department,
        periodStart: start,
        periodEnd: end,
      });
      onDone(result.requestNo);
    } catch (err) {
      if (err instanceof ApiError) setErrors({ submit: err.message });
      else setErrors({ submit: '通信に失敗しました' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} aria-label="利用申請">
      <h3 style={{ marginBottom: 10 }}>利用申請</h3>
      <Field label="利用目的" htmlFor="request-purpose" required error={errors.purpose} hint="5文字以上。何のために使うかを記録します。">
        <textarea
          id="request-purpose"
          className="textarea"
          value={purpose}
          onChange={(event) => setPurpose(event.target.value)}
          placeholder="例: 現場からの規程照会を一次対応するため"
        />
      </Field>
      <div className="form-row">
        <Field label="利用部署" htmlFor="request-department" required>
          <select id="request-department" className="select" value={department} onChange={(event) => setDepartment(event.target.value)}>
            {(masters?.departments ?? [user?.department ?? '情報システム']).map((dept) => (
              <option key={dept} value={dept}>
                {dept}
              </option>
            ))}
          </select>
        </Field>
        <Field label="申請者" htmlFor="request-user">
          <input id="request-user" className="input" value={`${user?.name ?? ''}（${user ? ROLE_LABEL[user.role] : ''}）`} readOnly />
        </Field>
      </div>
      <div className="form-row">
        <Field label="開始日" htmlFor="request-start" required error={errors.start}>
          <input id="request-start" type="date" className="input" value={start} onChange={(event) => setStart(event.target.value)} />
        </Field>
        <Field label="終了日" htmlFor="request-end" required error={errors.end}>
          <input id="request-end" type="date" className="input" value={end} onChange={(event) => setEnd(event.target.value)} />
        </Field>
      </div>
      <div className="note" style={{ marginBottom: 10 }}>
        申請者本人は承認・却下できません。承認後、開始日から終了日まで（日本時間）に申請者本人が「受払・承認」で鍵を一度だけ受け取れます。
        {agent.riskLevel >= 2 && user?.role === 'admin' ? ' L2以上のため、別の基盤管理者による承認が必要です。' : ''}
      </div>
      {errors.submit ? <div className="alert critical" role="alert">{errors.submit}</div> : null}
      <button type="submit" className="btn primary block" disabled={busy}>
        <Icon name="send" size={15} /> {busy ? '申請中...' : '利用申請を送信'}
      </button>
      <div className="note" style={{ marginTop: 6 }}>
        {fmtDate(start)} 〜 {fmtDate(end)} / 対象: {agent.name}
      </div>
    </form>
  );
}
