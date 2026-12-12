import type { FastifyInstance } from 'fastify';
import { STEP_LABEL } from '@agenthub/shared';
import type { AppDeps } from '../app';
import { requireUser } from '../auth';
import { accessAllowed, pendingResumes } from '../domain/agents';
import { currentSubject } from '../identity';
import { expireLeases, seesAllRequests, CLAIM_STATE_SQL, isRequester, isSelfDecision } from '../domain/requests';
import { canReadAudit } from './audit';

const TEMPLATE_META: Record<string, { en: string; cat: string; ic: string; c: string }> = {
  qa: { en: 'Document QA', cat: '業務', ic: 'doc', c: '#0d9488' },
  report: { en: 'Report Drafter', cat: '業務', ic: 'chart', c: '#2563eb' },
  inspect: { en: 'System Inspector', cat: 'IT', ic: 'radar', c: '#7c3aed' },
  check: { en: 'Form Checker', cat: '業務', ic: 'policy', c: '#d97706' },
  blank: { en: 'Custom Agent', cat: '業務', ic: 'plus', c: '#64748b' },
};

const AGENT_STATUS: Record<string, string> = {
  published: '稼働中',
  suspended: '停止中',
  in_review: '審査中',
  rejected: '差し戻し',
  // サンプルのカタログは「返却済」を除外する。廃止は過去の申請から参照されるため残してこの表記にする。
  retired: '返却済',
};

const REQUEST_STATUS: Record<string, string> = {
  pending: '審査中',
  approved: '承認済',
  rejected: '差し戻し',
  returned: '返却済',
  cancelled: '取消',
};

const ACTION_LABEL: Record<string, string> = {
  'agent.created': 'エージェント作成',
  'agent.updated': 'エージェント更新',
  'agent.submitted': '提出',
  'agent.published': '公開',
  'agent.suspended': '緊急停止',
  'agent.resumed': '再開',
  'agent.retired': '廃止',
  'review.approved': '審査承認',
  'review.rejected': '差し戻し',
  'review.approval_recorded': '承認記録',
  'request.created': '利用申請',
  'request.approved': '申請承認',
  'request.rejected': '申請却下',
  'request.withdrawn': '申請取り下げ',
  'agent.resume_requested': '再開申請',
  'agent.resume_rejected': '再開差し戻し',
  'agent.resume_reviewed': '再開審査',
  'lease.issued': '鍵の発行',
  'lease.returned': '返却',
  'lease.revoked': '鍵の失効',
  'auth.login': 'ログイン',
  'auth.logout': 'ログアウト',
  'auth.login_failed': 'ログイン失敗',
};

const SAMPLE_ROLE: Record<string, string> = {
  admin: 'admin',
  developer: 'dev',
  approver: 'approver',
  security: 'sec',
  auditor: 'audit',
  user: 'user',
};

/** サンプルの段階ごとのチェックリスト件数（試験運用だけ3項目）。 */
const CHECKLIST_SIZE: Record<string, number> = { pilot: 3 };

/**
 * サンプル画面（改変できない原本）は文字列をそのまま innerHTML に入れる。
 * DB由来の文字列はタグや属性を作れない全角文字に置き換えて返す。
 */
export function neutralizeMarkup<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replace(/</g, '＜').replace(/>/g, '＞').replace(/"/g, '”').replace(/'/g, '’') as T;
  }
  if (Array.isArray(value)) return value.map((item) => neutralizeMarkup(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [neutralizeMarkup(key), neutralizeMarkup(item)]),
    ) as T;
  }
  return value;
}

function epoch(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  return new Date(value).getTime();
}

function dateOnly(value: Date | string): string {
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function displayId(row: { agent_id: string | null; id: string }): string {
  if (row.agent_id) return row.agent_id;
  return `DRAFT-${row.id.replace(/-/g, '').slice(-6).toUpperCase()}`;
}

const TEMPLATE_BACK: Record<string, string> = {
  qa: 'qa',
  report: 'rep',
  inspect: 'inv',
  check: 'chk',
  blank: 'blank',
};

const SCOPE_LABEL: Record<string, string> = {
  dept: '責任部署の中だけ',
  hq: '本部内',
  company: '全社（カタログ公開）',
};

export async function registerSampleRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/sample/bootstrap', async (request) => {
    const user = requireUser(request);
    // 一覧APIと同じ参照範囲にする（このまとめ取得を認可の抜け道にしない）。
    const ownOnly = seesAllRequests(user.role) ? [] : [user.id, currentSubject()];
    // 監査担当以外は、ダッシュボードの「最近の動き」と同じ直近12件まで。
    const auditLimit = canReadAudit(user.role) ? 100 : 12;
    await expireLeases(deps.pool);

    const [agentRows, toolRows, modelRows, usageRows, leaseRows, auditRows, reviewRows] = await Promise.all([
      deps.pool.query(
        `select a.*,
                (select array_agg(t.name order by t.name) from agent_tools at join tools t on t.key = at.tool_key where at.agent_id = a.id) as tool_names,
                (select array_agg(k.name order by k.name) from agent_knowledge ak join knowledge_sources k on k.key = ak.knowledge_key where ak.agent_id = a.id) as knowledge_names,
                (select jsonb_object_agg(g.guard_key, g.enabled) from agent_guards g where g.agent_id = a.id) as guards
           from agents a
          order by a.updated_at desc`,
      ),
      deps.pool.query(`select key, name from tools`),
      deps.pool.query(`select key, name from ai_models`),
      deps.pool.query(
        `select r.*, a.name as agent_name, a.agent_id as agent_code, a.version as agent_version, a.risk_level, ${CLAIM_STATE_SQL} as claim_state
           from usage_requests r join agents a on a.id = r.agent_id
           left join lateral (select id from leases where request_id=r.id limit 1) l on true
          ${ownOnly.length ? 'where r.requester_id = $1 and (r.requester_subject is null or r.requester_subject=$2)' : ''}
          order by r.created_at desc limit 100`,
        ownOnly,
      ),
      deps.pool.query(
        `select l.*, r.requester_id, r.requester_subject, a.name as agent_name, a.agent_id as agent_code
           from leases l
           join agents a on a.id = l.agent_id
           left join usage_requests r on r.id = l.request_id
          where l.status = 'active' and l.expires_at > now() ${ownOnly.length ? 'and r.requester_id = $1 and (r.requester_subject is null or r.requester_subject=$2)' : ''}
          order by l.issued_at desc limit 100`,
        ownOnly,
      ),
      deps.pool.query(
        `select seq, at, actor_name, actor_role, action, target_type, target_id, detail, prev_hash, hash
           from audit_logs order by seq desc limit $1`,
        [auditLimit],
      ),
      deps.pool.query(
        `select rs.*, rd.actor_name, rd.actor_role, rd.decision, rd.comment as decision_comment, rd.created_at as decision_at
           from review_steps rs
           left join review_decisions rd on rd.step_id = rs.id
           join agents a on a.id = rs.agent_id and a.version = rs.agent_version
          where a.status in ('in_review', 'rejected')
          order by rs.agent_id, rs.seq, rd.created_at`,
      ),
    ]);

    const toolNameByKey = new Map<string, string>(toolRows.rows.map((row) => [row.key, row.name]));
    const modelNameByKey = new Map<string, string>(modelRows.rows.map((row) => [row.key, row.name]));
    const visibleRows = agentRows.rows.filter(row => accessAllowed(row,user) &&
      (row.status !== 'draft' || (user.role === 'developer' && row.created_by === user.id)));
    const views = visibleRows.map((row) => {
      const meta = TEMPLATE_META[row.template_key] ?? TEMPLATE_META.blank;
      const guards = {
        pii: Boolean(row.guards?.pii),
        inj: Boolean(row.guards?.inj),
        cite: Boolean(row.guards?.cite),
        human: Boolean(row.guards?.human),
        rate: Boolean(row.guards?.rate),
      };
      return {
        id: displayId(row),
        name: row.name,
        en: meta.en,
        cat: meta.cat,
        dept: row.department,
        owner: row.owner_name,
        deputy: row.deputy_name,
        ver: `v${row.version}`,
        tools: (row.tool_names ?? []).filter(Boolean),
        lv: row.risk_level,
        ic: meta.ic,
        c: meta.c,
        status: AGENT_STATUS[row.status] ?? row.status,
        runs: 0,
        aid: row.agent_id,
        rate: new Array(24).fill(0),
        created: epoch(row.submitted_at ?? row.created_at),
        _dbId: row.id,
        _publishedAt: epoch(row.published_at),
        _model: row.model_key,
        _scope: row.user_scope,
        _purpose: row.purpose,
        know: row.knowledge_names ?? [],
        guards,
        spec: {
          tpl: TEMPLATE_BACK[row.template_key] ?? 'blank',
          name: row.name,
          purpose: row.purpose,
          owner: row.owner_name,
          deputy: row.deputy_name,
          dept: row.department,
          scope: SCOPE_LABEL[row.user_scope] ?? SCOPE_LABEL.dept,
          model: modelNameByKey.get(row.model_key) ?? row.model_key,
          instr: row.instructions,
          rules: row.prohibitions,
          know: row.knowledge_names ?? [],
          tools: row.tool_names ?? [],
          guards,
          test: null,
        },
      };
    });
    const drafts = views.flatMap((view,i) => visibleRows[i].status === 'draft'
      ? [{ id: view._dbId, name: view.name, spec: view.spec, updatedAt: epoch(visibleRows[i].updated_at) }] : []);
    const agents = views.filter(view => view.status !== 'draft');
    const agentByUuid = new Map(agents.map((agent) => [agent._dbId, agent]));

    // 審査中/差し戻しのエージェントを S04 用の「新規登録」申請として組み立てる
    const reviewMap = new Map<string, { agent: (typeof agents)[number]; version: number; stages: Map<string, unknown[]> }>();
    for (const row of reviewRows.rows) {
      const agent = agentByUuid.get(row.agent_id);
      if (!agent) continue;
      let entry = reviewMap.get(row.agent_id);
      if (!entry) {
        entry = { agent, version: row.agent_version, stages: new Map() };
        reviewMap.set(row.agent_id, entry);
      }
      const list = entry.stages.get(row.step_key) ?? [];
      list.push(row);
      entry.stages.set(row.step_key, list);
    }

    const reviewRequests = [...reviewMap.values()].map(({ agent, version, stages }) => {
      const stageDefs = [
        ['auto_check', 'auto'],
        ['security', 'sec'],
        ['trial', 'pilot'],
        ['business', 'biz'],
        ['final', 'final'],
        ['publish', 'pub'],
      ] as const;
      const flow: Array<Record<string, unknown>> = [
        {
          k: 'submit',
          status: '承認',
          by: [],
          at: (agent.created as number) ?? Date.now(),
          done: (agent.created as number) ?? Date.now(),
          checks: [],
          comment: '',
        },
      ];
      for (const [stepKey, stageKey] of stageDefs) {
        const rows = stages.get(stepKey);
        if (!rows || rows.length === 0) continue;
        const first = rows[0] as {
          status: string;
          required_approvals: number;
          decided_at: string | null;
          started_at: string | null;
          comment: string | null;
        };
        const decisions = rows
          .filter((row) => (row as { decision: string | null }).decision !== null)
          .map((row) => {
            const value = row as {
              actor_role: string;
              decision: string;
              decision_comment: string;
              decision_at: string;
            };
            return {
              // 2名承認の画面判定のため、段階ではなく実際に判断した人のロールを返す。
              role: SAMPLE_ROLE[value.actor_role] ?? 'admin',
              at: epoch(value.decision_at) ?? Date.now(),
              cm: value.decision_comment ?? '',
              rej: value.decision === 'rejected',
              who: value.actor_role,
            };
          });
        const status =
          first.status === 'approved'
            ? '承認'
            : first.status === 'rejected'
              ? '差し戻し'
              : first.status === 'current'
                ? '進行中'
                : '待ち';
        flow.push({
          k: stageKey,
          status,
          by: decisions,
          at: epoch(first.started_at),
          done: epoch(first.decided_at),
          checks: new Array(CHECKLIST_SIZE[stageKey] ?? 4).fill(first.status === 'approved'),
          comment: first.comment ?? '',
          need: first.required_approvals,
          roles: first.required_approvals > 1 ? ['admin', 'sec'] : undefined,
          _dbKey: stepKey,
        });
      }
      const rejected = flow.find((stage) => stage.status === '差し戻し');
      return {
        id: `REV-${agent.id}`,
        type: '新規登録',
        agent: agent.id,
        title: `${agent.name} ${agent.ver}`,
        by: agent.owner,
        byRole: 'dev',
        lv: agent.lv,
        at: agent.created,
        status: rejected ? '差し戻し' : '審査中',
        purpose: agent._purpose,
        period: '登録後 常時',
        diff: [],
        add: [],
        checks: [false, false, false, false],
        approvals: [],
        need: 1,
        note: rejected?.comment ?? '',
        rev: version,
        spec: agent.spec,
        prev: null,
        flow,
        tl: [],
        auto: null,
        _dbId: agent._dbId,
        _kind: 'review',
      };
    });

    const usageRequests = usageRows.rows.map((row) => ({
      id: row.request_no,
      type: '利用申請',
      agent: row.agent_code ?? row.agent_name,
      title: `${row.agent_name} v${row.agent_version}`,
      by: row.requester_name,
      byRole: 'user',
      lv: row.risk_level,
      at: epoch(row.created_at),
      status: row.status === 'cancelled' ? (row.approver_id ? '取消済み' : '取り下げ済み') : REQUEST_STATUS[row.status] ?? row.status,
      _status: row.status,
      _mine: isRequester(row, user),
      _selfDecision: isSelfDecision(row, user),
      _canClaim: isRequester(row, user) && row.claim_state === 'ready',
      _claimState: row.claim_state,
      _periodStart: dateOnly(row.period_start),
      _periodEnd: dateOnly(row.period_end),
      purpose: row.purpose,
      period: `${dateOnly(row.period_start)} 〜 ${dateOnly(row.period_end)}`,
      diff: [],
      add: [],
      finding: null,
      checks: [false, false, false, false],
      approvals: row.approver_name ? [{ role: 'approver', at: epoch(row.decided_at), cm: row.comment ?? '' }] : [],
      need: 1,
      note: row.comment ?? '',
      to: row.department,
      until: dateOnly(row.period_end),
      _dbId: row.id,
      _kind: 'usage',
      _agentId: row.agent_id,
    }));

    const lendings = leaseRows.rows.map((row) => ({
      agent: row.agent_code ?? row.agent_name,
      to: row.department,
      until: dateOnly(row.expires_at),
      at: epoch(row.issued_at),
      _expiresAt: epoch(row.expires_at),
      status: row.status,
      _dbId: row.id,
      _agentId: row.agent_id,
      _mine: isRequester(row, user),
    }));

    const audit = auditRows.rows.map((row) => ({
      seq: Number(row.seq),
      at: epoch(row.at),
      actor: row.actor_name,
      action: ACTION_LABEL[row.action] ?? row.action,
      target: `${row.target_type} ${row.target_id}`,
      detail: typeof row.detail === 'object' ? JSON.stringify(row.detail) : String(row.detail ?? ''),
      prev: row.prev_hash,
      hash: row.hash,
      _raw: row.action,
    }));

    const notifs: Array<Record<string, unknown>> = [];
    for (const request of usageRequests.filter((row) => row.status === '審査中')) {
      notifs.push({
        id: `req-${request._dbId}`,
        sev: 'info',
        title: `利用申請が届きました：${request.title}`,
        sub: `${request.id} ・ 受払・承認`,
        route: 'lend',
        at: request.at,
        read: false,
      });
    }
    for (const review of reviewRequests) {
      const current = (review.flow as Array<{ status: string; k: string }>).find((stage) => stage.status === '進行中');
      if (!current) continue;
      notifs.push({
        id: `rev-${review._dbId}-${current.k}`,
        sev: 'warn',
        title: `審査の依頼：${review.title}`,
        sub: `${STEP_LABEL[current.k === 'sec' ? 'security' : current.k === 'pilot' ? 'trial' : current.k === 'biz' ? 'business' : current.k === 'final' ? 'final' : 'auto_check']} ・ 審査・最終承認`,
        route: 'flow',
        at: review.at,
        read: false,
      });
    }
    for (const agent of agents.filter((row) => row.status === '停止中')) {
      notifs.push({
        id: `kill-${agent._dbId}`,
        sev: 'critical',
        title: `停止中：${agent.name}`,
        sub: '緊急停止 ・ 再開の申請が必要です',
        route: 'kill',
        at: Date.now(),
        read: false,
      });
    }

    const resumes = (await pendingResumes(deps.pool, user)).flatMap(item => {
      const agent = agentByUuid.get(item.agentId);
      if (!agent || agent.status !== '停止中') return [];
      return [{
        id: 'RES-' + item.id, type: '再開申請', agent: agent.id, title: item.agentName + ' の再開',
        by: item.requestedBy, lv: agent.lv, at: epoch(item.createdAt), purpose: item.reason,
        period: '最終承認後', diff: [], add: [], finding: null, status: '審査中',
        checks: [false,false,false,false], need: agent.lv >= 4 ? 2 : 1,
        approvals: item.reviewedAt ? [{ role: 'approver', at: epoch(item.reviewedAt), cm: '' }] : [],
        note: '', _kind: 'resume', _dbId: item.id, _canDecide: item.canDecide,
      }];
    });
    return neutralizeMarkup({
      drafts,
      source: 'db',
      viewerId: user.id,
      generatedAt: new Date().toISOString(),
      agents,
      requests: [...reviewRequests, ...usageRequests, ...resumes],
      lendings,
      audit,
      notifs: notifs.slice(0, 30),
      toolNameByKey: Object.fromEntries(toolNameByKey),
    });
  });
}
