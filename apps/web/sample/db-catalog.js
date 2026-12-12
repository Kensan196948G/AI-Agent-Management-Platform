// DB版だけで、原本の初期描画より先に登録する。画面間で共有する S.agents は絞り込まない。
(function () {
  const categories = ['すべて', '業務', 'IT', 'セキュリティ'];
  const levels = ['すべて', 'L0', 'L1', 'L2', 'L3', 'L4'];
  const localTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'medium',
  });
  const time = (ms) => Number.isFinite(ms) ? localTime.format(ms) : '未登録';
  const isPublic = (agent) => Boolean(agent._dbId && agent.aid && agent.status === '稼働中');
  const normalize = (s) => s.normalize('NFKC').toLowerCase().trim();
  const icon = (agent) => '<div class="ci" style="--c:' + esc(agent.c) + '">' + I(esc(agent.ic)) + '</div>';

  function duration(lease) {
    if (!Number.isFinite(lease.at) || !Number.isFinite(lease._expiresAt) || lease._expiresAt <= lease.at) {
      return '有効期間を確認できません';
    }
    const hours = Math.round((lease._expiresAt - lease.at) / 360000) / 10;
    return '鍵の有効期限 ' + (hours === 0 ? '0.1時間未満' : hours + '時間') + '（発行時から）';
  }

  function card(agent) {
    return '<button type="button" class="card acard" data-act="openAgent" data-id="' + esc(agent.id) + '">' +
      '<span class="hd">' + icon(agent) + '<span><b>' + esc(agent.name) + '</b>' +
      '<small>' + esc(agent.id) + ' ・ ' + esc(agent.dept) + '</small></span></span>' +
      '<span class="catalog-purpose">' + esc(agent._purpose) + '</span>' +
      '<span class="ft">' + lvB(agent.lv) + '<span>' + esc(agent.ver) + '</span>' +
      '<span>道具 ' + agent.tools.length + '</span><span>知識 ' + agent.know.length + '</span>' +
      '<span class="st s-稼働中"><i></i>公開中</span></span></button>';
  }

  function chips(items, value, action, count) {
    return items.map((item) => {
      const active = item === value;
      return '<button type="button" class="chip' + (active ? ' on' : '') + '" data-act="' + action +
        '" data-v="' + item + '" aria-pressed="' + active + '">' + item +
        (count ? ' <span class="n">' + count(item) + '</span>' : '') + '</button>';
    }).join('');
  }

  ACT.catLevel = function (button) {
    S.ui.catLevel = button.dataset.v;
    rr();
  };
  ACT.catClear = function () {
    S.ui.catCat = S.ui.catLevel = 'すべて';
    S.ui.catQ = '';
    rr();
    document.querySelector('[data-in="catQ"]').focus();
  };

  VIEWS.catalog = function () {
    if (!window.__DB) return '<div class="empty" role="status">カタログを読み込んでいます</div>';
    const q = normalize(S.ui.catQ);
    const category = S.ui.catCat;
    const level = S.ui.catLevel || 'すべて';
    const hits = S.agents.filter((agent) => isPublic(agent) &&
      (level === 'すべて' || level === 'L' + agent.lv) &&
      (!q || [agent.name, agent.en, agent.id, agent.dept, agent._purpose, ...agent.tools]
        .some((field) => normalize(field || '').includes(q))));
    const inCategory = (key) => hits.filter((a) => key === 'すべて' || key === a.cat);
    const list = inCategory(category);
    const selected = S.agents.find((a) => a.id === S.ui.catSel && a._dbId);
    const filtered = q || level !== 'すべて' || category !== 'すべて';
    return '<div class="card catalog-controls">' +
      '<div class="search">' + I('search') + '<input class="inp" data-in="catQ" aria-label="カタログを検索" ' +
      'placeholder="名前・用途・Agent ID・部署・道具で検索" value="' + esc(S.ui.catQ) + '"></div>' +
      '<div class="chips" role="group" aria-label="分類">' + chips(categories, category, 'catCat', (c) => inCategory(c).length) + '</div>' +
      '<div class="chips" role="group" aria-label="リスクレベル"><span class="small mut">リスクレベル</span>' +
      chips(levels, level, 'catLevel') + '</div>' +
      '<button type="button" class="btn sm" data-act="catClear"' + (filtered ? '' : ' disabled') + '>条件をクリア</button></div>' +
      '<div class="note mt">' + I('lock') + '<span>審査を通過した公開中のエージェントだけを掲載しています。</span>' +
      '<strong role="status">' + list.length + '件</strong></div>' +
      '<div class="cards mt" id="cards">' + (list.length ? list.map(card).join('') :
        '<div class="empty" style="grid-column:1/-1">' + (filtered ? '該当するエージェントがありません。検索条件を変更してください。' :
          '公開中のエージェントがありません') + '</div>') + '</div>' +
      (selected ? details(selected) : '');
  };

  function details(agent) {
    const masters = S.catalogMasters;
    const scope = masters.scopes.find((s) => s.key === agent._scope);
    const model = masters.models.find((m) => m.key === agent._model);
    const fields = [
      ['Agent ID', agent.aid || '未発行'], ['版', agent.ver], ['公開日', time(agent._publishedAt)],
      ['責任部署', agent.dept], ['責任者', agent.owner], ['代わりの人', agent.deputy],
      ['利用範囲', scope && scope.label], ['AIモデル', model && model.name],
    ];
    const list = (title, items) => '<div class="ch mt">' + title + '</div><div class="toollist">' +
      (items.length ? items.map((item) => '<div class="t">' + esc(item) + '</div>').join('') : 'なし') + '</div>';
    const tools = agent.tools.map((name) => {
      const tool = masters.tools.find((t) => t.name === name);
      return tool ? name + '（' + tool.operation + ' / L' + tool.level + '）' : name;
    });
    const knowledge = agent.know.map((name) =>
      name + (masters.knowledge.some((k) => k.name === name && k.pii) ? '（個人情報）' : ''));
    const guards = masters.guards.map((g) => g.short + '　' + (agent.guards[g.key] ? '有効' : '無効'));
    const loans = S.lendings.filter((l) => l._agentId === agent._dbId);
    return '<aside class="drawer catalog-details" role="dialog" aria-labelledby="catalog-name">' +
      '<button type="button" class="btn sm x" data-act="closeDrawer" aria-label="詳細を閉じる">' + I('x') + '</button>' +
      '<div class="hd">' + icon(agent) + '<div><b id="catalog-name">' + esc(agent.name) + '</b><div>' +
      lvB(agent.lv) + ' ' + (isPublic(agent) ? '公開中' : esc(agent.status)) + '</div></div></div>' +
      '<p>' + esc(agent._purpose) + '</p><dl class="kv">' +
      fields.map(([k, v]) => '<dt>' + k + '</dt><dd>' + esc(v || '未登録') + '</dd>').join('') + '</dl>' +
      list('使う道具', tools) + list('参照する知識', knowledge) + list('安全装置', guards) +
      '<div class="ch mt">貸出状況 <small>日本時間</small></div>' +
      (loans.length ? loans.map((l) => '<div class="catalog-loan">' + esc(l.to) + '<br>発行　' + time(l.at) +
        '<br>期限　' + time(l._expiresAt) + '<br>' + duration(l) + '</div>').join('') :
        '<span class="small mut">閲覧できる貸出はありません</span>') + requestForm(agent) + '</aside>';
  }

  function requestForm(agent) {
    if (!isPublic(agent)) return '<div class="note mt">公開中のエージェントだけが利用申請できます。</div>';
    if (!can('request')) return '<div class="note mt">監査担当は利用申請できません。</div>';
    const date = (days) => new Date(Date.now() + 32400000 + days * 86400000).toISOString().slice(0, 10);
    return '<div class="card mt"><div class="ch">' + I('send') + '利用申請</div>' +
      '<label class="fl" for="u-purpose">利用目的（5文字以上）</label><input class="inp" id="u-purpose" required>' +
      '<label class="fl" for="u-to">利用部署</label><input class="inp" id="u-to" maxlength="40" required value="' +
      esc(S.catalogDepartment) + '">' +
      '<label class="fl" for="u-period">利用期間</label><select class="inp" id="u-period">' +
      '<option value="30">1か月（試行）</option><option value="custom">日付を指定</option></select>' +
      '<div id="u-dates" hidden><label class="fl" for="u-start">開始日</label><input class="inp" id="u-start" type="date" value="' + date(0) +
      '"><label class="fl" for="u-end">終了日</label><input class="inp" id="u-end" type="date" value="' + date(30) + '"></div>' +
      '<p class="small mut">承認後、利用期間中に申請者本人が「受払・承認」で鍵を一度だけ受け取れます。' +
      '利用終了日の翌日0時（日本時間）に失効します。</p>' +
      '<button class="btn pri" data-act="requestUse" data-id="' + esc(agent.id) + '">' + I('send') + '申請を送信</button></div>';
  }

  document.addEventListener('change', (event) => {
    if (event.target.id === 'u-period') document.getElementById('u-dates').hidden = event.target.value !== 'custom';
  });

  // 下書きは本人の工房だけに表示する。公開カタログ・審査案件には追加しない。
  const originalLab = VIEWS.lab;
  VIEWS.lab = function () {
    if (S.ui.wz.savedDraftId && !S.ui.wz.submitted && (S.role !== 'dev' || !S.draftsViewer)) {
      return '<div class="note">下書きを開くには、保存した開発者のアカウントを使用してください。</div>';
    }
    return originalLab();
  };
  const originalWork = myWorkHtml;
  myWorkHtml = function () {
    if (S.role !== 'dev' || !S.draftsViewer) return originalWork();
    const w = S.ui.wz;
    const drafts = S.drafts || [];
    const tools = w.editing || w.submitted || w.step === 1 ? '' :
      '<div class="draft-controls"><button class="btn pri sm" data-act="wzSaveDraft">下書きを保存</button>' +
      (w.savedDraftId ? '<button class="btn sm" data-act="wzNewDraft">新規作成</button>' : '') + '</div>' +
      '<p class="small mut">基本情報と指示を入力すると保存できます。再開時はテストをやり直します。</p>';
    return '<section class="card workshop-drafts"><div class="ch">' + I('code') + '自分の下書き' +
      '<span class="r">' + drafts.length + '件</span></div>' + tools +
      (drafts.length ? '<div class="draft-list">' + drafts.map((d) => {
        const editing = w.savedDraftId === d.id && w.savedDraftAt === d.updatedAt;
        return '<div class="draft-row"><b>' + esc(d.name) + '</b><small>更新 ' + time(d.updatedAt) + '（日本時間）</small>' +
          (editing ? '<span class="small">編集中</span>' :
            '<button class="btn sm" data-act="wzOpenDraft" data-id="' + esc(d.id) + '">編集を再開</button>') + '</div>';
      }).join('') + '</div>' : '<p class="small mut">保存した下書きはありません。</p>') + '</section>' + originalWork();
  };
  ACT.wzOpenDraft = function (element) {
    const draft = S.drafts.find((d) => d.id === element.dataset.id);
    if (!draft) throw new Error('下書きが見つかりません。提出済みかどうか確認してください');
    S.ui.wz = Object.assign(newWz(), clone(draft.spec), {
      step: 2, editing: null, test: null, savedDraftId: draft.id, savedDraftAt: draft.updatedAt,
    });
  };
  ACT.wzNewDraft = function () {
    if (window.confirm('保存していない変更を破棄して、新しいエージェントを作成しますか？')) ACT.wzReset();
  };

  // 受け取り待ちの申請は承認キューにも貸出中にも含めない。
  const originalLend = VIEWS.lend;
  VIEWS.lend = function () {
    if (!window.__DB) return '<div class="empty" role="status">申請を読み込んでいます</div>';
    const original = originalLend();
    const mine = S.requests.filter((r) => r._kind === 'usage' && r._mine && r._status === 'approved' &&
      r._claimState !== 'issued');
    if (!mine.length || S.role !== S.usageViewer) return original;
    const labels = { ready: '受取待ち', scheduled: '利用開始前', expired: '受取期限切れ', unavailable: '受取不可' };
    return '<section class="card usage-claims"><div class="ch">' + I('key') + '鍵の受け取り' +
      '<small>申請者本人のみ・日本時間</small></div>' +
      mine.map((r) => {
        const ready = r._canClaim && r._claimState === 'ready';
        const label = labels[r._claimState] || '受取不可';
        return '<div class="usage-claim"><div><b>' + esc(r.title) + '</b><div class="small mut">' +
          esc(r.id) + ' ・ ' + esc(r._periodStart) + ' 〜 ' + esc(r._periodEnd) + '</div></div>' +
          '<span class="small">' + esc(label) + '</span>' +
          (ready ? '<button class="btn pri" data-act="claimUsage" data-id="' + esc(r.id) + '">鍵を受け取る</button>' : '') +
          '</div>';
      }).join('') + '<p class="small mut">鍵は一度だけ表示されます。利用開始日以降に受け取ってください。</p></section>' + original;
  };

  // 受払にも同じ期限を表示し、本人または基盤管理者にだけ返却操作を出す。
  AFTER.lend = function () {
    const request = S.requests.find((r) => r._kind === 'usage' && r.id === S.ui.reqSel);
    const actions = document.querySelector('#view [data-act="approve"]')?.parentElement;
    if (actions && request && request._status === 'pending') {
      const mine = request._mine && S.role === S.usageViewer;
      const message = document.createElement('p');
      message.className = 'note mt';
      message.textContent = mine ? '自分の申請は承認・却下できません。承認待ちの間は取り下げられます。' :
        request._selfDecision ? '自分の申請は別のロールでも承認・却下できません。' :
        request.lv >= 2 && S.role !== 'admin' ? 'L2以上の利用申請は基盤管理者が判断します。' :
          '承認後に申請者本人が鍵を受け取ります。ここでは鍵を発行しません。';
      actions.before(message);
      if (mine) {
        const withdraw = document.createElement('button');
        withdraw.className = 'btn';
        withdraw.dataset.act = 'withdrawUsage';
        withdraw.dataset.id = request.id;
        withdraw.textContent = '申請を取り下げる';
        actions.prepend(withdraw);
      }
    }
    document.querySelectorAll('#view [data-act="returnLend"]').forEach((button) => {
      const lease = S.lendings[Number(button.dataset.i)];
      const cells = button.closest('tr').cells;
      cells[2].textContent = time(lease._expiresAt);
      cells[3].textContent = duration(lease);
      cells[4].textContent = time(lease.at);
      button.disabled = !lease._mine && S.role !== 'admin';
      button.title = button.disabled ? '返却は申請者本人または基盤管理者が行えます' : '';
    });
  };
})();
