/**
 * オフラインサンプルV1.2 と実DB（Agent Hub API）を接続するブリッジ。
 *
 * - 画面の見た目・操作はサンプルのまま。データだけをDBの内容に差し替える。
 * - 参照: /api/sample/bootstrap（agents / requests / lendings / audit / notifs）
 * - 書込: 利用申請・承認/却下・段階審査・緊急停止・工房の新規提出
 * - ポリシー/実行監視/脆弱性調査/資産台帳はサンプルのデモデータのまま。
 *
 * サンプル本体（index.html）は改変せず、配信時にこのスクリプトを注入する。
 */
(function () {
  'use strict';

  var S = window.__S;
  var ACT = window.__ACT;
  var SHA = window.__SHA;
  if (!S || !ACT || !SHA) return;

  var PIN = '1234';
  var ROLE_LOGIN = {
    admin: 'admin',
    dev: 'developer',
    approver: 'approver',
    sec: 'security',
    audit: 'auditor',
    user: 'user',
  };
  var SCOPE_KEYS = {
    '責任部署の中だけ': 'dept',
    '本部内': 'hq',
    '全社（カタログ公開）': 'company',
  };
  var TEMPLATE_KEYS = { qa: 'qa', rep: 'report', inv: 'inspect', chk: 'check', blank: 'blank' };
  var STAGE_TO_STEP = { sec: 'security', pilot: 'trial', biz: 'business', final: 'final' };

  var sessionRole = null;
  var toolByKey = {};
  var knowledgeKeyByName = {};
  var modelKeyByName = {};

  function toastError(message) {
    try {
      var el = document.createElement('div');
      el.textContent = 'DB接続: ' + message;
      el.style.cssText =
        'position:fixed;right:16px;bottom:16px;z-index:99999;background:#dc2626;color:#fff;' +
        'padding:10px 14px;border-radius:8px;font-size:12px;box-shadow:0 8px 24px rgba(0,0,0,.35)';
      document.body.appendChild(el);
      setTimeout(function () {
        el.remove();
      }, 6000);
    } catch {
      /* noop */
    }
    console.warn('[db-bridge]', message);
  }

  function api(path, options) {
    var init = options || {};
    var headers = { 'content-type': 'application/json' };
    if (init.headers) {
      Object.keys(init.headers).forEach(function (key) {
        headers[key] = init.headers[key];
      });
    }
    return fetch(path, {
      method: init.method || 'GET',
      credentials: 'include',
      headers: headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = text;
        }
        if (!response.ok) {
          var message = data && data.error ? data.error.message : 'HTTP ' + response.status;
          throw new Error(message);
        }
        return data;
      });
    });
  }

  function login(role) {
    var loginId = ROLE_LOGIN[role] || 'admin';
    return api('/api/auth/login', { method: 'POST', body: { login: loginId, pin: PIN } }).then(function () {
      sessionRole = role;
    });
  }

  function ensure(role) {
    if (sessionRole === role) return Promise.resolve();
    return login(role || 'admin');
  }

  function refresh() {
    return api('/api/sample/bootstrap').then(function (data) {
      S.agents = data.agents;
      S.requests = data.requests;
      S.lendings = data.lendings;
      S.audit = buildAuditChain(data.audit);
      S.notifs = data.notifs;
      S.seqA = 1000;
      S.seqR = 2000;
      window.__DB = { source: data.source, generatedAt: data.generatedAt };
      // サンプル内部のrenderは非公開のため、hashchangeで再描画させる
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      console.info('[db-bridge] applied', data.agents.length, 'agents /', data.requests.length, 'requests');
    });
  }

  /** サンプル側の検証ロジック（SHA(JSON.stringify([seq,at,actor,action,target,detail,prev]))）に合わせて鎖を作り直す。 */
  function buildAuditChain(rows) {
    var chronological = rows.slice().reverse();
    var prev = '0'.repeat(64);
    return chronological.map(function (row, index) {
      var entry = {
        seq: index + 1,
        at: row.at,
        actor: row.actor,
        action: row.action,
        target: row.target,
        detail: row.detail,
        prev: prev,
      };
      entry.hash = SHA(JSON.stringify([entry.seq, entry.at, entry.actor, entry.action, entry.target, entry.detail, entry.prev]));
      prev = entry.hash;
      return entry;
    });
  }

  function loadMasters() {
    return api('/api/masters').then(function (masters) {
      masters.tools.forEach(function (tool) {
        toolByKey[tool.key] = tool;
      });
      masters.knowledge.forEach(function (item) {
        knowledgeKeyByName[item.name] = item.key;
      });
      masters.models.forEach(function (model) {
        modelKeyByName[model.name] = model.key;
      });
    });
  }

  function agentByDisplay(id) {
    return S.agents.filter(function (item) {
      return item.id === id;
    })[0];
  }

  function run(task) {
    Promise.resolve()
      .then(task)
      .catch(function (error) {
        toastError(error && error.message ? error.message : String(error));
        return refresh().catch(function () {
          /* noop */
        });
      });
  }

  function parsePeriod(text) {
    var match = String(text || '').match(/(\d{4}-\d{2}-\d{2})\s*[〜~-]\s*(\d{4}-\d{2}-\d{2})/);
    if (match) return { start: match[1], end: match[2] };
    var today = new Date();
    var end = new Date(today.getTime() + 30 * 86400000);
    var pad = function (n) {
      return String(n).padStart(2, '0');
    };
    var fmt = function (d) {
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    };
    return { start: fmt(today), end: fmt(end) };
  }

  function buildAgentPayload(wizard) {
    if (!wizard) return null;
    var name = String(wizard.name || '').trim();
    var purpose = String(wizard.purpose || '').trim();
    var owner = String(wizard.owner || '').trim();
    var deputy = String(wizard.deputy || '').trim();
    var instructions = String(wizard.instr || '').trim();
    if (!name || purpose.length < 10 || !owner || !deputy || instructions.length < 20) return null;
    var tools = (wizard.tools || [])
      .map(function (name) {
        var found = Object.keys(toolByKey).filter(function (key) {
          return toolByKey[key].name === name;
        })[0];
        return found;
      })
      .filter(Boolean);
    var knowledge = (wizard.know || []).map(function (name) {
      return knowledgeKeyByName[name];
    }).filter(Boolean);
    return {
      name: name,
      purpose: purpose,
      templateKey: TEMPLATE_KEYS[wizard.tpl] || 'blank',
      department: wizard.dept,
      ownerName: owner,
      deputyName: deputy,
      userScope: SCOPE_KEYS[wizard.scope] || 'dept',
      modelKey: modelKeyByName[wizard.model] || 'std',
      instructions: instructions,
      prohibitions: String(wizard.rules || ''),
      tools: tools,
      knowledge: knowledge,
      guards: {
        pii: !!(wizard.guards && wizard.guards.pii),
        inj: !!(wizard.guards && wizard.guards.inj),
        cite: !!(wizard.guards && wizard.guards.cite),
        human: !!(wizard.guards && wizard.guards.human),
        rate: true,
      },
    };
  }

  /* ---------- データ参照 ---------- */
  function boot() {
    login(S.role || 'admin')
      .then(loadMasters)
      .then(refresh)
      .catch(function (error) {
        toastError(error && error.message ? error.message : String(error));
      });
  }

  /* ---------- ロール切替 ---------- */
  ['switchRole', 'pickRole'].forEach(function (name) {
    var original = ACT[name];
    if (typeof original !== 'function') return;
    ACT[name] = function () {
      var result = original.apply(this, arguments);
      run(function () {
        return ensure(S.role);
      });
      return result;
    };
  });
  var roleSelect = document.getElementById('role');
  if (roleSelect) {
    roleSelect.addEventListener('change', function () {
      run(function () {
        return ensure(S.role);
      });
    });
  }

  /* ---------- 利用申請（カタログ） ---------- */
  var originalRequestUse = ACT.requestUse;
  ACT.requestUse = function (element) {
    var displayId = element.getAttribute('data-id');
    var agent = agentByDisplay(displayId);
    var purposeEl = document.getElementById('u-purpose');
    var toEl = document.getElementById('u-to');
    var periodEl = document.getElementById('u-period');
    var purpose = purposeEl ? purposeEl.value.trim() : '';
    var to = toEl ? toEl.value : '';
    var period = periodEl ? periodEl.value : '';
    var result = originalRequestUse.apply(this, arguments);
    if (!agent || !purpose) return result;
    run(function () {
      var range = parsePeriod(period);
      return ensure(S.role)
        .then(function () {
          return api('/api/usage-requests', {
            method: 'POST',
            body: {
              agentId: agent._dbId,
              purpose: purpose,
              department: to,
              periodStart: range.start,
              periodEnd: range.end,
            },
          });
        })
        .then(refresh);
    });
    return result;
  };

  /* ---------- 受払の承認/却下 ---------- */
  function selectedRequest() {
    return S.requests.filter(function (item) {
      return item.id === S.ui.reqSel;
    })[0];
  }
  var originalApprove = ACT.approve;
  ACT.approve = function () {
    var request = selectedRequest();
    var result = originalApprove.apply(this, arguments);
    if (!request || request._kind !== 'usage') return result;
    run(function () {
      return ensure(S.role)
        .then(function () {
          return api('/api/usage-requests/' + request._dbId + '/decision', {
            method: 'POST',
            body: { decision: 'approved', comment: '' },
          });
        })
        .then(refresh);
    });
    return result;
  };
  var originalReject = ACT.reject;
  ACT.reject = function () {
    var request = selectedRequest();
    var noteEl = document.getElementById('rej-note');
    var note = noteEl ? noteEl.value.trim() : '';
    var result = originalReject.apply(this, arguments);
    if (!request || request._kind !== 'usage' || !note) return result;
    run(function () {
      return ensure(S.role)
        .then(function () {
          return api('/api/usage-requests/' + request._dbId + '/decision', {
            method: 'POST',
            body: { decision: 'rejected', comment: note },
          });
        })
        .then(refresh);
    });
    return result;
  };

  /* ---------- 段階審査（S04） ---------- */
  function selectedFlow() {
    return S.requests.filter(function (item) {
      return item.id === S.ui.flowSel;
    })[0];
  }
  function currentStage(request) {
    if (!request || !request.flow) return null;
    return request.flow.filter(function (stage) {
      return stage.status === '進行中' || stage.status === '実行中';
    })[0];
  }
  function decideReview(decision) {
    var request = selectedFlow();
    var stage = currentStage(request);
    var comment = String(S.ui.stCm || '').trim();
    if (!request || request._kind !== 'review' || !stage) return null;
    var stepKey = STAGE_TO_STEP[stage.k];
    if (!stepKey) return null;
    return {
      request: request,
      stepKey: stepKey,
      comment: comment,
      decision: decision,
    };
  }
  var originalStApprove = ACT.stApprove;
  ACT.stApprove = function () {
    var payload = decideReview('approved');
    var result = originalStApprove.apply(this, arguments);
    if (!payload) return result;
    run(function () {
      return ensure(S.role)
        .then(function () {
          return api('/api/agents/' + payload.request._dbId + '/reviews/' + payload.stepKey + '/decision', {
            method: 'POST',
            body: { decision: 'approved', comment: payload.comment },
          });
        })
        .then(refresh);
    });
    return result;
  };
  var originalStReject = ACT.stReject;
  ACT.stReject = function () {
    var payload = decideReview('rejected');
    var result = originalStReject.apply(this, arguments);
    if (!payload || !payload.comment) return result;
    run(function () {
      return ensure(S.role)
        .then(function () {
          return api('/api/agents/' + payload.request._dbId + '/reviews/' + payload.stepKey + '/decision', {
            method: 'POST',
            body: { decision: 'rejected', comment: payload.comment },
          });
        })
        .then(refresh);
    });
    return result;
  };

  /* ---------- 緊急停止（S09） ---------- */
  var originalKill = ACT.doKill;
  ACT.doKill = function () {
    var reasonEl = document.getElementById('kreason');
    var reason = reasonEl ? reasonEl.value.trim() : '';
    var scope = S.ui.killScope;
    var agent = agentByDisplay(S.ui.killSel) || S.agents[0];
    var result = originalKill.apply(this, arguments);
    if (!reason || !agent || !agent._dbId || scope === 'all') return result;
    run(function () {
      return ensure(S.role)
        .then(function () {
          return api('/api/agents/' + agent._dbId + '/suspend', {
            method: 'POST',
            body: { scope: 'agent', reason: reason },
          });
        })
        .then(refresh);
    });
    return result;
  };

  /* ---------- 工房の提出 ---------- */
  var originalSubmit = ACT.wzSubmit;
  ACT.wzSubmit = function () {
    var wizard = S.ui.wz;
    var payload = buildAgentPayload(wizard);
    var editing = wizard && wizard.editing;
    var beforeAgents = S.agents.length;
    var beforeRequests = S.requests.length;
    var result = originalSubmit.apply(this, arguments);
    if (!payload || editing) return result;
    var added = S.agents.length > beforeAgents || S.requests.length > beforeRequests;
    if (!added) return result;
    run(function () {
      return ensure(S.role)
        .then(function () {
          return api('/api/agents', { method: 'POST', body: payload });
        })
        .then(function (created) {
          return api('/api/agents/' + created.id + '/submit', { method: 'POST', body: {} });
        })
        .then(refresh);
    });
    return result;
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
