/**
 * オフラインサンプルV1.2 と実DB（Agent Hub API）を接続するブリッジ。
 *
 * - 原本の操作を維持し、カタログと受払はDBの公開情報・期限・権限に合わせる。
 * - 参照: /api/sample/bootstrap（agents / requests / lendings / audit / notifs）
 * - 書込: 利用申請・承認/却下・返却・段階審査・緊急停止・再開・工房の提出/再提出
 * - 取り下げはDBで未対応のため、模擬操作を無効にする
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
  /**
   * 'demo'（ステージング: ロールごとにデモPINで自動ログイン）または
   * 'production'（本番: コンソールでログインしたアカウントを使い、ロールは固定）。
   * API の /api/auth/demo-users の demo で判定する。
   */
  var MODE = 'unknown';
  var sessionUser = null;
  var SAMPLE_ROLE_OF = { admin: 'admin', developer: 'dev', approver: 'approver', security: 'sec', auditor: 'audit', user: 'user' };
  var LOGIN_PAGE = '/console/login?return=main';
  var queue = Promise.resolve();
  var AUDIT_ROLE = { admin: true, sec: true, audit: true };
  var toolByKey = {};
  var knowledgeKeyByName = {};
  var modelKeyByName = {};

  function toastError(message, sticky) {
    try {
      var el = document.createElement('div');
      el.textContent = 'DB接続: ' + message;
      el.style.cssText =
        'position:fixed;right:16px;bottom:16px;z-index:99999;background:#dc2626;color:#fff;' +
        'padding:10px 14px;border-radius:8px;font-size:12px;box-shadow:0 8px 24px rgba(0,0,0,.35)';
      document.body.appendChild(el);
      if (sticky) {
        el.title = 'クリックで閉じる';
        el.onclick = function () {
          el.remove();
        };
      } else {
        setTimeout(function () {
          el.remove();
        }, 6000);
      }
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
    }).then(
      function (response) {
        return response.text().then(function (text) {
          var data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = text;
          }
          if (isUnreachable(response.status, data)) {
            noteOutage();
          } else {
            noteReachable();
          }
          if (response.status === 401 && MODE === 'production') goToLogin();
          if (!response.ok) {
            var message = data && data.error ? data.error.message : 'HTTP ' + response.status;
            var failure = new Error(message);
            failure.status = response.status;
            failure.code = data && data.error ? data.error.code : undefined;
            failure.unreachable = isUnreachable(response.status, data);
            throw failure;
          }
          return data;
        });
      },
      function (error) {
        // 通信そのものが失敗した（ネットワーク断・接続拒否など）。
        noteOutage();
        var failure = new Error('サーバーに接続できません（' + (error && error.message ? error.message : 'network error') + '）');
        failure.unreachable = true;
        throw failure;
      },
    );
  }

  /* ---------- サーバー停止中の案内 ---------- */
  /**
   * APIに届かない間（PCやAPIの停止・Tunnel切断）は画面上部に案内を出し、定期的に確認して復旧したら自動で再開する。
   * 確認の間隔は既定30秒。E2E などで短くする場合だけ window.__DB_BRIDGE_RETRY_MS を使う（下限1秒）。
   */
  var OUTAGE_TEXT = '現在、サーバーが停止しています。復旧すると自動で再開します。しばらくしてから再読み込みしてください。';
  var OUTAGE_ID = 'db-bridge-outage';
  var outage = false;
  var probeTimer = null;
  var initialized = false;
  var starting = false;

  function retryInterval() {
    var custom = Number(window.__DB_BRIDGE_RETRY_MS);
    return custom > 0 ? Math.max(1000, custom) : 30000;
  }

  /** 中継（Worker・配信サーバ）が「APIに届かない」と返した、または中継の失敗とみなせる応答か。 */
  function isUnreachable(status, data) {
    if (data && typeof data === 'object' && data.error && data.error.code === 'UPSTREAM') return true;
    return status === 502 || status === 503 || status === 504 || status === 530;
  }

  function showOutageBanner() {
    if (document.getElementById(OUTAGE_ID) || !document.body) return;
    var banner = document.createElement('div');
    banner.id = OUTAGE_ID;
    banner.setAttribute('role', 'alert');
    banner.setAttribute('aria-live', 'assertive');
    banner.textContent = OUTAGE_TEXT;
    banner.style.cssText =
      'position:fixed;top:0;left:0;right:0;z-index:99998;margin:0;padding:8px 16px;' +
      'background:#fef3c7;color:#78350f;border-bottom:1px solid #f59e0b;' +
      'font-size:13px;line-height:1.5;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.15)';
    document.body.appendChild(banner);
  }

  function hideOutageBanner() {
    var banner = document.getElementById(OUTAGE_ID);
    if (banner) banner.remove();
  }

  function noteOutage() {
    outage = true;
    showOutageBanner();
    scheduleProbe();
  }

  function noteReachable() {
    if (!outage) return;
    outage = false;
    hideOutageBanner();
    if (probeTimer) {
      clearTimeout(probeTimer);
      probeTimer = null;
    }
    resumeAfterOutage();
  }

  /** 停止中だけ、1回ずつ間隔をあけて確認する（同時に複数の確認を走らせない）。 */
  function scheduleProbe() {
    if (probeTimer) return;
    probeTimer = setTimeout(function () {
      probeTimer = null;
      if (!outage) return;
      // 結果は api() が noteOutage / noteReachable に反映する（停止中なら次の確認を予約する）。
      api('/api/health').catch(function () {
        /* noop */
      });
    }, retryInterval());
  }

  /** 復旧したら、止まっていた初期化をやり直すか、表示中のデータを読み直す。 */
  function resumeAfterOutage() {
    if (starting) return;
    if (!initialized || MODE === 'unknown' || (MODE === 'production' && !sessionUser)) {
      start();
      return;
    }
    run(refresh);
  }

  function login(role) {
    var loginId = ROLE_LOGIN[role] || 'admin';
    return api('/api/auth/login', { method: 'POST', body: { login: loginId, pin: PIN } }).then(function (data) {
      sessionUser = data.user;
      sessionRole = role;
    });
  }

  function ensure(role) {
    if (MODE === 'unknown') return Promise.reject(new Error('サーバーの状態を確認中です。しばらくしてから操作してください'));
    if (sessionRole === role) return Promise.resolve();
    if (MODE === 'production') {
      // 本番ではデモPINを使わない。ロールの切替はログインし直してもらう。
      return Promise.reject(new Error('ロールを切り替えるにはログインし直してください'));
    }
    return login(role || 'admin');
  }

  function goToLogin() {
    if (location.pathname !== '/' && location.pathname !== '/index.html') return;
    location.assign(LOGIN_PAGE);
  }

  /** 画面のロール表示を、ログイン中のアカウントのロールに合わせる（サンプル側の切替処理は通さない）。 */
  function showSessionRole(role) {
    S.role = role;
    var select = document.getElementById('role');
    if (select) select.value = role;
    var avatar = document.getElementById('av');
    if (avatar && sessionUser) avatar.textContent = String(sessionUser.name || '').slice(0, 1);
  }

  /** 本番で別のロールが選ばれたとき: 確認のうえログアウトし、ログイン画面へ移る。 */
  function switchAccount() {
    var wanted = S.role;
    showSessionRole(sessionRole);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    if (wanted === sessionRole) return;
    var ok = window.confirm('ロールを切り替えるには、いったんログアウトしてログインし直します。よろしいですか？');
    if (!ok) return;
    api('/api/auth/logout', { method: 'POST', body: {} })
      .catch(function () {
        /* ログアウト済みでもログイン画面へ移る */
      })
      .then(function () {
        location.assign(LOGIN_PAGE);
      });
  }

  function refresh(beforeRender) {
    return api('/api/sample/bootstrap').then(function (data) {
      var draftOwner = sessionUser?.role === 'developer' && sessionUser.id === data.viewerId ? sessionUser.id : null;
      S.drafts = draftOwner ? data.drafts || [] : [];
      var clearDraft = S.draftsViewer !== draftOwner && S.ui.wz.savedDraftId && !S.ui.wz.submitted;
      S.draftsViewer = draftOwner;
      if (clearDraft) ACT.wzReset();
      S.catalogDepartment = sessionUser ? sessionUser.department : '';
      S.usageViewer = sessionUser && sessionUser.id === data.viewerId ? SAMPLE_ROLE_OF[sessionUser.role] : null;
      S.agents = data.agents;
      S.requests = data.requests;
      S.lendings = data.lendings;
      S.audit = buildAuditChain(data.audit);
      S.notifs = data.notifs;
      S.seqA = 1000;
      S.seqR = 2000;
      alignScreenState();
      if (typeof beforeRender === 'function') beforeRender();
      window.__DB = { source: data.source, generatedAt: data.generatedAt };
      // サンプル内部のrenderは非公開のため、hashchangeで再描画させる
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      console.info('[db-bridge] applied', data.agents.length, 'agents /', data.requests.length, 'requests');
    });
  }

  function agentExists(id) {
    return S.agents.some(function (agent) {
      return agent.id === id;
    });
  }

  /** デモデータを前提にした画面の状態を、DBに存在するエージェントに合わせる。 */
  function alignScreenState() {
    // 緊急停止の選択がDBに無いエージェント（既定のSEC-03など）だと、操作欄が空になる。
    if (!agentExists(S.ui.killSel)) {
      var first = S.agents.filter(function (agent) {
        return agent.status === '稼働中';
      })[0] || S.agents[0];
      S.ui.killSel = first ? first.id : null;
    }
    // 実行監視の記録から、DBに無いエージェント（デモデータ）の分を除く。
    if (Array.isArray(S.events)) {
      S.events = S.events.filter(function (event) {
        return agentExists(event.agent);
      });
    }
    if (S.ui.monAgent && !agentExists(S.ui.monAgent)) S.ui.monAgent = '';
  }

  /**
   * サンプル本体のタイマーは、画面を離れた後も #vres / #simbar を書き換える。
   * 要素が無いと例外で処理が中断するため、画面外に予備の要素を置く（画面上の要素が優先される）。
   */
  function installFallbackTargets() {
    if (document.getElementById('db-bridge-fallback')) return;
    var holder = document.createElement('div');
    holder.id = 'db-bridge-fallback';
    holder.hidden = true;
    holder.setAttribute('aria-hidden', 'true');
    holder.innerHTML = '<div id="vres"></div><div id="simbar"></div><span id="ktimer"></span><div id="trace"></div>';
    document.body.appendChild(holder);
  }

  /**
   * 本番の表示（2026-12-04 承認の方針「デモ部分を隠す」）。
   * - DBに無い4画面（権限・ポリシー／実行監視／脆弱性一斉調査／資産台帳・設定）をメニューから外す
   * - 計測していない値（本日の実行・関所の実行数・緊急の脆弱性・実行回数・実行の推移・関所の稼働表示）を出さない
   * - 自動解説デモ、異常・改ざんのシミュレーションを出さない
   */
  var DEMO_ROUTES = { policy: true, monitor: true, scan: true, assets: true };
  var DEMO_ROUTE_FALLBACK = { monitor: 'catalog' };

  var PRODUCTION_CSS = [
    '[data-tour-open]{display:none!important}',
    '#nav .ni[data-r="policy"],#nav .ni[data-r="monitor"],#nav .ni[data-r="scan"],#nav .ni[data-r="assets"]{display:none!important}',
    '#nav .ng:has(+ .ni[data-r="scan"]){display:none!important}',
    '.sfoot{display:none!important}',
    '#sres [data-r="assets"]{display:none!important}',
    'body[data-db-route="dash"] #view .g.g6{grid-template-columns:repeat(4,minmax(0,1fr))}',
    'body[data-db-route="dash"] #view .g.g6>.kpi:nth-child(4),body[data-db-route="dash"] #view .g.g6>.kpi:nth-child(5){display:none!important}',
    'body[data-db-route="dash"] #view .row.mt:has(#chart){display:none!important}',
    '#scanmini,#view .ch:has(+ #scanmini){display:none!important}',
    '#view [data-act="withdraw"]{display:none!important}',
    '#view .ft>span:has(use[href="#i-log"]){display:none!important}',
    'body[data-db-route="kill"] #view table.tb tr>:nth-child(3),body[data-db-route="kill"] #view table.tb tr>:nth-child(4){display:none!important}',
    '[data-act="simAnom"],[data-act="tamper"],[data-act="untamper"]{display:none!important}',
  ].join('\n');

  function currentRoute() {
    var match = location.hash.match(/#\/(\w+)/);
    return match ? match[1] : 'dash';
  }

  /** デモの画面へ直接移動された場合はダッシュボードへ戻す。 */
  function guardRoute() {
    var route = currentRoute();
    if (DEMO_ROUTES[route]) {
      location.replace('#/' + (DEMO_ROUTE_FALLBACK[route] || 'dash'));
      return;
    }
    document.body.setAttribute('data-db-route', route);
  }

  /** デモの画面に向けた通知（計測していない拒否・調査など）を出さない。 */
  function pruneDemoNotifications() {
    if (!Array.isArray(S.notifs)) return;
    var kept = S.notifs.filter(function (item) {
      return !DEMO_ROUTES[item.route];
    });
    if (kept.length === S.notifs.length) return;
    S.notifs = kept;
    var badge = document.getElementById('bellc');
    if (badge) {
      var unread = kept.filter(function (item) {
        return !item.read;
      }).length;
      badge.textContent = unread;
      badge.style.display = unread ? '' : 'none';
    }
    var alerts = document.getElementById('alerts');
    if (alerts && currentRoute() === 'dash') window.dispatchEvent(new HashChangeEvent('hashchange'));
  }

  /** 最初の案内画面（サンプルの紹介文）を本番向けの文章にする。表示している7画面の機能だけを紹介する。 */
  var WELCOME_FEATURES = [
    ['catalog', 'カタログで公開中のエージェントを探し、利用を申請'],
    ['factory', '工房でエージェントを作成し、テストして提出'],
    ['steps', '自動チェック・段階審査・最終承認を経て公開'],
    ['swap', '利用申請の承認と、期限付きの鍵の発行・返却'],
    ['stop', '異常時は1体・同じ版・全体の単位で緊急停止'],
    ['link', '監査ログをハッシュの鎖で記録し、改ざんを検知'],
  ];

  function iconHtml(name) {
    return '<svg class="ic"><use href="#i-' + name + '"/></svg>';
  }

  function rewriteWelcome() {
    var dialog = document.querySelector('#modal .modal.wel');
    if (!dialog) return;
    if (dialog.getAttribute('data-db-welcome') !== 'done') {
      dialog.setAttribute('data-db-welcome', 'done');
      var hero = dialog.querySelector('.hero');
      if (hero) {
        var tag = hero.querySelector('span.small');
        if (tag) tag.textContent = 'AGENT HUB';
        var lead = hero.querySelector('p');
        if (lead) {
          lead.textContent =
            'AIエージェントの作成・審査・公開・利用申請・停止・記録を、1つの基盤でまとめて管理します。';
        }
        // 関所（ゲートウェイ）の図は、未実装の機能を示すため表示しない。
        var figure = hero.querySelector(':scope > svg');
        if (figure) figure.remove();
      }
      var features = dialog.querySelector('.body .g.g2');
      if (features) {
        features.innerHTML = WELCOME_FEATURES.map(function (item) {
          return '<div>' + iconHtml(item[0]) + ' ' + item[1] + '</div>';
        }).join('');
      }
      var label = dialog.querySelector('.body .fl');
      if (label) label.textContent = '利用するロールを選んでください（右上からいつでも切り替えられます）';
      var note = dialog.querySelector('.body .note span');
      if (note) {
        note.textContent =
          '操作の結果はデータベースに保存され、すべての操作が監査ログに記録されます。ロールごとに、表示と実行できる操作が異なります。';
      }
      var start = dialog.querySelector('[data-act="startApp"]');
      if (start && start.firstChild && start.firstChild.nodeType === 3) start.firstChild.textContent = '利用を開始する';
    }
    // 本番: ロールの選択欄の代わりに、ログイン中のアカウントを示す（ログイン情報の取得後にも呼ばれる）。
    if (MODE === 'production' && sessionUser) {
      var roles = dialog.querySelector('.body .rolegrid');
      if (roles && roles.style.display !== 'none') roles.style.display = 'none';
      var account = dialog.querySelector('.body .fl');
      var text = 'ログイン中のアカウント：' + sessionUser.name + '（ロールの切り替えはログインし直します）';
      // 監視中の要素を書き換えるため、同じ内容なら書き換えない（監視の繰り返しを防ぐ）。
      if (account && account.textContent !== text) account.textContent = text;
    }
  }

  /** 開始時のお知らせ（「体験できます」）を本番向けの文にする。 */
  function rewriteToasts() {
    var toasts = document.querySelectorAll('#toasts .toast span');
    for (var index = 0; index < toasts.length; index += 1) {
      if (toasts[index].textContent === 'ようこそ。左のメニューから各画面を体験できます') {
        toasts[index].textContent = '左のメニューから各画面を利用できます';
      }
    }
  }

  function watchSampleText() {
    var modalRoot = document.getElementById('modal');
    if (modalRoot) new MutationObserver(rewriteWelcome).observe(modalRoot, { childList: true, subtree: true });
    var toastRoot = document.getElementById('toasts');
    if (toastRoot) new MutationObserver(rewriteToasts).observe(toastRoot, { childList: true, subtree: true });
    rewriteWelcome();
    rewriteToasts();
  }

  /** タブのアイコン。サンプル原本には指定がないため、ここで設定する（ブラウザ既定のアイコンを使わない）。 */
  function setTabIcon() {
    if (document.querySelector('link[rel="icon"][data-db-bridge]')) return;
    var link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    link.href = '/favicon.svg';
    link.setAttribute('data-db-bridge', '');
    document.head.appendChild(link);
  }

  function applyProductionView() {
    setTabIcon();
    watchSampleText();
    // サンプルは選択変更でも #view を丸ごと描き直す。
    new MutationObserver(renderStopState).observe(document.getElementById('view'), { childList: true });
    renderStopState();
    new MutationObserver(renderWriteState).observe(document.getElementById('view'), { childList: true });
    renderWriteState();
    if (!document.getElementById('db-bridge-style')) {
      var style = document.createElement('style');
      style.id = 'db-bridge-style';
      style.textContent = PRODUCTION_CSS;
      document.head.appendChild(style);
    }
    window.addEventListener('hashchange', guardRoute);
    guardRoute();
    setInterval(pruneDemoNotifications, 1000);
    var originalGo = ACT.go;
    if (typeof originalGo === 'function') {
      ACT.go = function (element) {
        var target = element && element.getAttribute('data-r');
        if (target && DEMO_ROUTES[target]) {
          location.hash = '#/' + (DEMO_ROUTE_FALLBACK[target] || 'dash');
          return undefined;
        }
        return originalGo.apply(this, arguments);
      };
    }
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
      S.catalogMasters = masters;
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

  /** 書込とロール切替は順番に実行する（セッションCookieの取り違えを防ぐ）。 */
  function run(task) {
    var actingRole = S.role;
    queue = queue
      .then(function () {
        return ensure(actingRole);
      })
      .then(task)
      .catch(function (error) {
        // 失敗時は案内を残し、最新の状態を取得する。
        toastError('反映できませんでした: ' + (error && error.message ? error.message : String(error)), true);
        if (MODE === 'production') {
          // 本番ではデモPINで入り直せないため、ログイン中のアカウントを取り直す（未ログインならログイン画面へ）。
          return api('/api/auth/me')
            .then(function (data) {
              sessionUser = data.user;
              sessionRole = SAMPLE_ROLE_OF[data.user.role] || 'user';
              showSessionRole(sessionRole);
              return refresh();
            })
            .catch(function () {
              /* 401 は api() がログイン画面へ移す */
            });
        }
        sessionRole = null;
        return refresh().catch(function () {
          /* noop */
        });
      });
    return queue;
  }

  function parsePeriod(text) {
    if (text === 'custom') return { start: fieldValue('u-start'), end: fieldValue('u-end') };
    var now = Date.now() + 9 * 3600000;
    return {
      start: new Date(now).toISOString().slice(0, 10),
      end: new Date(now + 30 * 86400000).toISOString().slice(0, 10),
    };
  }

  /** まとめ取得APIがタグ対策で行う置換と同じもの。 */
  function neutralize(text) {
    return String(text || '')
      .replace(/</g, '＜')
      .replace(/>/g, '＞')
      .replace(/"/g, '”')
      .replace(/'/g, '’');
  }

  /** 表示用の文字がDBへ書き戻らないよう、編集していない行はDBの原文を使う。 */
  function restoreText(edited, original) {
    var originals = {};
    String(original || '')
      .split('\n')
      .forEach(function (line) {
        originals[neutralize(line).trim()] = line.trim();
      });
    return String(edited || '')
      .split('\n')
      .map(function (line) {
        var key = line.trim();
        return Object.prototype.hasOwnProperty.call(originals, key) ? originals[key] : line;
      })
      .join('\n');
  }

  function restoreOriginalText(payload, agent) {
    ['name', 'purpose', 'department', 'ownerName', 'deputyName', 'instructions', 'prohibitions'].forEach(function (key) {
      payload[key] = restoreText(payload[key], agent[key]);
    });
    return payload;
  }

  function buildAgentPayload(wizard) {
    if (!wizard) return null;
    // 入力の妥当性はAPIが判定する（ここで黙って捨てると、画面だけ成功に見える）。
    var name = String(wizard.name || '').trim();
    var purpose = String(wizard.purpose || '').trim();
    var owner = String(wizard.owner || '').trim();
    var deputy = String(wizard.deputy || '').trim();
    var instructions = String(wizard.instr || '').trim();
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
  /** モードを判定する。判定できないまま demo として動くと、本番でデモPINのログインを試してしまうため止める。 */
  function detectMode(attempt) {
    var tries = attempt || 1;
    return api('/api/auth/demo-users')
      .then(function (data) {
        if (!data || typeof data.demo !== 'boolean') {
          MODE = 'unknown';
          throw new Error('認証モードを確認できません');
        }
        MODE = data.demo ? 'demo' : 'production';
      })
      .catch(function (error) {
        // 起動時の判定に失敗した 5xx は、中継の失敗でなくてもAPIを使えない状態として案内する。
        if (error && error.status >= 500) noteOutage();
        if (tries >= 3) {
          MODE = 'unknown';
          // 停止中の案内（画面上部）を出している場合は、同じ内容のエラー表示を重ねない。
          if (!outage) {
            toastError('サーバーに接続できません。時間をおいて再読み込みしてください（' + (error && error.message ? error.message : 'error') + '）', true);
          }
          throw error;
        }
        return new Promise(function (resolve) {
          setTimeout(resolve, 1000 * tries);
        }).then(function () {
          return detectMode(tries + 1);
        });
      });
  }

  function loadAll() {
    return loadMasters()
      .then(refresh)
      .then(function () {
        initialized = true;
      });
  }

  /** 画面の一度きりの準備（復旧後のやり直しでは呼ばない）。 */
  function boot() {
    applyProductionView();
    installFallbackTargets();
    window.addEventListener('online', function () {
      if (outage) {
        api('/api/health').catch(function () {
          /* noop */
        });
      }
    });
    start();
  }

  /** モード判定 → ログイン情報 → マスタとデータの読込。サーバー停止から復旧したときにも呼ぶ。 */
  function start() {
    starting = true;
    return detectMode()
      .then(
        function () {
          if (MODE === 'demo') {
            run(loadAll);
            return undefined;
          }
          return api('/api/auth/me').then(
            function (data) {
              sessionUser = data.user;
              sessionRole = SAMPLE_ROLE_OF[data.user.role] || 'user';
              showSessionRole(sessionRole);
              rewriteWelcome();
              run(loadAll);
            },
            function (error) {
              // サーバー停止中はログイン画面へ移らず、復旧を待つ（案内は表示済み）。
              if (error && error.unreachable) return;
              goToLogin();
            },
          );
        },
        function () {
          /* 判定できない間は何もしない（停止中の案内、またはエラー表示で再読み込みを案内） */
        },
      )
      .then(function () {
        starting = false;
      });
  }

  /** 参照できる範囲はロールで違うため、切替のたびに読み直す。 */
  function syncRole() {
    if (S.role === sessionRole) return;
    if (MODE === 'unknown') return;
    if (MODE === 'production') {
      switchAccount();
      return;
    }
    run(refresh);
  }

  /* ---------- ロール切替 ---------- */
  ['switchRole', 'pickRole'].forEach(function (name) {
    var original = ACT[name];
    if (typeof original !== 'function') return;
    ACT[name] = function () {
      var result = original.apply(this, arguments);
      syncRole();
      return result;
    };
  });
  var roleSelect = document.getElementById('role');
  if (roleSelect) {
    roleSelect.addEventListener('change', syncRole);
  }

  // DB操作は原本の模擬承認・架空の採番を通さない。確認中の再描画でも連打を防ぐ。
  var pendingWrite = false;
  var writeActions = ['wzSubmit', 'wzPrev', 'stApprove', 'stReject', 'approve', 'reject', 'requestUse', 'returnLend',
    'claimUsage', 'withdrawUsage', 'wzSaveDraft', 'wzOpenDraft', 'wzNewDraft', 'wzNext'];

  function usageDenied(request) {
    return request && request._kind === 'usage' &&
      (request._mine !== false || request._selfDecision || request._status !== 'pending' || S.role !== S.usageViewer ||
        !(S.role === 'admin' || (S.role === 'approver' && request.lv < 2)));
  }

  function renderWriteState() {
    ['exportCsv', 'exportJson'].forEach(function (name) {
      var b = document.querySelector('#view [data-act="' + name + '"]');
      if (b) {
        b.disabled = !AUDIT_ROLE[S.role];
        b.title = '画面の絞り込みにかかわらず監査ログを全件出力します';
        b.setAttribute('aria-label', name === 'exportCsv' ? '全件CSV出力' : '全件JSON出力');
      }
    });
    var picked = selectedRequest();
    var denied = usageDenied(picked) || (picked && picked._kind === 'resume' && !picked._canDecide);
    writeActions.forEach(function (name) {
      document.querySelectorAll('#view [data-act="' + name + '"]').forEach(function (button) {
        var forbidden = denied && (name === 'approve' || name === 'reject');
        if (pendingWrite || forbidden) {
          if (!button.disabled) button.dataset.dbLocked = '1';
          button.disabled = true;
          if (forbidden) button.title = 'この利用申請を判断する権限がありません';
        } else if (button.dataset.dbLocked) {
          delete button.dataset.dbLocked;
          button.disabled = false;
        }
      });
    });
    if (S.ui.wz && S.ui.wz.submitted) {
      var submit = document.querySelector('#view [data-act="wzSubmit"]');
      if (submit) submit.disabled = true;
    }
    var note = document.querySelector('#view .wzdone .small');
    if (note) note.textContent = '自動チェックが完了しました。審査の進み具合を確認できます。';
  }

  function confirmed(message) {
    var notification = document.createElement('div');
    notification.className = 'toast';
    notification.setAttribute('role', 'status');
    notification.textContent = message;
    document.getElementById('toasts').appendChild(notification);
    setTimeout(function () { notification.remove(); }, 4500);
  }

  function writeOnce(task) {
    if (pendingWrite) return;
    pendingWrite = true;
    renderWriteState();
    run(task).finally(function () {
      pendingWrite = false;
      renderWriteState();
    });
  }

  function reloadConfirmed(message) {
    confirmed(message);
    return refresh().catch(function () {
      toastError('処理は完了しましたが一覧を更新できません。再読み込みしてください', true);
    });
  }

  /* ---------- 利用申請（カタログ） ---------- */
  ACT.requestUse = function (element) {
    var agent = agentByDisplay(element.getAttribute('data-id'));
    if (!agent || !agent._dbId || agent.id !== S.ui.catSel || agent.status !== '稼働中' || S.role === 'audit') return;
    var range = parsePeriod(fieldValue('u-period'));
    if (!range.start || !range.end || range.end < range.start) return warn('利用期間の開始日と終了日を確認してください');
    if (!fieldValue('u-to')) return warn('利用部署を入力してください');
    var body = {
      agentId: agent._dbId,
      purpose: fieldValue('u-purpose'),
      department: fieldValue('u-to'),
      periodStart: range.start,
      periodEnd: range.end,
    };
    writeOnce(function () {
      return api('/api/usage-requests', { method: 'POST', body: body }).then(function (data) {
        if (!data || !data.requestNo) throw new Error('申請番号を確認できません');
        if (S.ui.catSel === agent.id) S.ui.catSel = null;
        return reloadConfirmed('利用申請を受け付けました（' + data.requestNo + '）');
      });
    });
  };

  /* ---------- 受払の承認/却下 ---------- */
  function selectedRequest() {
    return S.requests.filter(function (item) {
      return item.id === S.ui.reqSel;
    })[0];
  }

  function decideUsage(request, decision) {
    if (usageDenied(request) || request.status !== '審査中') return;
    var approve = decision === 'approved';
    if (approve && !request.checks.every(Boolean)) return;
    var comment = approve ? '' : fieldValue('rej-note');
    if (!approve && !comment) return warn('差し戻しの理由を入力してください');
    writeOnce(function () {
      return api('/api/usage-requests/' + request._dbId + '/decision', {
        method: 'POST',
        body: { decision: decision, comment: comment },
      }).then(function (data) {
        if (!data || data.requestId !== request._dbId || data.status !== decision || data.lease || data.plainKey) {
          throw new Error('利用申請の判断結果を確認できません');
        }
        if (S.ui.reqSel === request.id) S.ui.reqSel = null;
        S.ui.lastIssue = null;
        return reloadConfirmed(request.id + (approve ? ' を承認しました。利用期間中に申請者本人が鍵を受け取れます' : ' を差し戻しました'));
      });
    });
  }

  function myUsage(element, status) {
    if (pendingWrite || S.role !== S.usageViewer) return;
    return S.requests.find(function (item) {
      return item._kind === 'usage' && item._mine && item._status === status && item.id === element.dataset.id;
    });
  }

  ACT.withdrawUsage = function (element) {
    var request = myUsage(element, 'pending');
    if (!request || request.id !== S.ui.reqSel || !window.confirm(request.id + ' の利用申請を取り下げますか？')) return;
    writeOnce(function () {
      return api('/api/usage-requests/' + request._dbId + '/withdraw', { method: 'POST', body: {} }).then(function (data) {
        if (!data || data.requestId !== request._dbId || data.status !== 'cancelled') {
          throw new Error('取り下げ結果を確認できません');
        }
        if (S.ui.reqSel === request.id) S.ui.reqSel = null;
        return reloadConfirmed(request.id + ' を取り下げました');
      });
    });
  };

  // 同じブラウザの別タブでアカウントが変わっていないか、本人に限る操作の直前に確認する。
  function checkActiveUser(userId) {
    return api('/api/auth/me').then(function (data) {
      if (!userId || !data || !data.user || data.user.id !== userId || sessionUser?.id !== userId ||
          S.role !== SAMPLE_ROLE_OF[data.user.role]) {
        throw new Error('アカウントが変わりました。再読み込みしてください');
      }
    });
  }

  // 平文はこのダイアログだけで扱う。画面状態、通知、ログ、ブラウザの保存領域には渡さない。
  function showLeaseKey(userId, requestNo, lease, key) {
    var dialog = document.createElement('dialog');
    dialog.className = 'lease-key';
    dialog.setAttribute('aria-labelledby', 'lease-key-title');
    dialog.innerHTML = '<h2 id="lease-key-title">貸出鍵を発行しました</h2><p class="small mut"></p>' +
      '<p class="note">この鍵は一度だけ表示されます。閉じると再表示できません。</p>' +
      '<code tabindex="0"></code><form method="dialog"><button class="btn pri">閉じる</button></form>';
    dialog.querySelector('.mut').textContent = requestNo + ' ・ ' + lease.agentName + ' ・ ' + lease.leaseNo;
    var output = dialog.querySelector('code');
    var revision = 0;
    function hide() {
      revision++;
      output.textContent = '';
    }
    function dispose() {
      hide();
      key = '';
      dialog.remove();
      window.removeEventListener('pagehide', dispose);
      window.removeEventListener('blur', hide);
      window.removeEventListener('focus', reveal);
      document.removeEventListener('visibilitychange', reveal);
      roleSelect?.removeEventListener('change', dispose);
    }
    function reveal() {
      hide();
      if (document.hidden) return;
      var current = revision;
      checkActiveUser(userId).then(function () {
        if (current === revision && dialog.open && !document.hidden) output.textContent = key;
      }, function () {
        if (current !== revision) return;
        dispose();
        toastError('発行後に本人を確認できず鍵を非表示にしました。受払・承認で貸出状況を確認してください', true);
      });
    }
    dialog.onclose = dispose;
    window.addEventListener('pagehide', dispose);
    window.addEventListener('blur', hide);
    window.addEventListener('focus', reveal);
    document.addEventListener('visibilitychange', reveal);
    roleSelect?.addEventListener('change', dispose);
    document.body.appendChild(dialog);
    dialog.showModal();
    reveal();
  }

  ACT.claimUsage = function (element) {
    var request = myUsage(element, 'approved');
    if (!request || !request._canClaim || request._claimState !== 'ready') return;
    var userId = sessionUser?.id;
    writeOnce(function () {
      return checkActiveUser(userId).then(function () {
        return api('/api/usage-requests/' + request._dbId + '/claim', { method: 'POST', body: {} });
      }).then(function (data) {
        if (!data || !data.lease || data.lease.agentId !== request._agentId || data.lease.status !== 'active' ||
            typeof data.plainKey !== 'string' || !data.plainKey) throw new Error('貸出結果を確認できません');
        request._canClaim = false;
        request._claimState = 'issued';
        element.remove();
        showLeaseKey(userId, request.id, data.lease, data.plainKey);
        data.plainKey = null;
        return refresh().catch(function () {
          toastError('発行済みですが一覧の更新に失敗しました。鍵を控えてから再読み込みしてください', true);
        });
      });
    });
  };

  var originalApprove = ACT.approve;
  ACT.approve = function () {
    var request = selectedRequest();
    if (!request || pendingWrite) return;
    if (request._kind === 'usage') return decideUsage(request, 'approved');
    if (request._kind === 'resume') return decideResume(request, 'approved');
    return originalApprove.apply(this, arguments);
  };
  var originalReject = ACT.reject;
  ACT.reject = function () {
    var request = selectedRequest();
    if (!request || pendingWrite) return;
    if (request._kind === 'resume') return decideResume(request, 'rejected');
    if (request._kind === 'usage') return decideUsage(request, 'rejected');
    return originalReject.apply(this, arguments);
  };

  /* ---------- 段階審査（S04） ---------- */
  function decideReview(decision) {
    var request = S.requests.find(function (item) { return item.id === S.ui.flowSel && item._kind === 'review'; });
    if (!request) return;
    var stage = request.flow.find(function (item) { return item.status === '進行中'; });
    if (!stage || !STAGE_TO_STEP[stage.k]) return;
    var approve = decision === 'approved';
    var action = document.querySelector(approve ? '[data-act="stApprove"]' : '[data-act="stReject"]');
    if (!action || action.disabled || (approve && !stage.checks.every(Boolean))) return;
    var comment = String(S.ui.stCm || '').trim();
    if (!approve && comment.length < 3) return warn('差し戻しの理由は3文字以上で記入してください');
    var path = '/api/agents/' + request._dbId + '/reviews/' + STAGE_TO_STEP[stage.k] + '/decision';
    writeOnce(function () {
      return api(path, { method: 'POST', body: { decision: decision, comment: comment } }).then(function (data) {
        var result = data && data.result;
        if (!result || (approve ? ['current', 'approved'].indexOf(result.stepStatus) < 0 : result.stepStatus !== 'rejected')) {
          throw new Error('審査結果を確認できません');
        }
        if (S.ui.flowSel === request.id) S.ui.stCm = '';
        var message = !approve ? '差し戻しました' : result.published ? '最終承認し公開しました' :
          result.stepStatus === 'current' ? '1人目の承認を記録しました。別の担当者の承認が必要です' : '承認しました';
        return reloadConfirmed(request.id + ' を' + message);
      });
    });
  }
  ACT.stApprove = function () { decideReview('approved'); };
  ACT.stReject = function () { decideReview('rejected'); };

  /* ---------- 送信前の確認（APIが拒否する操作を、画面の成功表示にしない） ---------- */
  function warn(message) {
    toastError(message);
  }
  function fieldValue(id) {
    var el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }
  function guard(name, check) {
    var inner = ACT[name];
    if (typeof inner !== 'function') return;
    ACT[name] = function (element) {
      var problem = check(element);
      if (problem) {
        warn(problem);
        return undefined;
      }
      return inner.apply(this, arguments);
    };
  }

  /* ---------- 返却（S05） ---------- */
  ACT.returnLend = function (element) {
    var lease = S.lendings[Number(element.getAttribute('data-i'))];
    if (!lease || !lease._dbId) return;
    writeOnce(function () {
      return api('/api/leases/' + lease._dbId + '/return', {
        method: 'POST',
        body: { reason: '受払・承認画面から返却' },
      }).then(function (result) {
        if (!result || result.ok !== true) throw new Error('返却結果を確認できません');
        return reloadConfirmed('返却しました。鍵を失効しました');
      });
    });
  };

  /* ---------- 再開（S09 → S05） ---------- */
  ACT.resumeReq = function (button) {
    var agent = agentByDisplay(button.dataset.id);
    if (!agent || agent.status !== '停止中' || pendingWrite || !['admin','sec'].includes(S.role)) return;
    var reason = window.prompt('停止原因の確認結果と再開理由を入力してください（5〜500文字）');
    if (reason == null) return;
    if (reason.trim().length < 5 || reason.length > 500) return warn('再開理由は5〜500文字で入力してください');
    writeOnce(function () {
      return api('/api/agents/' + agent._dbId + '/resume-requests', {
        method: 'POST', body: { reason: reason.trim() },
      }).then(function (result) {
        if (!result || !result.id) throw new Error('再開申請を確認できません');
        return reloadConfirmed('再開を申請しました。受払・承認で確認できます');
      });
    });
  };

  function decideResume(request, decision) {
    if (!request._canDecide) return warn('現在の担当者だけが判断できます');
    if (decision === 'approved' && !request.checks.every(Boolean)) return;
    var comment = decision === 'rejected' ? fieldValue('rej-note') : '';
    if (decision === 'rejected' && (!comment || comment.trim().length < 5)) return warn('差し戻し理由を5文字以上で入力してください');
    writeOnce(function () {
      return api('/api/resume-requests/' + request._dbId + '/decision', {
        method: 'POST', body: { decision: decision, comment: comment },
      }).then(function (result) {
        var messages = { reviewed: '一次承認しました。基盤管理者の承認待ちです', approved: '再開を承認しました', rejected: '再開申請を差し戻しました' };
        if (!result || !messages[result.status]) throw new Error('再開の判断結果を確認できません');
        S.ui.reqSel = null;
        return reloadConfirmed(messages[result.status]);
      });
    });
  }

  /* ---------- 緊急停止（S09） ---------- */
  var stopPending = false;
  var stopResult = '';

  /** 原本の模擬進捗・所要秒数・通知は使わず、停止APIで確認できた内容だけを表示する。 */
  function renderStopState() {
    var button = document.querySelector('#view [data-act="doKill"]');
    if (!button) return;
    if (stopPending && !button.disabled) {
      button.disabled = true;
      button.setAttribute('data-stop-pending', '');
    } else if (!stopPending && button.hasAttribute('data-stop-pending')) {
      button.disabled = false;
      button.removeAttribute('data-stop-pending');
    }
    var status = document.getElementById('db-stop-status');
    if (!status) {
      var panel = document.querySelector('#view #ks-0').closest('.card');
      status = document.createElement('div');
      status.id = 'db-stop-status';
      status.setAttribute('role', 'status');
      panel.replaceChildren(panel.querySelector('.ch'), status);
    }
    status.className = stopResult ? 'kres' : 'note';
    status.textContent = stopResult || (stopPending ? '停止を処理しています…' : '停止すると対象への新規貸出を停止し、有効な鍵を失効させます。');
  }

  function suspend(agent, scope, reason) {
    if (stopPending) return;
    stopPending = true;
    stopResult = '';
    renderStopState();
    run(function () {
      return api('/api/agents/' + agent._dbId + '/suspend', {
        method: 'POST',
        body: { scope: scope, reason: reason },
      }).then(function (data) {
        var result = data && data.result;
        if (!result || !Array.isArray(result.suspended) ||
            !result.suspended.some(function (item) { return item && item.id === agent._dbId; }) ||
            !Number.isInteger(result.revokedLeases) || result.revokedLeases < 0) {
          throw new Error('停止結果を確認できません。対象の状態を確認してください');
        }
        var label = scope === 'all' ? '全体' : agent.id + (scope === 'version' ? '（同じ版）' : '');
        stopResult = '停止完了（' + label + '）・対象 ' + result.suspended.length + '体・失効した鍵 ' + result.revokedLeases + '件';
        S.ui.killReason = '';
        return refresh().catch(function () {
          toastError('停止は完了しましたが一覧を更新できません。再読み込みしてください', true);
        });
      });
    }).finally(function () {
      stopPending = false;
      renderStopState();
    });
  }
  var originalKill = ACT.doKill;
  ACT.doKill = function () {
    if (stopPending) return;
    var reason = fieldValue('kreason');
    var scope = S.ui.killScope;
    var agent = agentByDisplay(S.ui.killSel);
    if (scope === 'all') {
      var target = S.agents.filter(function (item) {
        return item.status === '稼働中' && item._dbId;
      })[0];
      if (!target) return warn('停止できる稼働中のエージェントがありません');
      // 全体停止のみ原本の確認画面を利用する。確定後の模擬停止は実行しない。
      originalKill.apply(this, arguments);
      var confirmButton = document.getElementById('cfok');
      if (!confirmButton) return;
      confirmButton.onclick = function () {
        ACT.closeModal();
        suspend(target, 'all', reason);
      };
      return;
    }
    if (!agent || !agent._dbId) return warn('停止対象のデータを確認できません。再読み込みしてください');
    suspend(agent, scope === 'ver' ? 'version' : 'agent', reason);
  };

  var originalSimAnom = ACT.simAnom;
  if (typeof originalSimAnom === 'function') {
    ACT.simAnom = function () {
      var result = originalSimAnom.apply(this, arguments);
      alignScreenState();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      return result;
    };
  }

  /* ---------- 取り下げ（APIなし） ---------- */
  ACT.withdraw = function () {
    warn('取り下げには対応していません。申請は変更されていません');
  };

  function exportAll(format) {
    if (!AUDIT_ROLE[S.role]) return warn('監査ログを出力する権限がありません');
    var link = document.createElement('a');
    link.href = '/api/audit-logs/export?format=' + format;
    link.download = 'agenthub-audit.' + format;
    link.click();
  }
  ACT.exportCsv = function () { exportAll('csv'); };
  ACT.exportJson = function () { exportAll('json'); };

  /* ---------- 監査ログの検証（S10） ---------- */
  var originalVerify = ACT.verify;
  ACT.verify = function () {
    var result = originalVerify.apply(this, arguments);
    // 画面の検証は受け取った一覧が対象。DBに保存された鎖はAPIで確認する。
    run(function () {
      if (!AUDIT_ROLE[S.role]) {
        // 権限外のロールは、受け取った直近の記録だけを画面内で検証する。
        console.info('[db-bridge] DB全体の検証は基盤管理者・監査担当・セキュリティ担当のみ');
        return null;
      }
      return api('/api/audit-logs/verify').then(function (data) {
        window.__DBVERIFY = data.verification;
        if (!data.verification.valid) {
          toastError('DBの監査ログで改ざんを検知しました（#' + data.verification.firstInvalidSeq + '）', true);
        } else {
          console.info('[db-bridge] audit chain verified', data.verification.count);
        }
      });
    });
    return result;
  };

  /* ---------- 工房の下書き・提出（新規・差し戻し後の再提出） ---------- */
  var openDraft = ACT.wzOpenDraft;
  ACT.wzOpenDraft = function (element) {
    if (pendingWrite || S.role !== 'dev' || !S.draftsViewer) return;
    var wizard = S.ui.wz;
    if (wizard.tpl && !wizard.submitted && !window.confirm('入力中の内容を破棄して、保存済みの下書きを開きますか？')) return;
    writeOnce(function () {
      return checkActiveUser(S.draftsViewer).then(function () {
        return refresh(function () {
          if (S.role === 'dev' && S.draftsViewer && S.ui.wz === wizard) openDraft(element);
        });
      });
    });
  };

  function saveWorkshop(wizard, editing) {
    var payload = buildAgentPayload(wizard);
    var id = editing ? editing._dbId : wizard.savedDraftId;
    function remember(agent) {
      if (!agent || agent.id !== id || !Number.isFinite(Date.parse(agent.updatedAt))) {
        throw new Error('保存結果を確認できません。下書き一覧を確認してください');
      }
      if (!editing) wizard.savedDraftAt = Date.parse(agent.updatedAt);
      return id;
    }
    return checkActiveUser(sessionUser?.id).then(function () {
      if (S.ui.wz !== wizard || S.role !== 'dev') throw new Error('編集中の画面が変わりました');
      if (!id) {
        return api('/api/agents', { method: 'POST', body: payload }).then(function (saved) {
          if (!saved || !saved.id) throw new Error('下書きの保存結果を確認できません');
          // 更新日時の取得や提出が失敗しても、次回の保存で新しいIDを作らない。
          id = wizard.savedDraftId = saved.id;
          return api('/api/agents/' + id).then(function (detail) { return remember(detail.agent); });
        });
      }
      return api('/api/agents/' + id).then(function (detail) {
        var agent = detail.agent;
        if (!editing) {
          if (!agent || agent.createdBy !== S.draftsViewer || agent.status !== 'draft' ||
              !Number.isFinite(wizard.savedDraftAt) || Date.parse(agent.updatedAt) !== wizard.savedDraftAt) {
            throw new Error('下書きが別の画面で更新されました。入力内容を控えてから一覧で最新の下書きを開いてください');
          }
          payload.expectedUpdatedAt = wizard.savedDraftAt;
        }
        return api('/api/agents/' + id, { method: 'PUT', body: restoreOriginalText(payload, agent) });
      }).then(function (saved) { return remember(saved.agent); });
    });
  }

  ACT.wzSaveDraft = function () {
    var wizard = S.ui.wz;
    if (!wizard || S.role !== 'dev' || !S.draftsViewer || wizard.editing || wizard.submitted || wizard.step < 2) return;
    if (![wizard.name, wizard.owner, wizard.deputy].every(function (value) { return String(value || '').trim(); })) {
      return warn('名前・責任者・代わりの人を記入してください');
    }
    writeOnce(function () {
      return saveWorkshop(wizard).then(function () { return reloadConfirmed('下書きを保存しました'); });
    });
  };

  // 保存だけが成功した場合は同じ下書きを修正して再提出する。
  ACT.wzSubmit = function () {
    var wizard = S.ui.wz;
    if (!wizard || wizard.step !== 7 || S.role !== 'dev' || wizard.submitted) return;
    var sig = SHA(JSON.stringify([wizard.tpl, wizard.know, wizard.tools, wizard.guards, wizard.instr, wizard.rules])).slice(0, 16);
    if (!wizard.test || wizard.test.running || wizard.test.sig !== sig) {
      return warn('提出の前に、最新の内容でテストを実行してください');
    }
    var editing = wizard.editing && agentByDisplay(wizard.editing);
    if (wizard.editing && (!editing || !editing._dbId)) return warn('再提出する対象が見つかりません');
    writeOnce(function () {
      var id;
      return saveWorkshop(wizard, editing).then(function (savedId) {
        id = savedId;
        return api('/api/agents/' + id + '/submit', { method: 'POST', body: {} });
      }).then(function (data) {
        if (!data || !data.agent || data.agent.id !== id || data.agent.status !== 'in_review') {
          throw new Error('提出結果を確認できません');
        }
        wizard.submitted = true;
        // 原本の仮番号を使わず、一覧に反映された同一UUIDの審査だけを案内する。
        return refresh(function () {
          var review = S.requests.find(function (item) { return item._kind === 'review' && item._dbId === id; });
          if (!review || S.requests.filter(function (item) { return item.id === review.id; }).length !== 1) {
            throw new Error('審査番号を特定できません');
          }
          if (S.ui.wz !== wizard || wizard.step !== 7) return;
          wizard.step = 8;
          wizard.rev = data.agent.version;
          wizard.doneReq = review.id;
          wizard.doneMsg = review.id + ' ・ ' + review.agent + ' ・ L' + review.lv;
          S.ui.flowSel = review.id;
        }).catch(function () {
          toastError('提出済みですが審査一覧を確認できません。再提出せず再読み込みしてください', true);
        });
      });
    });
  };

  guard('requestUse', function () {
    var purpose = fieldValue('u-purpose');
    return purpose.length < 5 ? '利用目的は5文字以上で記入してください' : '';
  });
  guard('doKill', function () {
    var reason = fieldValue('kreason');
    if (reason.length < 5) return '停止理由は5文字以上で記入してください';
    return reason.length > 500 ? '停止理由は500文字以内で記入してください' : '';
  });
  guard('wzGo', function () {
    return pendingWrite ? '処理が完了するまでお待ちください' : '';
  });
  function validateWorkshop() {
    var wizard = S.ui.wz || {};
    if (String(wizard.purpose || '').trim().length < 10) return '目的は10文字以上で記入してください';
    if (String(wizard.instr || '').trim().length < 20) return '指示は20文字以上で記入してください';
    return '';
  }
  guard('wzSaveDraft', validateWorkshop);
  guard('wzSubmit', validateWorkshop);
  guard('returnLend', function (element) {
    var lease = S.lendings[Number(element.getAttribute('data-i'))];
    if (!lease || !lease._dbId || S.role === 'admin' || lease._mine) return '';
    return '返却できるのは申請者本人または基盤管理者です';
  });
  guard('approve', function () {
    var request = selectedRequest();
    if (!request || request.type !== '再開申請') return '';
    var completes = request.approvals.length + 1 >= request.need;
    // DBの再開APIは基盤管理者のみ。監査ログの実行者がずれないよう、完了させる承認は管理者本人に限る。
    if (!completes && S.role === 'admin') return '最初の承認は業務部門の承認者が行ってください';
    return completes && S.role !== 'admin' ? '再開の承認を完了できるのは基盤管理者です' : '';
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
