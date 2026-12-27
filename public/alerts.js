// Alerts: when someone mentions you, replies to you, gives you work or reviews it. Also the @name helper.
(() => {
  const CG = window.CG;
  if (!CG) return;
  const { $, el, showToast } = CG;
  const SAYS = {
    mention: 'mentioned you',
    reply: 'replied to you',
    assigned: 'gave you a to-do',
    submitted: 'sent work for you to review',
    approved: 'approved your work',
    changes: 'asked for changes',
  };
  let alerts = [];
  const headline = (a) => `${CG.getUser(a.from).name} ${SAYS[a.kind] || 'has something for you'}`;

  function draw() {
    const unread = alerts.filter((a) => !a.read).length;
    const count = $('#alerts-count');
    count.textContent = unread > 9 ? '9+' : String(unread);
    count.classList.toggle('hidden', !unread);
    $('#alerts-btn').setAttribute('aria-label', unread ? `Alerts, ${unread} new` : 'Alerts');
    // After the focus timer's time, if one is running
    document.title = document.title.replace(/^(\d+:\d\d · )?(?:\(\d+\) )?/, (m, timer = '') => `${timer}${unread ? `(${unread}) ` : ''}`);
  }

  async function markRead(ids) {
    for (const a of alerts) if (!ids || ids.includes(a.id)) a.read = true;
    draw();
    try { await CG.api('/api/alerts/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) }); } catch {}
  }

  function go(alert) {
    markRead([alert.id]);
    if (!CG.state.projects.some((p) => p.id === alert.projectId)) return showToast('That project was deleted');
    if (alert.projectId !== CG.activeProjectId) CG.switchProject(alert.projectId);
    if (alert.panel === 'todos') CG.setTodoFilter('all');
    CG.revealPanel(alert.panel);
  }

  function show() {
    const canAsk = 'Notification' in window && Notification.permission === 'default';
    CGUI.menu($('#alerts-btn'), [
      ...(alerts.length
        ? alerts.slice(0, 15).map((a) => ({ label: headline(a), note: `${a.text} · ${CG.formatRelativeTime(a.createdAt)}`, icon: CG.panelIcons[a.panel], unread: !a.read, onSelect: () => go(a) }))
        : [{ label: 'No alerts yet', note: 'You’ll hear when someone mentions you, replies to you or gives you work.', icon: 'bell', disabled: true }]),
      alerts.some((a) => !a.read) || canAsk ? 'separator' : null,
      alerts.some((a) => !a.read) ? { label: 'Mark all as read', icon: 'check', onSelect: () => markRead() } : null,
      canAsk ? { label: 'Also alert me when I’m in another window', icon: 'bell', onSelect: () => CG.enableAlerts() } : null,
    ], { label: 'Alerts' });
  }

  async function load() {
    const workspace = CG.activeWorkspaceId;
    try {
      const data = await CG.api('/api/alerts', { method: 'GET' });
      if (workspace !== CG.activeWorkspaceId) return;
      alerts = data.alerts;
      draw();
    } catch {}
  }

  const looking = (panel, projectId) => !document.hidden && projectId === CG.activeProjectId && Boolean($(`.desk-open[data-widget-id="${panel}"]`));

  CG.on('sse:alert', ({ alert }) => {
    if (alerts.some((a) => a.id === alert.id)) return;
    alerts.unshift(alert);
    if (looking(alert.panel, alert.projectId)) return markRead([alert.id]); // it's already in front of them
    draw();
    showToast(`${headline(alert)}: ${alert.text.length > 70 ? `${alert.text.slice(0, 69)}…` : alert.text}`, { duration: 7000, actionLabel: 'Open', onAction: () => go(alert) });
    CG.notify(headline(alert), alert.text);
    CG.buzz(alert.panel);
  });
  CG.on('sse:alerts_read', (data) => { alerts = data.alerts; draw(); });
  CG.on('connected', load);

  // Ordinary messages: only when you're in another window, and never twice
  let newest = '';
  let place = '';
  function watchMessages() {
    draw(); // the page title was just rewritten
    const last = CG.state.discussions.reduce((a, b) => (!a || b.createdAt > a.createdAt ? b : a), null);
    const isNew = place === CG.activeWorkspaceId && last && last.createdAt > newest;
    place = CG.activeWorkspaceId;
    newest = last?.createdAt || '';
    if (isNew && last.userId !== CG.activeUserId && !alerts.some((a) => a.itemId === last.id)) CG.notify(`${CG.getUser(last.userId).name} in ${CG.state.projects.find((p) => p.id === last.projectId)?.name || 'Discussion'}`, last.text || 'Sent a photo');
  }
  CG.on('render', watchMessages);

  // ------------------------------------------------------------------ @names while writing
  CG.on('ready', () => {
    $('#alerts-btn').addEventListener('click', show);
    const input = $('#discussion-input');
    const list = el('ul', { class: 'mention-list', id: 'mention-list', role: 'listbox', 'aria-label': 'People' });
    list.hidden = true;
    input.after(list);
    for (const [k, v] of Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-controls': 'mention-list', 'aria-expanded': 'false' })) input.setAttribute(k, v);
    let names = [];
    let at = 0;

    const typed = () => input.value.slice(0, input.selectionStart).match(/(?:^|\s)@([\p{L}\d]*)$/u);
    function close() {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
    function pick(name) {
      const start = input.selectionStart - typed()[1].length;
      input.setRangeText(`${name} `, start, input.selectionStart, 'end');
      close();
      input.focus();
    }
    function update() {
      const m = typed();
      const people = CG.state.users.filter((u) => u.accountId && u.id !== CG.activeUserId).map((u) => u.name);
      names = m && people.length ? [...people, 'everyone'].filter((n) => n.toLowerCase().split(' ').some((w) => w.startsWith(m[1].toLowerCase()))).slice(0, 6) : [];
      if (!names.length) return close();
      at = Math.min(at, names.length - 1);
      list.replaceChildren(...names.map((n, i) => {
        const li = el('li', { role: 'option', id: `mention-${i}`, 'aria-selected': String(i === at), text: n });
        li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(n); });
        return li;
      }));
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      input.setAttribute('aria-activedescendant', `mention-${at}`);
    }
    input.addEventListener('input', () => { at = 0; update(); });
    input.addEventListener('blur', close);
    input.addEventListener('keydown', (e) => {
      if (list.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        at = (at + (e.key === 'ArrowDown' ? 1 : names.length - 1)) % names.length;
        update();
      } else if (e.key === 'Enter' || e.key === 'Tab') pick(names[at]);
      else if (e.key === 'Escape') { close(); e.stopPropagation(); }
      else return;
      e.preventDefault();
    });
  });
})();
