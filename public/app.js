(() => {
  const clientId =
    sessionStorage.getItem('cg_client_id') ||
    (() => {
      const id = 'cli_' + Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem('cg_client_id', id);
      return id;
    })();

  let state = {
    workspace: { name: 'Common Ground', currency: 'USD' },
    users: [],
    projects: [],
    discussions: [],
    notes: [],
    todos: [],
    images: [],
    documents: [],
    books: [],
    accounts: [],
    whiteboard: {},
    reels: [],
    reelStates: {},
    schedule: [],
    activity: [],
    onlineUserIds: [],
  };

  let activeUserId = '';
  let me = { account: null, workspaces: [] };
  let activeWorkspaceId = localStorage.getItem('cg_workspace_id') || '';
  let activeProjectId = localStorage.getItem('cg_project_id') || '';
  let activeBookId = localStorage.getItem('cg_book_id') || '';
  let activePool = localStorage.getItem('cg_pool') || 'images';
  let selectedDate = isoDate(new Date());
  let todoFilter = 'all';
  let notesProjectOnly = true;
  let accountsProjectOnly = false;
  let reelsOpen = false;
  let applyingRemoteReelSync = false;
  let loadedReelKey = '';
  let bookCoverOpen = sessionStorage.getItem('cg_book_open') === '1';
  let bookPage = 1;
  const BOOK_PAGE_SIZE = 6;

  let replyToId = '';
  let attachedImageId = '';
  let eventSource = null;
  let connPillTimer = null;

  // Whiteboard drawing state
  let wbTool = 'pen';
  let wbDrawing = false;
  let wbStart = { x: 0, y: 0 };
  let wbCurrent = { x: 0, y: 0 };
  let wbPenPoints = [];

  // Layout rearrange state
  const WIDGET_LABELS = {
    stickies: 'Notes',
    pool: 'Files',
    files: 'Docs & Slides',
    todos: 'To-dos',
    whiteboard: 'Whiteboard',
    workflow: 'Workflow',
    discussion: 'Discussion',
    kpis: 'Overview & Team',
    book: 'Account Book',
    meeting: 'Meetings',
    schedule: 'Calendar',
  };
  const WIDGET_ICONS = {
    stickies: 'note',
    pool: 'folder',
    files: 'doc',
    todos: 'todo',
    whiteboard: 'board',
    workflow: 'flow',
    discussion: 'chat',
    kpis: 'chart',
    book: 'book',
    meeting: 'video',
    schedule: 'calendar',
  };

  const DEFAULT_LAYOUT = {
    freeMode: false,
    preset: 'work',
    columns: {
      left: ['todos', 'stickies', 'files', 'pool'],
      center: ['kpis', 'whiteboard', 'discussion', 'workflow'],
      right: ['schedule', 'book', 'meeting'],
    },
    sizes: {},
    freeRects: {},
    hiddenWidgets: Object.keys(WIDGET_LABELS).filter((id) => !['todos', 'kpis', 'schedule'].includes(id)),
    collapsedWidgets: [],
  };

  let layoutState = (() => {
    try {
      const rawV6 = localStorage.getItem('cg_layout_v6');
      if (rawV6) {
        const parsed = JSON.parse(rawV6);
        if (parsed && parsed.columns) {
          return { ...structuredClone(DEFAULT_LAYOUT), ...parsed };
        }
      }
      const rawV5 = localStorage.getItem('cg_layout_v5');
      if (rawV5) {
        const parsed = JSON.parse(rawV5);
        if (parsed && parsed.columns) {
          return {
            ...structuredClone(DEFAULT_LAYOUT),
            columns: parsed.columns,
            freeRects: parsed.freeRects || {},
            sizes: parsed.sizes || {},
          };
        }
      }
    } catch {}
    return structuredClone(DEFAULT_LAYOUT);
  })();

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'icon') continue;
      else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child === null || child === undefined) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    if (attrs.icon) {
      node.prepend(CGUI.icon(attrs.icon, 16));
      if (!attrs.text && attrs.title) node.setAttribute('aria-label', attrs.title);
    }
    return node;
  }

  function showToast(message, options) {
    return CGUI.toast(message, options);
  }

  // =====================================================
  // DELETE WITH UNDO: the item disappears at once, the server is told after the undo window
  // =====================================================
  const UNDO_MS = 5000;
  const UNDOABLE_LISTS = ['notes', 'todos', 'images', 'documents', 'reels', 'links', 'discussions', 'schedule', 'accounts'];
  const pendingDeletes = new Map(); // id -> { url, headers, timer }
  const hiddenIds = new Set();
  let serverState = null;

  function withoutHidden(source) {
    if (!hiddenIds.size) return source;
    const next = { ...source };
    for (const key of UNDOABLE_LISTS) {
      if (Array.isArray(next[key])) next[key] = next[key].filter((item) => !hiddenIds.has(item.id));
    }
    return next;
  }

  function reapplyState() {
    if (!serverState) return;
    // Live presence and playback arrive outside full syncs, so keep the newest values
    const { onlineUserIds, reelStates, meeting } = state;
    applyState({ ...serverState, onlineUserIds, reelStates, meeting });
  }

  // Same rule as the server: your own things, things made by an agent you added, or anything if you're the owner
  function canManage(item) {
    const madeBy = item?.createdBy || item?.userId || '';
    const isOwner = getActiveWorkspaceInfo()?.role === 'owner';
    return isOwner || madeBy === activeUserId || state.users.find((u) => u.id === madeBy)?.agent?.addedBy === activeUserId;
  }

  function deleteWithUndo(id, url, message) {
    if (hiddenIds.has(id)) return;
    const item = UNDOABLE_LISTS.flatMap((key) => state[key] || []).find((x) => x.id === id);
    if (item && !canManage(item)) {
      showToast('Only the person who added this or the workspace owner can delete it');
      return;
    }
    hiddenIds.add(id);
    pendingDeletes.set(id, { url, headers: uploadHeaders(), timer: setTimeout(() => commitDelete(id), UNDO_MS) });
    reapplyState();
    showToast(message, {
      actionLabel: 'Undo',
      duration: UNDO_MS - 200,
      onAction: () => {
        const pending = pendingDeletes.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingDeletes.delete(id);
        hiddenIds.delete(id);
        reapplyState();
      },
    });
  }

  async function commitDelete(id) {
    const pending = pendingDeletes.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingDeletes.delete(id);
    try {
      await api(pending.url, { method: 'DELETE', headers: pending.headers, keepalive: true });
    } catch (err) {
      hiddenIds.delete(id);
      reapplyState();
      showToast(err.message);
    }
  }

  // Leaving the page counts as "didn't undo"
  window.addEventListener('pagehide', () => {
    for (const id of Array.from(pendingDeletes.keys())) commitDelete(id);
  });

  function getUser(id) {
    return state.users.find((u) => u.id === id) || { id: id || 'system', name: 'System', color: '#6b7280', role: '' };
  }

  async function restoreProject(id) {
    try {
      const { project } = await api(`/api/projects/${id}/restore`, { method: 'POST' });
      if ($('#project-modal').open) $('#project-modal').close();
      // The live update can arrive after this answer, so make sure the project is there to switch to
      if (!state.projects.some((p) => p.id === project.id)) applyState(await api('/api/state', { method: 'GET' }));
      switchProject(project.id);
      showToast(`“${project.name}” is back`);
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderDeletedProjects(show) {
    const mine = (state.deletedProjects || []).filter((p) => canManage(p) || p.deletedBy === activeUserId);
    $('#deleted-projects').classList.toggle('hidden', !show || !mine.length);
    $('#deleted-projects-list').replaceChildren(
      ...mine.map((p) =>
        el('li', {}, [
          el('span', { class: 'author-dot', style: `background:${p.color}` }),
          el('div', {}, [
            el('strong', { text: p.name }),
            el('span', { class: 'muted-text', text: `Deleted ${formatRelativeTime(p.deletedAt)} by ${getUser(p.deletedBy).name}` }),
          ]),
          el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Restore', 'aria-label': `Restore ${p.name}`, onclick: () => restoreProject(p.id) }),
        ])
      )
    );
  }

  function getActiveProject() {
    return state.projects.find((p) => p.id === activeProjectId) || state.projects[0] || { id: '', name: 'General', description: '', color: '#f39c12' };
  }

  function getActiveBook() {
    return state.books.find((b) => b.id === activeBookId) || state.books[0] || { id: '', name: 'Main Ledger', color: '#3e2e24', icon: 'ML' };
  }

  function formatMoney(amount) {
    const currency = state.workspace?.currency || 'USD';
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(amount || 0));
    } catch {
      return `${currency} ${Number(amount || 0).toFixed(2)}`;
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatRelativeTime(iso) {
    if (!iso) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 10) return 'just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return shortDate(new Date(iso));
  }

  // "9 Dec", with the year only when it isn't this one
  function shortDate(date) {
    if (Number.isNaN(date.getTime())) return '';
    const options = { day: 'numeric', month: 'short' };
    if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
    return date.toLocaleDateString(undefined, options);
  }

  function authorBadge(userId) {
    const u = getUser(userId);
    return el('span', { class: 'author-badge' }, [
      el('span', { class: 'author-dot', style: `background:${u.color}` }),
      el('span', { text: u.name }),
    ]);
  }

  // fetch, with a plain sentence when the server can't be reached
  async function reach(url, options = {}) {
    try {
      return await fetch(url, options);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      const lost = options.method && options.method !== 'GET' ? ' That wasn’t saved, so try again' : '';
      const message = navigator.onLine ? `Can’t reach Common Ground.${lost ? `${lost} in a moment.` : ''}` : `You’re offline.${lost ? `${lost} when you’re back.` : ''}`;
      throw Object.assign(new Error(message), { offline: true });
    }
  }

  async function api(url, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(activeWorkspaceId ? { 'X-Workspace-Id': activeWorkspaceId } : {}),
      ...(options.headers || {}),
    };
    const res = await reach(url, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      showAuthScreen('login');
    }
    if (!res.ok) {
      throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
    }
    return data;
  }

  function uploadHeaders(extra = {}) {
    return { ...(activeWorkspaceId ? { 'X-Workspace-Id': activeWorkspaceId } : {}), ...extra };
  }

  // =====================================================
  // LOGIN, SIGNUP & WORKSPACES
  // =====================================================
  let authMode = 'login';

  function setAuthMode(mode) {
    authMode = mode;
    $$('.auth-tab').forEach((t) => t.classList.toggle('active', t.dataset.authTab === mode));
    $$('.signup-only').forEach((f) => f.classList.toggle('hidden', mode !== 'signup'));
    $$('.reset-only').forEach((f) => f.classList.toggle('hidden', mode !== 'reset'));
    $$('.new-password-only').forEach((f) => f.classList.toggle('hidden', mode === 'login'));
    $('#auth-recovery').required = mode === 'reset';
    $('#auth-password-label').textContent = mode === 'reset' ? 'New password' : 'Password';
    $('#auth-forgot-btn').textContent = mode === 'reset' ? 'Back to log in' : 'Forgot password?';
    $('#auth-forgot-btn').classList.toggle('hidden', mode === 'signup');
    $('#auth-name').required = mode === 'signup';
    $('#auth-password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    $('#auth-submit-btn').textContent = { signup: 'Create account', reset: 'Set new password' }[mode] || 'Log in';
    $$('.auth-tab').forEach((t) => t.setAttribute('aria-pressed', String(t.dataset.authTab === mode)));
    $('#auth-error').classList.add('hidden');
  }

  function showAuthScreen(step) {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    document.body.classList.add('auth-locked');
    $('#auth-screen').classList.remove('hidden');
    $('#auth-step-login').classList.toggle('hidden', step !== 'login');
    $('#auth-step-workspace').classList.toggle('hidden', step !== 'workspace');
    if (step === 'workspace') $('#auth-hello-name').textContent = me.account?.name || '';
  }

  function hideAuthScreen() {
    document.body.classList.remove('auth-locked');
    $('#auth-screen').classList.add('hidden');
  }

  function pendingInviteCode() {
    return new URLSearchParams(location.search).get('invite') || '';
  }

  function clearInviteFromUrl() {
    if (pendingInviteCode()) history.replaceState(null, '', location.pathname);
  }

  async function enterApp(preferredWorkspaceId) {
    if (!me.account) {
      showAuthScreen('login');
      return;
    }
    // An invite link joins the team automatically once you're logged in
    const invite = pendingInviteCode();
    if (invite) {
      try {
        const joined = await api('/api/workspaces/join', { method: 'POST', body: JSON.stringify({ code: invite }) });
        me = joined;
        preferredWorkspaceId = joined.workspaceId;
        showToast('You joined the workspace');
      } catch (err) {
        showToast(err.message);
      }
      clearInviteFromUrl();
    }
    if (!me.workspaces.length) {
      showAuthScreen('workspace');
      return;
    }
    const ids = me.workspaces.map((w) => w.id);
    activeWorkspaceId = [preferredWorkspaceId, activeWorkspaceId, me.lastWorkspaceId].find((id) => id && ids.includes(id)) || ids[0];
    localStorage.setItem('cg_workspace_id', activeWorkspaceId);
    hideAuthScreen();
    await loadInitialState();
  }

  async function refreshMe() {
    me = await api('/api/auth/me', { method: 'GET' });
    renderAccountMenu();
    return me;
  }

  async function switchWorkspace(workspaceId) {
    if (!workspaceId || workspaceId === activeWorkspaceId) return;
    activeWorkspaceId = workspaceId;
    localStorage.setItem('cg_workspace_id', workspaceId);
    activeProjectId = '';
    activeBookId = '';
    wfProjectId = '';
    $('#profile-popover').classList.add('hidden');
    await loadInitialState();
    showToast(`Switched to ${getActiveWorkspaceInfo()?.name || 'workspace'}`);
  }

  function getActiveWorkspaceInfo() {
    return me.workspaces.find((w) => w.id === activeWorkspaceId) || null;
  }

  function renderAccountMenu() {
    const acc = me.account;
    if (!acc) return;
    $('#me-name').textContent = acc.name;
    $('#me-email').textContent = acc.email;
    $('#me-avatar').textContent = acc.name.slice(0, 2).toUpperCase();
    $('#me-avatar').style.background = acc.color;
    const sel = $('#workspace-select');
    sel.innerHTML = '';
    for (const w of me.workspaces) {
      sel.appendChild(el('option', { value: w.id, text: `${w.name} (${w.memberCount})` }));
    }
    sel.value = activeWorkspaceId;
    const info = getActiveWorkspaceInfo();
    const pill = $('#workspace-role-pill');
    pill.textContent = info?.role || 'member';
    pill.classList.toggle('owner', info?.role === 'owner');
    $('#settings-btn').classList.toggle('hidden', info?.role !== 'owner');
  }

  function inviteLink(code) {
    return `${location.origin}${location.pathname}?invite=${encodeURIComponent(code)}`;
  }

  async function openInviteModal() {
    $('#profile-popover').classList.add('hidden');
    await refreshMe().catch(() => {});
    const info = getActiveWorkspaceInfo();
    if (!info) return;
    const isOwner = info.role === 'owner';
    $('#invite-ws-name').textContent = info.name;
    $('#invite-owner-area').classList.toggle('hidden', !isOwner);
    $('#invite-member-note').classList.toggle('hidden', isOwner);
    if (isOwner) $('#invite-code').textContent = info.inviteCode;
    const list = $('#member-admin-list');
    list.innerHTML = '';
    const members = isOwner
      ? info.members
      : state.users.filter((u) => u.accountId).map((u) => ({ name: u.name, color: u.color, userId: u.id, email: '' }));
    for (const m of members) {
      const u = state.users.find((x) => x.id === m.userId);
      const online = (state.onlineUserIds || []).includes(m.userId);
      list.appendChild(
        el('li', {}, [
          el('div', { class: 'signed-in-avatar', style: `background:${u?.color || m.color || '#64748b'}`, text: (u?.name || m.name || '?').slice(0, 2).toUpperCase() }),
          el('div', { class: 'signed-in-text' }, [
            el('strong', { text: `${u?.name || m.name}${online ? ' · online' : ''}` }),
            el('span', { class: 'muted-text', text: m.email || '' }),
          ]),
          el('span', { class: `role-pill ${m.role === 'owner' ? 'owner' : ''}`, text: m.role || 'member' }),
          isOwner && m.role !== 'owner'
            ? el('button', {
                type: 'button',
                class: 'btn btn-danger btn-sm',
                text: 'Remove',
                onclick: async () => {
                  if (!(await CGUI.confirm({ title: `Remove ${u?.name || m.name}?`, message: `They lose access to ${info.name} right away.`, confirmLabel: 'Remove', danger: true }))) return;
                  try {
                    me = await api(`/api/workspaces/${info.id}/members/${m.id}`, { method: 'DELETE' });
                    openInviteModal();
                  } catch (err) {
                    showToast(err.message);
                  }
                },
              })
            : null,
        ])
      );
    }
    if (!$('#invite-modal').open) $('#invite-modal').showModal();
  }

  let wsModalMode = 'create';
  function openWorkspaceModal(mode) {
    wsModalMode = mode;
    $('#profile-popover').classList.add('hidden');
    $('#ws-modal-title').textContent = mode === 'create' ? 'New workspace' : 'Join a workspace';
    $('#ws-modal-label').textContent = mode === 'create' ? 'Workspace name' : 'Invite code';
    $('#ws-modal-submit').textContent = mode === 'create' ? 'Create' : 'Join';
    $('#ws-modal-input').value = '';
    $('#ws-modal-currency-field').classList.toggle('hidden', mode !== 'create');
    $('#ws-modal').showModal();
  }

  // The currency most likely in use where this computer is
  function localCurrency() {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const region = navigator.language.split('-')[1] || '';
    const byZone = [[/^Asia\/(Kolkata|Calcutta)$/, 'INR'], [/^Asia\/Karachi$/, 'PKR'], [/^Asia\/Dubai$/, 'AED'], [/^Europe\/London$/, 'GBP'], [/^Australia\//, 'AUD'], [/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|Regina|St_Johns|Montreal)$/, 'CAD'], [/^Europe\/(Paris|Berlin|Madrid|Rome|Amsterdam|Brussels|Vienna|Dublin|Lisbon|Athens|Helsinki)$/, 'EUR']];
    return byZone.find(([re]) => re.test(zone))?.[1] || { IN: 'INR', PK: 'PKR', AE: 'AED', GB: 'GBP', AU: 'AUD', CA: 'CAD', DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', IE: 'EUR' }[region] || 'USD';
  }

  function fillCurrencies() {
    for (const pick of $$('.currency-pick')) {
      pick.replaceChildren(...Array.from($('#setting-ws-currency').options, (o) => o.cloneNode(true)));
      pick.value = localCurrency();
    }
  }

  async function createOrJoinWorkspace(mode, value, currency) {
    const result =
      mode === 'create'
        ? await api('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: value, currency }) })
        : await api('/api/workspaces/join', { method: 'POST', body: JSON.stringify({ code: value }) });
    me = result;
    activeProjectId = '';
    activeBookId = '';
    wfProjectId = '';
    await enterApp(result.workspaceId);
    showToast(mode === 'create' ? `Created "${value}"` : 'Joined the workspace');
  }

  // Shown once: the server keeps only a scrambled copy
  async function showRecoveryCode(code, replaced = false) {
    const copy = await CGUI.prompt({
      title: replaced ? 'Save your new recovery code' : 'Save your recovery code',
      message: `${replaced ? 'Your old code no longer works. ' : ''}If you forget your password, this is how you get back in. Keep it somewhere safe: we can’t show it again.`,
      label: 'Recovery code',
      value: code,
      readOnly: true,
      confirmLabel: 'Copy code',
      cancelLabel: 'I’ve saved it',
    });
    if (copy === null) return;
    try {
      await navigator.clipboard.writeText(code);
      showToast('Recovery code copied. Paste it somewhere safe.', { duration: 6000 });
    } catch {
      await showRecoveryCode(code, replaced); // the browser refused: keep it on screen to write down
    }
  }

  function openSecurityModal() {
    $('#profile-popover').classList.add('hidden');
    $('#security-form').reset();
    $('#security-error').classList.add('hidden');
    $('#security-recovery-hint').textContent = me.account?.hasRecoveryCode
      ? 'Lost your code? Enter your current password above to get a new one. The old one stops working.'
      : 'You don’t have one yet, so a forgotten password would lock you out. Enter your current password above to get one.';
    $('#security-code-btn').textContent = me.account?.hasRecoveryCode ? 'Get a new code' : 'Get a recovery code';
    $('#security-modal').showModal();
  }

  function bindSecurityEvents() {
    const run = async (work) => {
      $('#security-error').classList.add('hidden');
      try {
        await work();
      } catch (err) {
        $('#security-error').textContent = err.message;
        $('#security-error').classList.remove('hidden');
      }
    };
    $('#security-btn').addEventListener('click', openSecurityModal);
    $('#close-security-modal').addEventListener('click', () => $('#security-modal').close());
    $('#security-form').addEventListener('submit', (e) => {
      e.preventDefault();
      run(async () => {
        if (!$('#security-new').value) throw new Error('Type a new password');
        await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ currentPassword: $('#security-current').value, newPassword: $('#security-new').value }) });
        $('#security-modal').close();
        showToast('Password changed');
      });
    });
    $('#security-code-btn').addEventListener('click', () => run(async () => {
      if (!$('#security-current').value) throw new Error('Enter your current password first');
      const { recoveryCode } = await api('/api/auth/recovery-code', { method: 'POST', body: JSON.stringify({ password: $('#security-current').value }) });
      const replaced = Boolean(me.account?.hasRecoveryCode);
      $('#security-modal').close();
      await showRecoveryCode(recoveryCode, replaced);
      await refreshMe();
    }));
  }

  function bindAuthEvents() {
    bindSecurityEvents();
    $('#auth-forgot-btn').addEventListener('click', () => setAuthMode(authMode === 'reset' ? 'login' : 'reset'));
    $$('.auth-tab').forEach((t) => t.addEventListener('click', () => setAuthMode(t.dataset.authTab)));
    $('#auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('#auth-error');
      errEl.classList.add('hidden');
      const btn = $('#auth-submit-btn');
      btn.disabled = true;
      try {
        const body = { email: $('#auth-email').value.trim(), password: $('#auth-password').value };
        if (authMode === 'signup') {
          body.name = $('#auth-name').value.trim();
          body.inviteCode = $('#auth-invite').value.trim() || undefined;
        }
        if (authMode === 'reset') {
          body.newPassword = body.password;
          delete body.password;
          body.code = $('#auth-recovery').value;
        }
        const url = { signup: '/api/auth/register', reset: '/api/auth/reset' }[authMode] || '/api/auth/login';
        const { recoveryCode, ...account } = await api(url, { method: 'POST', body: JSON.stringify(body) });
        me = account;
        if (body.inviteCode && pendingInviteCode()) clearInviteFromUrl();
        $('#auth-password').value = '';
        $('#auth-recovery').value = '';
        if (recoveryCode) await showRecoveryCode(recoveryCode, authMode === 'reset');
        await enterApp();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });
    $('#auth-show-password').addEventListener('click', (e) => {
      const field = $('#auth-password');
      const show = field.type === 'password';
      field.type = show ? 'text' : 'password';
      e.currentTarget.setAttribute('aria-pressed', String(show));
      e.currentTarget.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      e.currentTarget.replaceChildren(CGUI.icon(show ? 'eyeOff' : 'eye', 18));
      field.focus();
    });
    const showWsError = (err) => {
      $('#ws-error').textContent = err.message;
      $('#ws-error').classList.remove('hidden');
    };
    fillCurrencies();
    $('#create-ws-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await createOrJoinWorkspace('create', $('#create-ws-name').value.trim(), $('#create-ws-currency').value); } catch (err) { showWsError(err); }
    });
    $('#join-ws-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await createOrJoinWorkspace('join', $('#join-ws-code').value.trim()); } catch (err) { showWsError(err); }
    });
    const logout = async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      me = { account: null, workspaces: [] };
      activeUserId = '';
      $('#profile-popover').classList.add('hidden');
      setAuthMode('login');
      showAuthScreen('login');
    };
    $('#logout-btn').addEventListener('click', logout);
    $('#auth-logout-btn').addEventListener('click', logout);
    $('#workspace-select').addEventListener('change', (e) => switchWorkspace(e.target.value).catch((err) => showToast(err.message)));
    $('#invite-btn').addEventListener('click', () => openInviteModal());
    $('#new-workspace-btn').addEventListener('click', () => openWorkspaceModal('create'));
    $('#join-workspace-btn').addEventListener('click', () => openWorkspaceModal('join'));
    $('#close-ws-modal').addEventListener('click', () => $('#ws-modal').close());
    $('#ws-modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const value = $('#ws-modal-input').value.trim();
      if (!value) return;
      try {
        await createOrJoinWorkspace(wsModalMode, value, $('#ws-modal-currency').value);
        $('#ws-modal').close();
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#close-invite-modal').addEventListener('click', () => $('#invite-modal').close());
    $('#copy-invite-link-btn').addEventListener('click', async () => {
      const link = inviteLink($('#invite-code').textContent);
      try {
        await navigator.clipboard.writeText(link);
        showToast('Invite link copied');
      } catch {
        CGUI.prompt({ title: 'Copy this invite link', value: link, readOnly: true, confirmLabel: 'Done' });
      }
    });
    $('#regen-invite-btn').addEventListener('click', async () => {
      if (!(await CGUI.confirm({ title: 'Make a new invite code?', message: 'The current code and link stop working.', confirmLabel: 'Make new code' }))) return;
      try {
        await api(`/api/workspaces/${activeWorkspaceId}/invite`, { method: 'POST' });
        await openInviteModal();
        showToast('New invite code ready');
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  async function boot() {
    const invite = pendingInviteCode();
    if (invite) {
      $('#auth-invite').value = invite;
      setAuthMode('signup');
    } else {
      setAuthMode('login');
    }
    try {
      me = await api('/api/auth/me', { method: 'GET' });
    } catch (err) {
      if (err.offline) {
        showAuthScreen('login');
        $('#auth-error').textContent = `${err.message} Trying again…`;
        $('#auth-error').classList.remove('hidden');
        setTimeout(boot, 4000);
        return;
      }
      me = { account: null, workspaces: [] };
    }
    if (me.account) await enterApp();
    else showAuthScreen('login');
  }

  async function loadInitialState() {
    const data = await api('/api/state', { method: 'GET' });
    activeUserId = data.me?.userId || activeUserId;
    applyState(data);
    connectEvents();
    refreshMe().catch(() => {});
    sendPresenceHeartbeat();
  }

  function applyState(nextState) {
    serverState = nextState;
    state = withoutHidden(nextState);
    if (!state.projects.some((p) => p.id === activeProjectId)) {
      activeProjectId = state.projects[0]?.id || '';
      if (activeProjectId) localStorage.setItem('cg_project_id', activeProjectId);
    }
    if (!state.books.some((b) => b.id === activeBookId)) {
      activeBookId = state.books[0]?.id || '';
      if (activeBookId) localStorage.setItem('cg_book_id', activeBookId);
    }
    renderAll();
  }

  function showConnPill() {
    clearTimeout(connPillTimer);
    connPillTimer = setTimeout(() => {
      $('#conn-pill').textContent = navigator.onLine ? 'Reconnecting…' : 'You’re offline';
      $('#conn-pill').classList.remove('hidden');
    }, navigator.onLine ? 1500 : 0); // ignore brief blips
  }

  // Changes made by others while the connection was down
  async function catchUp() {
    try { applyState(await api('/api/state', { method: 'GET' })); } catch {}
  }

  window.addEventListener('offline', () => { if (eventSource) showConnPill(); });
  window.addEventListener('online', () => { if (eventSource) { connectEvents(); catchUp(); } });

  function connectEvents() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    const qs = new URLSearchParams({ clientId, workspaceId: activeWorkspaceId });
    eventSource = new EventSource(`/api/events?${qs.toString()}`);

    const dot = $('#live-status-dot');
    const txt = $('#live-status-text');


    let dropped = false;
    eventSource.onerror = () => {
      dropped = true;
      dot.classList.remove('connected');
      txt.textContent = 'Reconnecting';
      showConnPill();
      // The browser retries a lost connection itself, but gives up when the server answers with an error
      if (eventSource?.readyState === EventSource.CLOSED) {
        const closed = eventSource;
        setTimeout(() => { if (eventSource === closed) { connectEvents(); catchUp(); } }, 5000);
      }
    };
    eventSource.onopen = () => {
      if (dropped) catchUp();
      dropped = false;
      CG.emit('connected');
    };

    eventSource.addEventListener('sync', (evt) => {
      try {
        applyState(JSON.parse(evt.data));
      } catch {}
    });

    eventSource.addEventListener('presence', (evt) => {
      try {
        const data = JSON.parse(evt.data);
        state.onlineUserIds = data.onlineUserIds || [];
        state.places = data.places || {};
        renderPresence();
        CG.emit('presence');
      } catch {}
    });

    for (const name of FORWARDED_EVENTS) {
      eventSource.addEventListener(name, (evt) => {
        try {
          CG.emit(`sse:${name}`, JSON.parse(evt.data));
        } catch {}
      });
    }
    eventSource.onopen = () => {
      dot.classList.add('connected');
      txt.textContent = 'Up to date';
      clearTimeout(connPillTimer);
      $('#conn-pill').classList.add('hidden');
      CG.emit('connected');
      if (deskPlace) sendPresenceHeartbeat();
    };

    eventSource.addEventListener('reel_sync', (evt) => {
      try {
        const { reelState } = JSON.parse(evt.data);
        if (reelState?.projectId) {
          state.reelStates = state.reelStates || {};
          state.reelStates[reelState.projectId] = reelState;
          if (reelState.projectId === activeProjectId) {
            renderReelsTheater({ applyPlayback: true });
          }
        }
      } catch {}
    });

    eventSource.addEventListener('reel_react', (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if (data.projectId === activeProjectId) {
          spawnFloatingEmoji(data.emoji || 'Like');
        }
      } catch {}
    });
  }

  let deskPlace = '';
  async function sendPresenceHeartbeat() {
    if (!activeUserId) return;
    try {
      await api('/api/presence', {
        method: 'POST',
        body: JSON.stringify({ clientId, place: deskPlace }),
      });
    } catch {}
  }

  function setActivePool(poolName) {
    activePool = poolName;
    localStorage.setItem('cg_pool', poolName);
    $$('.pool-icon-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.pool === poolName));
    $$('.pool-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `pool-${poolName}`));
  }

  function switchProject(projectId) {
    activeProjectId = projectId;
    localStorage.setItem('cg_project_id', projectId);
    replyToId = '';
    attachedImageId = '';
    loadedReelKey = '';
    bookPage = 1;
    updateReplyAndAttachBars();
    renderAll();
  }

  function setBookCoverOpen(isOpen) {
    bookCoverOpen = Boolean(isOpen);
    sessionStorage.setItem('cg_book_open', bookCoverOpen ? '1' : '0');
    const bookEl = $('#ledger-book');
    if (bookEl) {
      bookEl.classList.toggle('cover-closed', !bookCoverOpen);
      bookEl.style.transform = '';
    }
    updateToggleAllCoversBtn();
  }

  function switchBook(bookId) {
    activeBookId = bookId;
    localStorage.setItem('cg_book_id', bookId);
    bookPage = 1;
    resetAccountForm();
    const bookEl = $('#ledger-book');
    if (bookEl) {
      bookEl.classList.remove('book-switching');
      void bookEl.offsetWidth;
      bookEl.classList.add('book-switching');
      setTimeout(() => bookEl.classList.remove('book-switching'), 580);
    }
    renderAccountBook();
  }

  function renderProfileAndProjects() {
    $('#workspace-title').textContent = state.workspace?.name || 'Common Ground';
    const current = getUser(activeUserId);
    $('#profile-fab-initials').textContent = current.name.slice(0, 2).toUpperCase();
    $('#profile-fab-btn').style.background = current.color || '#242b2e';
    $('#profile-fab-btn').title = `${current.name}: account and settings`;
    $('#quick-actor-label').textContent = `Posting as ${current.name}`;
    $('#appbar-workspace').textContent = state.workspace?.name || 'Common Ground';
    document.title = `${getActiveProject().name} · ${state.workspace?.name || 'Common Ground'}`;

    renderAccountMenu();

    const pillsWrap = $('#project-pills');
    pillsWrap.innerHTML = '';
    for (const p of state.projects) {
      pillsWrap.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: `project-pill ${p.id === activeProjectId ? 'active' : ''}`,
            'aria-current': p.id === activeProjectId ? 'true' : undefined,
            onclick: () => switchProject(p.id),
          },
          [el('span', { class: 'project-dot', style: `background:${p.color}` }), el('span', { text: p.name })]
        )
      );
    }

    renderPresence();
    populateUserDropdowns();
  }

  function renderPresence() {
    const strip = $('#presence-strip');
    strip.innerHTML = '';
    const onlineSet = new Set(state.onlineUserIds || []);
    const people = $('#appbar-people');
    people.innerHTML = '';
    const others = state.users.filter((u) => u.id !== activeUserId && onlineSet.has(u.id));
    for (const u of others.slice(0, 4)) {
      people.appendChild(el('span', { class: 'mini-avatar sm', style: `background:${u.color}`, title: `${u.name} is online`, text: u.name.slice(0, 2).toUpperCase() }));
    }
    if (others.length > 4) people.appendChild(el('span', { class: 'mini-avatar sm more', title: others.slice(4).map((u) => u.name).join(', '), text: `+${others.length - 4}` }));
    for (const u of state.users) {
      const isOnline = onlineSet.has(u.id) || u.id === activeUserId;
      strip.appendChild(
        el(
          'span',
          {
            class: `presence-chip ${isOnline ? 'online' : ''}`,
            title: `${u.name} (${isOnline ? 'Online' : 'Offline'})`,
          },
          [el('span', { class: 'dot', style: `background:${u.color}` }), el('span', { text: u.name })]
        )
      );
    }
  }

  function populateUserDropdowns() {
    const syncSelect = (selectEl, firstOptionLabel, currentVal) => {
      if (!selectEl) return;
      const prev = currentVal !== undefined ? currentVal : selectEl.value;
      selectEl.innerHTML = '';
      if (firstOptionLabel !== null) {
        selectEl.appendChild(el('option', { value: firstOptionLabel.value, text: firstOptionLabel.text }));
      }
      for (const u of state.users) {
        selectEl.appendChild(el('option', { value: u.id, text: u.name }));
      }
      if (prev && Array.from(selectEl.options).some((o) => o.value === prev)) {
        selectEl.value = prev;
      }
    };

    syncSelect($('#todo-assignee'), { value: '', text: 'Anyone' });
    syncSelect($('#acc-filter-member'), { value: 'all', text: 'Everyone' });
    syncSelect($('#acc-member'), null, $('#acc-member')?.value || activeUserId);
  }

  // CENTER HERO: KPIs + WEEK STRIP + COLLABORATORS
  function renderCenterHero() {
    const current = getUser(activeUserId);
    const proj = getActiveProject();
    const hour = new Date().getHours();
    const partOfDay = hour < 5 ? 'evening' : hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
    // The greeting itself is shown on the desk
    const greeting = `Good ${partOfDay}, ${current.name.split(' ')[0]}`;
    $('#hero-greeting').dataset.greeting = greeting;
    $('#hero-greeting').textContent = 'Overview';

    const projNotes = state.notes.filter((n) => n.projectId === proj.id);
    const projPoints = projNotes.reduce((sum, n) => sum + (n.points?.length || 0), 0);
    const projTodos = state.todos.filter((t) => t.projectId === proj.id);

    $('#kpi-sticky-points').textContent = String(projPoints);
    $('#kpi-todos-open').textContent = String(projTodos.filter((t) => !t.done).length);
    $('#kpi-todos-done').textContent = String(projTodos.filter((t) => t.done).length);

    const strip = $('#week-strip');
    strip.innerHTML = '';
    const anchor = new Date();
    const dayIdx = (anchor.getDay() + 6) % 7;
    const monday = new Date(anchor);
    monday.setDate(anchor.getDate() - dayIdx);

    const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const iso = isoDate(d);
      strip.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: `day-pill ${iso === selectedDate ? 'active' : ''} ${iso === isoDate(new Date()) ? 'today' : ''}`,
            'aria-pressed': String(iso === selectedDate),
            onclick: () => selectCalendarDate(iso),
          },
          [
            el('strong', { text: String(d.getDate()) }),
            el('span', { text: dayNames[i] }),
          ]
        )
      );
    }

    const teamGrid = $('#team-cards-grid');
    teamGrid.innerHTML = '';
    for (const u of state.users.filter((x) => !x.isAgent)) {
      const count =
        state.notes.filter((n) => n.createdBy === u.id).length +
        state.todos.filter((t) => t.createdBy === u.id || t.assigneeId === u.id).length +
        state.discussions.filter((d) => d.userId === u.id).length +
        state.accounts.filter((a) => a.memberId === u.id).length;

      teamGrid.appendChild(
        el(
          'div',
          {
            class: `team-member-card ${u.id === activeUserId ? 'active' : ''}`,
            title: u.accountId ? 'Workspace member' : 'Member without a login',
          },
          [
            el('div', { class: 'team-member-left' }, [
              el('div', { class: 'team-avatar', style: `background:${u.color}`, text: u.name.slice(0, 2).toUpperCase() }),
              el('div', { class: 'team-member-info' }, [
                el('strong', { text: u.name }),
                el('span', { text: `${u.role || 'Member'} · ${count} ${count === 1 ? 'item' : 'items'}` }),
              ]),
            ]),
            (state.onlineUserIds || []).includes(u.id) || u.id === activeUserId ? el('span', { class: 'online-dot', title: 'Online' }) : null,
          ]
        )
      );
    }
  }

  // LEFT: STICKY NOTES (big, animated, flippable)
  const noteStamps = new Map(); // noteId -> { updatedAt, pointIds:Set }
  const flippedNotes = new Set();
  let notesRenderedOnce = false;

  function renderStickyNotes() {
    const scopeBtn = $('#notes-scope-btn');
    scopeBtn.textContent = notesProjectOnly ? 'This project' : 'All projects';
    scopeBtn.classList.toggle('active', notesProjectOnly);

    const visibleNotes = state.notes
      .filter((n) => !notesProjectOnly || n.projectId === activeProjectId)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));

    $('#badge-notes').textContent = String(visibleNotes.length);

    const wall = $('#notes-grid');
    const focused = document.activeElement;
    const focusedNoteId = focused && wall.contains(focused) ? focused.dataset.noteInput : '';
    const drafts = new Map($$('#notes-grid [data-note-input]').filter((i) => i.value).map((i) => [i.dataset.noteInput, i.value]));
    wall.innerHTML = '';
    if (visibleNotes.length === 0) {
      wall.appendChild(CGUI.emptyState({ icon: 'note', title: 'No notes yet', hint: 'Jot down an idea and everyone sees it straight away.', actionLabel: 'New note', onAction: () => $('#toggle-new-sticky-btn').click() }));
      notesRenderedOnce = true;
      return;
    }

    visibleNotes.forEach((note, index) => {
      const prev = noteStamps.get(note.id);
      const isNew = !prev;
      const isChanged = prev && prev.updatedAt !== note.updatedAt;
      const prevPointIds = prev ? prev.pointIds : new Set();

      const tintClass = `tint-${note.color || 'amber'}`;
      const pointsList = el('ul', { class: 'sticky-points-list' });

      for (const pt of note.points || []) {
        const starBtn = el('button', {
          type: 'button',
          class: `point-star ${pt.highlighted ? 'highlighted' : ''}`,
          text: pt.highlighted ? '★' : '☆',
          title: 'Highlight point',
          onclick: async () => {
            const nextPoints = note.points.map((p) => (p.id === pt.id ? { ...p, highlighted: !p.highlighted } : p));
            await updateNotePoints(note.id, nextPoints);
          },
        });
        const removePtBtn = el('button', {
          type: 'button',
          class: 'point-remove',
          icon: 'close',
          title: 'Remove point',
          onclick: async () => {
            const nextPoints = note.points.filter((p) => p.id !== pt.id);
            await updateNotePoints(note.id, nextPoints);
          },
        });
        const isNewPoint = !isNew && notesRenderedOnce && !prevPointIds.has(pt.id);
        pointsList.appendChild(
          el('li', { class: `sticky-point-row ${isNewPoint ? 'anim-point-in' : ''}` }, [
            starBtn,
            el('span', { class: `point-text ${pt.highlighted ? 'highlighted' : ''}`, text: pt.text }),
            removePtBtn,
          ])
        );
      }

      const addPtInput = el('input', { type: 'text', placeholder: 'Add a point', 'aria-label': 'Add a point', maxlength: 1000, 'data-note-input': note.id });
      addPtInput.value = drafts.get(note.id) || '';
      const addPtForm = el(
        'form',
        {
          class: 'sticky-add-point-form',
          onsubmit: async (e) => {
            e.preventDefault();
            const val = addPtInput.value.trim();
            if (!val) return;
            const nextPoints = [...(note.points || []), { text: val, highlighted: false }];
            addPtInput.value = '';
            await updateNotePoints(note.id, nextPoints);
          },
        },
        [addPtInput, el('button', { type: 'submit', class: 'sticky-icon-btn', title: 'Add point', icon: 'plus' })]
      );

      const card = el('article', { class: `sticky-note ${tintClass} ${flippedNotes.has(note.id) ? 'flipped' : ''}` });

      const flipCard = () => {
        card.classList.remove('anim-enter', 'anim-changed');
        void card.offsetWidth; // restart the animation
        card.classList.add('anim-changed');
        setTimeout(() => {
          if (flippedNotes.has(note.id)) flippedNotes.delete(note.id);
          else flippedNotes.add(note.id);
          card.classList.toggle('flipped', flippedNotes.has(note.id));
        }, 400);
      };

      const tools = el('div', { class: 'sticky-tools' }, [
        el('button', {
          type: 'button',
          class: 'sticky-icon-btn',
          title: note.pinned ? 'Unpin' : 'Pin to top',
          icon: 'pin',
          'aria-pressed': String(Boolean(note.pinned)),
          onclick: async () => {
            try {
              await api(`/api/notes/${note.id}`, { method: 'PATCH', body: JSON.stringify({ pinned: !note.pinned }) });
            } catch (err) {
              showToast(err.message);
            }
          },
        }),
        el('button', { type: 'button', class: 'sticky-icon-btn', title: 'Details and color', icon: 'flip', onclick: flipCard }),
        el('button', {
          type: 'button',
          class: 'sticky-icon-btn',
          title: 'Delete note',
          icon: 'trash',
          onclick: async () => {
            card.classList.add('anim-out');
            await new Promise((r) => setTimeout(r, 260));
            deleteWithUndo(note.id, `/api/notes/${note.id}`, 'Note deleted');
          },
        }),
      ]);

      const titleEl = el('h3', { text: note.title, title: 'Double-click to rename' });
      titleEl.addEventListener('dblclick', async () => {
        const next = await CGUI.prompt({ title: 'Rename note', value: note.title, maxLength: 140, confirmLabel: 'Rename' });
        if (next && next.trim() && next.trim() !== note.title) {
          try {
            await api(`/api/notes/${note.id}`, { method: 'PATCH', body: JSON.stringify({ title: next.trim() }) });
          } catch (err) {
            showToast(err.message);
          }
        }
      });

      const front = el('div', { class: 'sticky-front' }, [
        el('div', { class: 'sticky-top' }, [
          el('div', { class: 'sticky-title-row' }, [note.pinned ? el('span', { class: 'sticky-pin' }) : null, titleEl]),
          tools,
        ]),
        pointsList,
        addPtForm,
        el('div', { class: 'sticky-footer' }, [
          authorBadge(note.updatedBy || note.createdBy),
          el('span', { text: formatRelativeTime(note.updatedAt) }),
        ]),
      ]);

      const colorRow = el(
        'div',
        { class: 'sticky-color-row' },
        ['amber', 'mint', 'sky', 'rose'].map((c) =>
          el('button', {
            type: 'button',
            class: `sticky-color-dot c-${c}`,
            title: `Make it ${c}`,
            onclick: async () => {
              try {
                await api(`/api/notes/${note.id}`, { method: 'PATCH', body: JSON.stringify({ color: c }) });
              } catch (err) {
                showToast(err.message);
              }
            },
          })
        )
      );

      const back = el('div', { class: 'sticky-back' }, [
        el('div', { class: 'sticky-top' }, [
          el('strong', { text: 'Note details' }),
          el('div', { class: 'sticky-tools' }, [
            el('button', { type: 'button', class: 'sticky-icon-btn', title: 'Turn back', icon: 'flip', onclick: flipCard }),
          ]),
        ]),
        el('dl', {}, [
          el('dt', { text: 'Title' }), el('dd', { text: note.title }),
          el('dt', { text: 'Created' }), el('dd', { text: `${getUser(note.createdBy).name} · ${formatRelativeTime(note.createdAt)}` }),
          el('dt', { text: 'Edited' }), el('dd', { text: `${getUser(note.updatedBy || note.createdBy).name} · ${formatRelativeTime(note.updatedAt)}` }),
          el('dt', { text: 'Points' }), el('dd', { text: `${(note.points || []).length} (${(note.points || []).filter((p) => p.highlighted).length} starred)` }),
          el('dt', { text: 'Tags' }),
          el('dd', {}, (note.tags || []).length ? note.tags.map((t) => el('span', { class: 'sticky-tag', text: t })) : [el('span', { text: '—' })]),
        ]),
        colorRow,
      ]);

      const spineDeco = el('div', { class: 'sticky-spine-line', 'aria-hidden': 'true' });
      const dappleDeco = el('div', { class: 'sticky-dapple', 'aria-hidden': 'true' });
      const peekDeco = (note.tags && note.tags.length > 0)
        ? el('span', { class: 'sticky-peek-tag', text: note.tags[0] })
        : null;

      card.append(spineDeco, dappleDeco, ...(peekDeco ? [peekDeco] : []), front, back);

      card.addEventListener('mousemove', (e) => {
        const r = card.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width - 0.5;
        const ny = (e.clientY - r.top) / r.height - 0.5;
        card.style.transform = `perspective(800px) rotateX(${(-ny * 3).toFixed(2)}deg) rotateY(${(nx * 4).toFixed(2)}deg) translateY(-2px)`;
      });
      card.addEventListener('mouseleave', () => {
        card.style.transform = '';
      });

      if (isNew) {
        card.classList.add('anim-enter');
        card.style.animationDelay = notesRenderedOnce ? '0ms' : `${Math.min(index, 10) * 60}ms`;
      } else if (isChanged) {
        card.classList.add('anim-changed');
      }
      card.addEventListener('animationend', () => {
        card.classList.remove('anim-enter', 'anim-changed');
        card.style.animationDelay = '';
      });

      wall.appendChild(card);
      noteStamps.set(note.id, { updatedAt: note.updatedAt, pointIds: new Set((note.points || []).map((p) => p.id)) });
      if (focusedNoteId === note.id) addPtInput.focus();
    });
    notesRenderedOnce = true;
  }

  async function updateNotePoints(noteId, points) {
    try {
      await api(`/api/notes/${noteId}`, {
        method: 'PATCH',
        body: JSON.stringify({ points }),
      });
    } catch (err) {
      showToast(err.message);
    }
  }

  // LEFT POOL: IMAGES, DOCUMENTS, REELS
  function openLightbox(img) {
    $('#lightbox-img').src = img.url;
    $('#lightbox-img').alt = img.caption || img.originalName;
    $('#lightbox-title').textContent = img.caption || img.originalName;
    const uploader = getUser(img.createdBy);
    $('#lightbox-meta').textContent = `Uploaded by ${uploader.name} · ${formatRelativeTime(img.createdAt)}`;
    $('#lightbox-download').href = img.url;
    $('#lightbox-download').setAttribute('download', img.originalName);
    $('#lightbox-modal').showModal();
  }

  function renderMediaPool() {
    // Images
    const projImages = state.images.filter((img) => img.projectId === activeProjectId);
    $('#badge-images').textContent = String(projImages.length);
    const imgGrid = $('#images-grid');
    imgGrid.innerHTML = '';
    if (projImages.length === 0) {
      imgGrid.appendChild(CGUI.emptyState({ icon: 'image', title: 'No images yet', hint: 'Drop images anywhere on the page to share them.' }));
    } else {
      for (const img of projImages) {
        imgGrid.appendChild(
          el('article', { class: 'polaroid-card' }, [
            el('div', { class: 'polaroid-thumb', onclick: () => openLightbox(img) }, [
              el('img', { src: img.url, alt: img.caption || img.originalName, loading: 'lazy' }),
            ]),
            el('div', { class: 'polaroid-caption', text: img.caption || img.originalName }),
            el('div', { class: 'polaroid-actions' }, [
              el('button', {
                type: 'button',
                class: 'disc-action-btn',
                icon: 'chat',
                title: 'Send to the discussion',
                onclick: () => {
                  attachedImageId = img.id;
                  updateReplyAndAttachBars();
                  $('#discussion-input').focus();
                },
              }),
              el('button', {
                type: 'button',
                class: 'btn btn-danger btn-sm',
                icon: 'close',
                title: 'Delete',
                onclick: (e) => {
                  e.stopPropagation();
                  deleteWithUndo(img.id, `/api/images/${img.id}`, 'Image deleted');
                },
              }),
            ]),
          ])
        );
      }
    }

    // Documents
    const projDocs = (state.documents || []).filter((d) => d.projectId === activeProjectId);
    $('#badge-docs').textContent = String(projDocs.length);
    const docsList = $('#docs-list');
    docsList.innerHTML = '';
    if (projDocs.length === 0) {
      docsList.appendChild(CGUI.emptyState({ tag: 'li', icon: 'folder', title: 'No files yet', hint: 'Drop Word, PowerPoint, PDF or any other file here.' }));
    } else {
      for (const doc of projDocs) {
        docsList.appendChild(
          el('li', { class: 'doc-row' }, [
            el('span', { class: 'doc-badge', text: doc.ext || 'DOC' }),
            el('div', { class: 'doc-meta' }, [
              el('strong', { text: doc.title }),
              el('span', { class: 'muted-text', text: `${formatBytes(doc.size)} · ${getUser(doc.createdBy).name}` }),
            ]),
            /^(DOCX|PPTX)$/i.test(doc.ext || '')
              ? el('button', {
                  type: 'button',
                  class: 'btn btn-accent btn-sm',
                  text: 'Edit together',
                  title: 'Open a shared, editable copy everyone can change',
                  onclick: async () => {
                    try {
                      showToast('Opening for shared editing…');
                      const { file } = await api('/api/files/from-document', { method: 'POST', body: JSON.stringify({ documentId: doc.id }) });
                      CG.emit('open-file', file.id);
                    } catch (err) {
                      showToast(err.message);
                    }
                  },
                })
              : null,
            el('a', { href: doc.url, target: '_blank', rel: 'noopener', class: 'btn btn-ghost btn-sm', text: 'Open' }),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              icon: 'close',
              title: 'Delete',
              onclick: (e) => {
                e.stopPropagation();
                deleteWithUndo(doc.id, `/api/documents/${doc.id}`, 'File deleted');
              },
            }),
          ])
        );
      }
    }

    // Reels in Pool
    const projReels = (state.reels || []).filter((r) => r.projectId === activeProjectId);
    $('#badge-reels').textContent = String(projReels.length);
    const poolReelsList = $('#pool-reels-list');
    poolReelsList.innerHTML = '';
    if (projReels.length === 0) {
      poolReelsList.appendChild(CGUI.emptyState({ tag: 'li', icon: 'video', title: 'No videos yet', hint: 'Paste a link or upload one to watch together.' }));
    } else {
      for (const reel of projReels) {
        poolReelsList.appendChild(
          el('li', { class: 'doc-row' }, [
            el('span', { class: 'doc-badge', text: reel.sourceType === 'upload' ? 'MP4' : 'REEL' }),
            el('div', { class: 'doc-meta' }, [
              el('strong', { text: reel.title }),
              el('span', { class: 'muted-text', text: getUser(reel.createdBy).name }),
            ]),
            el('button', {
              type: 'button',
              class: 'btn btn-accent btn-sm',
              text: 'Watch',
              onclick: () => {
                toggleReelsTheater(true);
                sendReelSync({ activeReelId: reel.id, playing: true, currentTime: 0 });
              },
            }),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              icon: 'close',
              title: 'Delete',
              onclick: (e) => {
                e.stopPropagation();
                deleteWithUndo(reel.id, `/api/reels/${reel.id}`, 'Video deleted');
              },
            }),
          ])
        );
      }
    }
  }

  // TO-DO LIST PAD
  // { text, tone } for a due date: overdue, today or later
  function describeDue(dueDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate || '')) return { text: '', tone: '' };
    const today = isoDate(new Date());
    if (dueDate < today) return { text: 'Overdue', tone: 'late' };
    if (dueDate === today) return { text: 'Today', tone: 'today' };
    if (dueDate === isoDate(new Date(Date.now() + 86400000))) return { text: 'Tomorrow', tone: '' };
    return { text: new Date(`${dueDate}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }), tone: '' };
  }

  function dueControl(todo) {
    const due = describeDue(todo.dueDate);
    const input = el('input', { type: 'date', class: 'todo-due-input', value: todo.dueDate || '', tabindex: '-1', 'aria-hidden': 'true' });
    input.addEventListener('change', async () => {
      try {
        await api(`/api/todos/${todo.id}`, { method: 'PATCH', body: JSON.stringify({ dueDate: input.value }) });
      } catch (err) {
        showToast(err.message);
      }
    });
    return el('span', { class: 'todo-due-wrap' }, [
      el('button', {
        type: 'button',
        class: `todo-due ${todo.done ? '' : due.tone} ${due.text ? '' : 'unset'}`,
        icon: 'calendar',
        text: due.text,
        title: due.text ? 'Change due date' : 'Add a due date',
        'aria-label': due.text ? `Due ${due.text}. Change date` : `Add a due date to “${todo.title}”`,
        onclick: () => { try { input.showPicker(); } catch { input.focus(); } },
      }),
      input,
    ]);
  }

  // What this person still has to do in every project: given to them, or added by them for nobody in particular
  function myWork() {
    const rank = { high: 0, medium: 1, low: 2 };
    return state.todos
      .filter((t) => !t.done && (t.assigneeId ? t.assigneeId === activeUserId : t.createdBy === activeUserId))
      .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1));
  }

  async function setTodoDone(todo, done) {
    const saved = await api(`/api/todos/${todo.id}`, { method: 'PATCH', body: JSON.stringify({ done, today: isoDate(new Date()) }) });
    const next = done && saved.todo?.next?.dueDate;
    return next ? `Done. Next one: ${describeDue(next).text}` : 'Done';
  }

  function todoRow(todo, showProject) {
    const cb = el('input', {
      type: 'checkbox',
      onchange: async () => {
        try {
          const message = await setTodoDone(todo, cb.checked);
          if (message !== 'Done') showToast(message);
        } catch (err) {
          cb.checked = !cb.checked;
          showToast(err.message);
        }
      },
    });
    cb.checked = Boolean(todo.done);
    cb.setAttribute('aria-label', `Mark “${todo.title}” as done`);

    const assigneeName = todo.assigneeId ? getUser(todo.assigneeId).name : '';
    const sub = todo.submission;
    const isOwner = me.workspaces.find((w) => w.id === activeWorkspaceId)?.role === 'owner';
    const canReview = sub && sub.status === 'submitted' && (isOwner || (todo.createdBy === activeUserId && sub.by !== activeUserId));
    const subLabel = sub ? { submitted: 'In review', approved: 'Approved', changes: 'Changes asked' }[sub.status] : '';
    const facts = [
      todo.dueDate ? dueControl(todo) : null,
      todo.repeat ? el('span', { class: 'todo-fact', icon: 'repeat', text: CGSmart.REPEATS[todo.repeat] }) : null,
      showProject ? el('span', { class: 'todo-fact', text: state.projects.find((p) => p.id === todo.projectId)?.name || '' }) : null,
    ].filter(Boolean);
    return el('li', { class: `todo-row ${todo.done ? 'done' : ''} ${sub ? 'has-submission' : ''}` }, [
      el('div', { class: 'todo-left' }, [
        cb,
        el('div', { class: 'todo-text-stack' }, [
          el('button', { type: 'button', class: 'todo-title', text: todo.title, title: 'Edit', onclick: () => CG.editTodo(todo) }),
          facts.length ? el('div', { class: 'todo-facts' }, facts) : null,
          sub
            ? el('button', {
                type: 'button',
                class: `submission-pill sub-${sub.status}`,
                title: 'See what was submitted',
                text: `${subLabel} · ${getUser(sub.by).name}`,
                onclick: () => openSubmissionModal(todo, 'view'),
              })
            : null,
        ]),
      ]),
      el('div', { class: 'btn-row' }, [
        todo.done || todo.dueDate ? null : dueControl(todo),
        el('span', { class: `priority-badge priority-${todo.priority}`, text: todo.priority }),
        assigneeName ? el('span', { class: `muted-text ${getUser(todo.assigneeId).isAgent ? 'agent-name' : ''}`, text: assigneeName }) : null,
        canReview
          ? el('button', { type: 'button', class: 'btn btn-accent btn-sm', text: 'Review', onclick: () => openSubmissionModal(todo, 'review') })
          : !todo.done && (!sub || sub.status === 'changes')
            ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Submit', title: 'Submit finished work for review', onclick: () => openSubmissionModal(todo, 'submit') })
            : null,
        el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          icon: 'close',
          title: 'Delete',
          onclick: (e) => {
            e.stopPropagation();
            deleteWithUndo(todo.id, `/api/todos/${todo.id}`, 'To-do deleted');
          },
        }),
      ]),
    ]);
  }

  function renderTodos() {
    const projectTodos = state.todos.filter((t) => t.projectId === activeProjectId);
    const doneCount = projectTodos.filter((t) => t.done).length;
    $('#badge-todos').textContent = String(projectTodos.filter((t) => !t.done).length);
    $('#todo-progress-label').textContent = `${doneCount}/${projectTodos.length}`;

    const filtered = todoFilter === 'mine' ? myWork() : projectTodos.filter((t) => (todoFilter === 'open' ? !t.done : todoFilter === 'done' ? t.done : true));

    const list = $('#todo-list');
    list.innerHTML = '';
    if (filtered.length === 0) {
      list.appendChild(CGUI.emptyState({
        tag: 'li',
        icon: 'check',
        title: { all: 'Nothing to do yet', open: 'All caught up', done: 'Nothing finished yet', mine: 'You’re all caught up' }[todoFilter],
        hint: { all: 'Add the first to-do for this project above.', mine: 'To-dos from every project show up here when they’re yours.' }[todoFilter] || '',
      }));
      return;
    }
    if (todoFilter !== 'mine') {
      list.append(...filtered.map((t) => todoRow(t, false)));
      return;
    }
    const today = isoDate(new Date());
    const soon = isoDate(CGSmart.addDays(new Date(), 7));
    const groups = [
      ['Overdue', (d) => d && d < today],
      ['Today', (d) => d === today],
      ['Next 7 days', (d) => d > today && d <= soon],
      ['Later', (d) => d > soon],
      ['No date', (d) => !d],
    ];
    for (const [name, fits] of groups) {
      const items = filtered.filter((t) => fits(t.dueDate || ''));
      if (items.length) list.append(el('li', { class: 'todo-group', text: name }), ...items.map((t) => todoRow(t, true)));
    }
  }

  // CENTER: INTERACTIVE WHITEBOARD WITH SHAPES & DRAWING
  // Everyone draws in the same 900 x 560 space, whatever size their panel is
  const WB_WIDTH = 900;
  const WB_HEIGHT = 560;

  function drawShapeItem(ctx, item) {
    ctx.save();
    ctx.strokeStyle = item.color || '#22272a';
    ctx.fillStyle = item.color || '#22272a';
    ctx.lineWidth = item.width || 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { type, x1, y1, x2, y2, points, text } = item;

    if ((type === 'pen' || type === 'eraser') && Array.isArray(points) && points.length > 0) {
      if (type === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.lineWidth = Math.max(14, (item.width || 3) * 4);
      }
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length - 1; i++) {
        ctx.quadraticCurveTo(points[i].x, points[i].y, (points[i].x + points[i + 1].x) / 2, (points[i].y + points[i + 1].y) / 2);
      }
      const last = points[points.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    } else if (type === 'rect') {
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    } else if (type === 'circle') {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const rx = Math.abs(x2 - x1) / 2;
      const ry = Math.abs(y2 - y1) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(2, rx), Math.max(2, ry), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (type === 'diamond') {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      ctx.beginPath();
      ctx.moveTo(cx, y1);
      ctx.lineTo(x2, cy);
      ctx.lineTo(cx, y2);
      ctx.lineTo(x1, cy);
      ctx.closePath();
      ctx.stroke();
    } else if (type === 'line') {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (type === 'arrow') {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = 12 + (item.width || 3);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
      ctx.stroke();
    } else if (type === 'text' && text) {
      ctx.font = `600 ${16 + (item.width || 3) * 2}px system-ui, sans-serif`;
      ctx.fillText(text, x1, y1);
    }
    ctx.restore();
  }

  function renderWhiteboard(previewItem = null) {
    const proj = getActiveProject();
    $('#wb-project-label').textContent = proj.name;
    const canvas = $('#wb-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const scale = Math.max(1, ((canvas.clientWidth || WB_WIDTH) / WB_WIDTH) * (window.devicePixelRatio || 1));
    const pixelWidth = Math.round(WB_WIDTH * scale);
    if (canvas.width !== pixelWidth) {
      canvas.width = pixelWidth;
      canvas.height = Math.round(WB_HEIGHT * scale);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, WB_WIDTH, WB_HEIGHT);

    const items = (state.whiteboard && state.whiteboard[proj.id]) || [];
    for (const item of items) {
      drawShapeItem(ctx, item);
    }
    if (previewItem) {
      drawShapeItem(ctx, previewItem);
    }
  }

  function getCanvasCoords(canvas, evt) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round(((evt.clientX - rect.left) / rect.width) * WB_WIDTH),
      y: Math.round(((evt.clientY - rect.top) / rect.height) * WB_HEIGHT),
    };
  }

  // CENTER: PER-PROJECT DISCUSSION
  function renderDiscussion() {
    const proj = getActiveProject();
    $('#active-project-color').style.background = proj.color || '#f39c12';
    $('#active-project-name').textContent = proj.name;
    $('#active-project-desc').textContent = proj.description || 'Shared discussion for this project.';

    const q = ($('#discussion-search').value || '').trim().toLowerCase();
    const messages = state.discussions.filter((d) => {
      if (d.projectId !== proj.id) return false;
      if (!q) return true;
      const author = getUser(d.userId).name.toLowerCase();
      return (d.text || '').toLowerCase().includes(q) || author.includes(q);
    });

    const pinnedMsgs = messages.filter((m) => m.pinned);
    const pinnedBar = $('#pinned-discussion-bar');
    if (pinnedMsgs.length > 0) {
      pinnedBar.classList.remove('hidden');
      pinnedBar.innerHTML = '';
      pinnedBar.appendChild(CGUI.icon('pin', 15));
      pinnedBar.appendChild(el('span', { text: pinnedMsgs[pinnedMsgs.length - 1].text || '[Image]' }));
    } else {
      pinnedBar.classList.add('hidden');
    }

    const feed = $('#discussion-feed');
    const wasNearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
    feed.innerHTML = '';

    if (messages.length === 0) {
      feed.appendChild(
        q
          ? CGUI.emptyState({ icon: 'search', title: 'No matches', hint: `Nothing in this discussion mentions “${q}”.` })
          : CGUI.emptyState({ icon: 'chat', title: 'Start the conversation', hint: `Messages here are shared with everyone in ${proj.name}.` })
      );
      return;
    }

    let previous = null;
    for (const msg of messages) {
      const follows = previous && previous.userId === msg.userId && !msg.replyToId && new Date(msg.createdAt) - new Date(previous.createdAt) < 300000;
      previous = msg;
      const replyTarget = msg.replyToId ? state.discussions.find((d) => d.id === msg.replyToId) : null;
      const attachedImg = msg.imageId ? state.images.find((i) => i.id === msg.imageId) : null;

      feed.appendChild(
        el(
          'article',
          { onclick: (e) => { if (!e.target.closest('button, img, a')) e.currentTarget.classList.toggle('show-actions'); }, class: `disc-message ${follows ? 'follows' : ''} ${msg.userId === activeUserId ? 'self' : ''} ${msg.pinned ? 'pinned' : ''}` },
          [
            el('span', { class: 'disc-avatar', style: `background:${getUser(msg.userId).color}`, 'aria-hidden': 'true', text: getUser(msg.userId).isAgent ? 'AI' : getUser(msg.userId).name.slice(0, 2).toUpperCase() }),
            el('div', { class: 'disc-msg-top' }, [
              authorBadge(msg.userId),
              el('span', { class: 'muted-text', text: formatRelativeTime(msg.createdAt) }),
            ]),
            replyTarget
              ? el('div', {
                  class: 'disc-reply-quote',
                  text: `↩ ${getUser(replyTarget.userId).name}: ${(replyTarget.text || '[Image]').slice(0, 80)}`,
                })
              : null,
            msg.text
              ? el('div', { class: 'disc-msg-text' }, [
                  ...CGSmart.mentions(msg.text, state.users.filter((u) => u.accountId)).map((p) => (p.ids ? el('span', { class: `mention ${p.ids.includes(activeUserId) ? 'me' : ''}`, text: p.text }) : p.text)),
                  msg.editedAt ? el('span', { class: 'disc-edited', text: 'Edited', title: `Edited ${new Date(msg.editedAt).toLocaleString()}` }) : null,
                ])
              : null,
            attachedImg
              ? el('img', {
                  src: attachedImg.url,
                  alt: attachedImg.caption || attachedImg.originalName,
                  class: 'disc-msg-img',
                  onclick: () => openLightbox(attachedImg),
                })
              : null,
            el('div', { class: 'disc-msg-actions', role: 'group', 'aria-label': 'Message actions' }, [
              el('button', {
                type: 'button',
                class: 'disc-action-btn',
                icon: 'reply',
                title: 'Reply',
                onclick: () => {
                  replyToId = msg.id;
                  updateReplyAndAttachBars();
                  $('#discussion-input').focus();
                },
              }),
              el('button', {
                type: 'button',
                class: 'disc-action-btn',
                icon: 'pin',
                title: msg.pinned ? 'Unpin' : 'Pin',
                'aria-pressed': String(Boolean(msg.pinned)),
                onclick: async () => {
                  try {
                    await api(`/api/discussions/${msg.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ pinned: !msg.pinned }),
                    });
                  } catch (err) {
                    showToast(err.message);
                  }
                },
              }),
              msg.text
                ? el('button', {
                    type: 'button',
                    class: 'disc-action-btn',
                    icon: 'note',
                    title: 'Save as a note',
                    onclick: async () => {
                      try {
                        await api('/api/notes', {
                          method: 'POST',
                          body: JSON.stringify({
                            projectId: activeProjectId,
                            title: `From ${getUser(msg.userId).name}`,
                            points: [{ text: msg.text.slice(0, 300), highlighted: true }],
                            color: 'amber',
                            pinned: true,
                          }),
                        });
                        showToast('Saved as a note');
                      } catch (err) {
                        showToast(err.message);
                      }
                    },
                  })
                : null,
              msg.text
                ? el('button', {
                    type: 'button',
                    class: 'disc-action-btn',
                    icon: 'todo',
                    title: 'Turn into a to-do',
                    onclick: async () => {
                      try {
                        await api('/api/todos', {
                          method: 'POST',
                          body: JSON.stringify({
                            projectId: activeProjectId,
                            title: msg.text.slice(0, 200),
                            priority: 'medium',
                          }),
                        });
                        showToast('Added to to-dos');
                      } catch (err) {
                        showToast(err.message);
                      }
                    },
                  })
                : null,
              msg.text && msg.userId === activeUserId
                ? el('button', {
                    type: 'button',
                    class: 'disc-action-btn',
                    icon: 'edit',
                    title: 'Edit message',
                    onclick: async () => {
                      const text = await CGUI.prompt({ title: 'Edit message', label: 'Message', value: msg.text, maxLength: 2000, multiline: true });
                      if (!text?.trim() || text.trim() === msg.text) return;
                      try {
                        await api(`/api/discussions/${msg.id}`, { method: 'PATCH', body: JSON.stringify({ text }) });
                      } catch (err) {
                        showToast(err.message);
                      }
                    },
                  })
                : null,
              canManage(msg)
                ? el('button', {
                    type: 'button',
                    class: 'disc-action-btn',
                    icon: 'trash',
                    title: 'Delete message',
                    onclick: () => deleteWithUndo(msg.id, `/api/discussions/${msg.id}`, 'Message deleted'),
                  })
                : null,
            ]),
          ]
        )
      );
    }

    if (wasNearBottom) feed.scrollTop = feed.scrollHeight;
  }

  function updateReplyAndAttachBars() {
    const replyBar = $('#reply-preview-bar');
    if (replyToId) {
      const target = state.discussions.find((d) => d.id === replyToId);
      if (target) {
        $('#reply-preview-text').textContent = `Replying to ${getUser(target.userId).name}: ${(target.text || '[Image]').slice(0, 70)}`;
        replyBar.classList.remove('hidden');
      } else {
        replyToId = '';
        replyBar.classList.add('hidden');
      }
    } else {
      replyBar.classList.add('hidden');
    }

    const attachBar = $('#attach-preview-bar');
    if (attachedImageId) {
      const img = state.images.find((i) => i.id === attachedImageId);
      if (img) {
        $('#attach-preview-text').textContent = `Attached image: ${img.caption || img.originalName}`;
        attachBar.classList.remove('hidden');
      } else {
        attachedImageId = '';
        attachBar.classList.add('hidden');
      }
    } else {
      attachBar.classList.add('hidden');
    }
  }

  // WATCH REELS TOGETHER
  function spawnFloatingEmoji(emoji) {
    const overlay = $('#reel-reactions-overlay');
    if (!overlay) return;
    const span = el('span', {
      class: 'floating-emoji',
      text: emoji,
      style: `left:${15 + Math.random() * 68}%;`,
    });
    overlay.appendChild(span);
    setTimeout(() => span.remove(), 1700);
  }

  function toggleReelsTheater(forceOpen) {
    reelsOpen = typeof forceOpen === 'boolean' ? forceOpen : !reelsOpen;
    $('#reels-theater').classList.toggle('hidden', !reelsOpen);
    $('#toggle-reels-btn').textContent = reelsOpen ? 'Hide Reels' : 'Watch Together';
    if (reelsOpen) {
      renderReelsTheater({ applyPlayback: true });
    } else {
      const video = $('#reel-video-player');
      if (video && !video.paused) {
        applyingRemoteReelSync = true;
        video.pause();
        setTimeout(() => { applyingRemoteReelSync = false; }, 100);
      }
    }
  }

  async function sendReelSync(patch) {
    try {
      await api('/api/reels/sync', {
        method: 'POST',
        body: JSON.stringify({ projectId: activeProjectId, ...patch }),
      });
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderReelsTheater({ applyPlayback = false } = {}) {
    const projReels = (state.reels || []).filter((r) => r.projectId === activeProjectId);
    const reelState = (state.reelStates && state.reelStates[activeProjectId]) || {
      activeReelId: projReels[0]?.id || '',
      playing: false,
      currentTime: 0,
    };
    const activeReel = projReels.find((r) => r.id === reelState.activeReelId) || projReels[0] || null;

    const queueList = $('#reel-queue-list');
    queueList.innerHTML = '';
    if (projReels.length === 0) {
      queueList.appendChild(el('div', { class: 'empty-state', text: 'Queue is empty.' }));
    } else {
      for (const reel of projReels) {
        const isActive = activeReel && reel.id === activeReel.id;
        queueList.appendChild(
          el(
            'div',
            {
              class: `reel-queue-item ${isActive ? 'active' : ''}`,
              onclick: () => sendReelSync({ activeReelId: reel.id, playing: true, currentTime: 0 }),
            },
            [
              el('div', { class: 'reel-queue-meta' }, [
                el('strong', { text: reel.title }),
                el('span', { text: `${reel.sourceType === 'upload' ? 'Uploaded Video' : reel.sourceType} · ${getUser(reel.createdBy).name}` }),
              ]),
              el('button', {
                type: 'button',
                class: 'btn btn-danger btn-sm',
                icon: 'close',
                title: 'Delete',
                onclick: (e) => {
                  e.stopPropagation();
                  deleteWithUndo(reel.id, `/api/reels/${reel.id}`, 'Video deleted');
                },
              }),
            ]
          )
        );
      }
    }

    const videoEl = $('#reel-video-player');
    const iframeEl = $('#reel-iframe-player');
    const emptyEl = $('#reel-empty-player');
    const statusEl = $('#reel-sync-status');

    if (!activeReel) {
      loadedReelKey = '';
      videoEl.classList.add('hidden');
      videoEl.removeAttribute('src');
      iframeEl.classList.add('hidden');
      iframeEl.removeAttribute('src');
      emptyEl.classList.remove('hidden');
      statusEl.textContent = 'No reel selected';
      return;
    }

    emptyEl.classList.add('hidden');
    const isHtml5Video = activeReel.sourceType === 'upload' || activeReel.sourceType === 'video';
    const nextKey = `${activeReel.id}:${activeReel.url}`;

    if (isHtml5Video) {
      iframeEl.classList.add('hidden');
      iframeEl.removeAttribute('src');
      videoEl.classList.remove('hidden');
      if (loadedReelKey !== nextKey) {
        loadedReelKey = nextKey;
        videoEl.src = activeReel.url;
      }
      const actorName = reelState.updatedBy ? getUser(reelState.updatedBy).name : 'Team';
      statusEl.textContent = `${reelState.playing ? '▶ Playing' : '⏸ Paused'} · Synced by ${actorName}`;

      if (applyPlayback && reelsOpen) {
        applyingRemoteReelSync = true;
        let targetTime = Number(reelState.currentTime || 0);
        if (reelState.playing && reelState.updatedAt) {
          const elapsed = Math.max(0, (Date.now() - new Date(reelState.updatedAt).getTime()) / 1000);
          if (elapsed < 60) targetTime += elapsed;
        }
        if (Number.isFinite(targetTime) && Math.abs((videoEl.currentTime || 0) - targetTime) > 0.75) {
          try { videoEl.currentTime = targetTime; } catch {}
        }
        if (reelState.playing) {
          videoEl.play().catch(() => { statusEl.textContent = 'Click Play on video to join'; });
        } else {
          videoEl.pause();
        }
        setTimeout(() => { applyingRemoteReelSync = false; }, 220);
      }
    } else {
      videoEl.classList.add('hidden');
      videoEl.removeAttribute('src');
      iframeEl.classList.remove('hidden');
      if (loadedReelKey !== nextKey) {
        loadedReelKey = nextKey;
        iframeEl.src = activeReel.url;
      }
      statusEl.textContent = `Embedded ${activeReel.sourceType} · ${getUser(activeReel.createdBy).name}`;
    }
  }

  // RIGHT: SCHEDULE
  let calMonth = (() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  })();

  function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function selectCalendarDate(iso) {
    selectedDate = iso;
    const [y, m] = iso.split('-').map(Number);
    calMonth = new Date(y, m - 1, 1);
    renderSchedule();
    renderCenterHero();
  }

  // The next time each event happens on or after a day: one entry per event, soonest first
  function upcomingEvents({ after, time = '', projectId = activeProjectId }) {
    const soon = isoDate(CGSmart.addDays(CGSmart.fromIso(after), 62));
    return (state.schedule || [])
      .filter((e) => !projectId || e.projectId === projectId)
      .map((e) => {
        const date = CGSmart.occurrences(e, after, e.repeat ? soon : '9999-12-31').find((d) => d > after || (e.time || '') >= time);
        return date && { ...e, date, startDate: e.date };
      })
      .filter(Boolean)
      .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
  }

  function clockText(time) {
    const [h, m] = String(time || '10:00').split(':').map(Number);
    return new Date(2000, 0, 1, h, m || 0).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  const shortDay = (iso) => CGSmart.fromIso(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  // An event that repeats can be deleted once, from now on, or altogether
  function deleteEvent(item, anchor) {
    const url = `/api/schedule/${item.id}`;
    if (!item.repeat) return deleteWithUndo(item.id, url, 'Event deleted');
    if (!canManage(item)) return showToast('Only the person who added this or the workspace owner can delete it');
    const part = (query, message, undo) => async () => {
      try {
        await api(`${url}?${query}=${item.date}`, { method: 'DELETE' });
        showToast(message, { actionLabel: 'Undo', onAction: () => api(url, { method: 'PATCH', body: JSON.stringify(undo) }).catch((err) => showToast(err.message)) });
      } catch (err) {
        showToast(err.message);
      }
    };
    CGUI.menu(anchor, [
      { label: `Delete only ${shortDay(item.date)}`, icon: 'calendar', onSelect: part('only', 'That one is deleted', { unskip: item.date }) },
      item.date > item.startDate ? { label: 'Delete this and later ones', icon: 'next', onSelect: part('from', 'No more after this', { repeatUntil: item.repeatUntil || '' }) } : null,
      { label: 'Delete every one', icon: 'trash', danger: true, onSelect: () => deleteWithUndo(item.id, url, 'Event deleted') },
    ], { label: 'Delete event' });
  }

  function renderScheduleItem(item) {
    const facts = [item.date !== selectedDate && shortDay(item.date), item.endTime && `Until ${clockText(item.endTime)}`, CGSmart.REPEATS[item.repeat], item.subtitle].filter(Boolean);
    return el('div', { class: 'schedule-item anim-pop' }, [
      el('button', { type: 'button', class: 'schedule-open', title: 'Edit', onclick: () => CG.editEvent(item) }, [
        el('span', { class: 'schedule-time-badge' }, [el('strong', { text: clockText(item.time) })]),
        el('span', { class: 'schedule-body' }, [
          el('strong', { text: item.title }),
          facts.length ? el('span', { text: facts.join(' · ') }) : null,
        ]),
      ]),
      el('button', {
        type: 'button',
        class: 'icon-btn',
        icon: 'close',
        title: 'Delete',
        onclick: (e) => {
          e.stopPropagation();
          deleteEvent(item, e.currentTarget);
        },
      }),
    ]);
  }

  function renderSchedule() {
    const events = (state.schedule || []).filter((s) => s.projectId === activeProjectId);
    const gridStart = CGSmart.addDays(calMonth, -((calMonth.getDay() + 6) % 7));
    const between = (from, to) =>
      events
        .flatMap((e) => CGSmart.occurrences(e, from, to).map((date) => ({ ...e, date, startDate: e.date })))
        .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
    const items = between(isoDate(gridStart), isoDate(CGSmart.addDays(gridStart, 41)));
    const month = isoDate(calMonth).slice(0, 7);
    const inMonth = items.filter((i) => i.date.startsWith(month)).length;
    $('#schedule-subtitle').textContent = `${inMonth} event${inMonth === 1 ? '' : 's'} this month`;

    // Month grid
    const byDate = new Map();
    for (const it of items) byDate.set(it.date, (byDate.get(it.date) || 0) + 1);
    $('#cal-month-label').textContent = calMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const grid = $('#cal-grid');
    grid.innerHTML = '';
    for (const dow of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) grid.appendChild(el('div', { class: 'cal-dow', text: dow }));
    const first = new Date(calMonth);
    const lead = (first.getDay() + 6) % 7;
    const cursor = new Date(first);
    cursor.setDate(1 - lead);
    const todayIso = isoDate(new Date());
    for (let i = 0; i < 42; i++) {
      const iso = isoDate(cursor);
      const count = byDate.get(iso) || 0;
      const classes = ['cal-day'];
      if (cursor.getMonth() !== calMonth.getMonth()) classes.push('other-month');
      if (iso === todayIso) classes.push('today');
      if (iso === selectedDate) classes.push('selected');
      grid.appendChild(
        el(
          'button',
          { type: 'button', class: classes.join(' '), title: count ? `${count} event${count === 1 ? '' : 's'}` : '', 'aria-label': `${cursor.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${count ? `, ${count} event${count === 1 ? '' : 's'}` : ''}`, onclick: () => selectCalendarDate(iso) },
          [el('span', { text: String(cursor.getDate()) }), el('span', { class: 'cal-dots' }, Array.from({ length: Math.min(count, 3) }, () => el('i')))]
        )
      );
      cursor.setDate(cursor.getDate() + 1);
      if (i >= 34 && cursor.getMonth() !== calMonth.getMonth() && cursor.getDay() === 1) break;
    }

    // Selected day + upcoming
    const sel = new Date(`${selectedDate}T00:00:00`);
    $('#cal-day-label').textContent = sel.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    const list = $('#schedule-list');
    list.innerHTML = '';
    const dayItems = between(selectedDate, selectedDate);
    if (dayItems.length === 0) {
      list.appendChild(CGUI.emptyState({ title: 'Nothing scheduled', hint: 'Enjoy the free time, or add an event.' }));
    } else {
      dayItems.forEach((it) => list.appendChild(renderScheduleItem(it)));
    }
    const upcoming = upcomingEvents({ after: isoDate(CGSmart.addDays(sel, 1)) }).slice(0, 5);
    if (upcoming.length) {
      list.appendChild(el('div', { class: 'cal-day-label', text: 'Coming up' }));
      upcoming.forEach((it) => list.appendChild(renderScheduleItem(it)));
    }
  }

  // Dot-matrix geometric emblem (11x11 Builder-Passport style)
  const PASSPORT_DOT_MATRIX = [
    '00011111110',
    '00111111111',
    '01111111111',
    '01111111100',
    '01111100000',
    '00001111000',
    '00000111110',
    '00111111110',
    '01111111110',
    '11111111100',
    '11111110000',
  ];

  function renderCoverEmblem() {
    const host = $('#cover-dot-emblem');
    if (!host) return;
    if (host.childElementCount === 121) return;
    host.innerHTML = '';
    for (const row of PASSPORT_DOT_MATRIX) {
      for (const ch of row) {
        host.appendChild(el('span', { class: `emblem-dot ${ch === '1' ? 'on' : 'off'}` }));
      }
    }
  }

  // RIGHT: MULTI-BOOK DOUBLE-ENTRY ACCOUNT JOURNAL, LEDGER, TRIAL BALANCE & STATEMENTS
  let bookTab = sessionStorage.getItem('cg_book_tab') || 'journal';
  let ledgerFilterAccount = 'all';

  function setBookTab(tab) {
    bookTab = ['journal', 'ledger', 'trial', 'statements'].includes(tab) ? tab : 'journal';
    sessionStorage.setItem('cg_book_tab', bookTab);
    $$('.book-tab[data-book-tab]').forEach((btn) => {
      const on = btn.dataset.bookTab === bookTab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    });
    $('#book-panel-journal')?.classList.toggle('hidden', bookTab !== 'journal');
    $('#book-panel-ledger')?.classList.toggle('hidden', bookTab !== 'ledger');
    $('#book-panel-trial')?.classList.toggle('hidden', bookTab !== 'trial');
    $('#book-panel-statements')?.classList.toggle('hidden', bookTab !== 'statements');
  }

  function renderLedgerTAccounts(ledgers) {
    const filterSel = $('#ledger-account-filter');
    const host = $('#t-accounts-list');
    const countEl = $('#ledger-account-count');
    if (!filterSel || !host) return;

    const prev = filterSel.value || ledgerFilterAccount || 'all';
    filterSel.innerHTML = '';
    filterSel.appendChild(el('option', { value: 'all', text: 'All accounts' }));
    for (const acc of ledgers) {
      filterSel.appendChild(el('option', { value: acc.name, text: acc.name }));
    }
    ledgerFilterAccount = ledgers.some((a) => a.name === prev) ? prev : 'all';
    filterSel.value = ledgerFilterAccount;

    const shown = ledgerFilterAccount === 'all'
      ? ledgers
      : ledgers.filter((a) => a.name === ledgerFilterAccount);

    if (countEl) countEl.textContent = `${shown.length} account${shown.length === 1 ? '' : 's'}`;
    host.innerHTML = '';

    if (shown.length === 0) {
      host.appendChild(el('div', { class: 'empty-state', text: 'No ledger accounts yet. Post a journal entry first.' }));
      return;
    }

    for (const acc of shown) {
      const drSide = [...acc.drRows];
      const crSide = [...acc.crRows];
      if (acc.side === 'cr') {
        drSide.push({ date: '', particulars: 'To Balance c/d', jf: '', amount: acc.closingBalance, isBalance: true });
      } else if (acc.side === 'dr') {
        crSide.push({ date: '', particulars: 'By Balance c/d', jf: '', amount: acc.closingBalance, isBalance: true });
      }

      const rowCount = Math.max(drSide.length, crSide.length, 1);
      const tbody = el('tbody');
      for (let i = 0; i < rowCount; i++) {
        const d = drSide[i];
        const c = crSide[i];
        tbody.appendChild(
          el('tr', {}, [
            el('td', { class: 't-date', text: d?.date ? shortDate(new Date(`${d.date}T00:00:00`)) : '' }),
            el('td', { class: `t-part ${d?.isBalance ? 't-bal-line' : ''}`, title: d?.narration || '', text: d ? d.particulars : '' }),
            el('td', { class: 't-jf', text: d?.jf || '' }),
            el('td', { class: `num-col ${d?.isBalance ? 't-bal-line' : ''}`, text: d ? formatMoney(d.amount) : '' }),
            el('td', { class: 't-date t-split-start', text: c?.date ? shortDate(new Date(`${c.date}T00:00:00`)) : '' }),
            el('td', { class: `t-part ${c?.isBalance ? 't-bal-line' : ''}`, title: c?.narration || '', text: c ? c.particulars : '' }),
            el('td', { class: 't-jf', text: c?.jf || '' }),
            el('td', { class: `num-col ${c?.isBalance ? 't-bal-line' : ''}`, text: c ? formatMoney(c.amount) : '' }),
          ])
        );
      }

      const tfoot = el('tfoot', {}, [
        el('tr', { class: 't-total-row' }, [
          el('td', { colspan: '3', text: 'Total' }),
          el('td', { class: 'num-col', text: formatMoney(acc.balancedTotal) }),
          el('td', { colspan: '3', class: 't-split-start', text: 'Total' }),
          el('td', { class: 'num-col', text: formatMoney(acc.balancedTotal) }),
        ]),
      ]);

      host.appendChild(
        el('article', { class: 't-account-card' }, [
          el('div', { class: 't-account-title' }, [
            el('span', { class: 't-side-tag', text: 'Dr.' }),
            el('strong', { text: acc.name }),
            el('span', { class: 't-side-tag', text: 'Cr.' }),
          ]),
          el('div', { class: 't-account-scroll' }, [
            el('table', { class: 't-account-table' }, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { text: 'Date' }),
                  el('th', { text: 'Particulars' }),
                  el('th', { class: 't-jf', text: 'JF' }),
                  el('th', { class: 'num-col', text: 'Amount' }),
                  el('th', { class: 't-split-start', text: 'Date' }),
                  el('th', { text: 'Particulars' }),
                  el('th', { class: 't-jf', text: 'JF' }),
                  el('th', { class: 'num-col', text: 'Amount' }),
                ]),
              ]),
              tbody,
              tfoot,
            ]),
          ]),
        ])
      );
    }
  }

  function renderTrialBalance(tb) {
    const tbody = $('#tb-tbody');
    const tfoot = $('#tb-tfoot');
    const statusPill = $('#tb-status-pill');
    const asAtEl = $('#tb-as-at');
    if (!tbody || !tfoot) return;

    if (asAtEl) {
      asAtEl.textContent = `As at ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    }
    if (statusPill) {
      statusPill.textContent = tb.rows.length === 0 ? 'Empty' : tb.balanced ? 'Balanced' : 'Unbalanced';
      statusPill.classList.toggle('is-balanced', tb.rows.length > 0 && tb.balanced);
      statusPill.classList.toggle('is-unbalanced', tb.rows.length > 0 && !tb.balanced);
    }

    tbody.innerHTML = '';
    tfoot.innerHTML = '';

    if (tb.rows.length === 0) {
      tbody.appendChild(el('tr', {}, [el('td', { colspan: '4', class: 'empty-state', text: 'No balances yet. Post a journal entry first.' })]));
      return;
    }

    for (const row of tb.rows) {
      tbody.appendChild(
        el('tr', {}, [
          el('td', {}, [
            el('button', {
              type: 'button',
              class: 'tb-account-link',
              title: `Open ${row.name} ledger`,
              text: row.name,
              onclick: () => {
                ledgerFilterAccount = row.name;
                setBookTab('ledger');
                renderAccountBook();
              },
            }),
          ]),
          el('td', { class: 'lf-col', text: row.lf || '' }),
          el('td', { class: 'num-col', text: row.dr > 0 ? formatMoney(row.dr) : '' }),
          el('td', { class: 'num-col', text: row.cr > 0 ? formatMoney(row.cr) : '' }),
        ])
      );
    }

    tfoot.appendChild(
      el('tr', { class: 'tb-total-row' }, [
        el('td', { colspan: '2', text: 'Total' }),
        el('td', { class: 'num-col', text: formatMoney(tb.totalDr) }),
        el('td', { class: 'num-col', text: formatMoney(tb.totalCr) }),
      ])
    );
  }

  function stmtRow(label, amount, cls = '') {
    return el('div', { class: `stmt-row ${cls}` }, [
      el('span', { text: label }),
      el('strong', { text: amount }),
    ]);
  }

  function renderStatements(stmt) {
    const grid = $('#statements-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const { pnl, balanceSheet, cashFlow } = stmt;

    // 1. Trading & Profit & Loss Account
    const pnlBody = el('div', { class: 'stmt-body' }, [
      el('div', { class: 'stmt-subhead', text: 'Trading Account' }),
      stmtRow('Sales', formatMoney(pnl.sales)),
      pnl.salesReturn ? stmtRow('Less: Sales Return', `-${formatMoney(pnl.salesReturn)}`) : null,
      pnl.openingStock ? stmtRow('Opening Stock', formatMoney(pnl.openingStock)) : null,
      pnl.purchases ? stmtRow('Purchases', formatMoney(pnl.purchases)) : null,
      pnl.purchaseReturn ? stmtRow('Less: Purchase Return', `-${formatMoney(pnl.purchaseReturn)}`) : null,
      pnl.directExpenses ? stmtRow('Direct Expenses', formatMoney(pnl.directExpenses)) : null,
      stmtRow('Cost of Goods', formatMoney(pnl.costOfGoods)),
      stmtRow(pnl.grossProfit >= 0 ? 'Gross Profit' : 'Gross Loss', formatMoney(Math.abs(pnl.grossProfit)), `stmt-total ${pnl.grossProfit >= 0 ? 'ink-income' : 'ink-expense'}`),
      el('div', { class: 'stmt-subhead', text: 'Profit & Loss' }),
      ...pnl.indirectIncomes.map((r) => stmtRow(r.name.replace(/\s*A\/c$/i, ''), `+${formatMoney(r.amount)}`, 'ink-income')),
      ...pnl.indirectExpenses.map((r) => stmtRow(r.name.replace(/\s*A\/c$/i, ''), formatMoney(r.amount))),
      stmtRow(pnl.netProfit >= 0 ? 'Net Profit' : 'Net Loss', formatMoney(Math.abs(pnl.netProfit)), `stmt-grand ${pnl.netProfit >= 0 ? 'ink-income' : 'ink-expense'}`),
    ]);

    // 2. Balance Sheet
    const bsBody = el('div', { class: 'stmt-body' }, [
      el('div', { class: 'stmt-subhead', text: 'Assets' }),
      ...(balanceSheet.assets.length
        ? balanceSheet.assets.map((a) => stmtRow(a.name.replace(/\s*A\/c$/i, ''), formatMoney(a.amount)))
        : [stmtRow('No assets recorded', formatMoney(0), 'muted-text')]),
      stmtRow('Total Assets', formatMoney(balanceSheet.totalAssets), 'stmt-total'),
      el('div', { class: 'stmt-subhead', text: 'Liabilities & Equity' }),
      ...balanceSheet.liabilities.map((l) => stmtRow(l.name.replace(/\s*A\/c$/i, ''), formatMoney(l.amount))),
      stmtRow('Capital', formatMoney(balanceSheet.capital)),
      balanceSheet.drawings ? stmtRow('Less: Drawings', `-${formatMoney(balanceSheet.drawings)}`) : null,
      stmtRow(balanceSheet.netProfit >= 0 ? 'Add: Net Profit' : 'Less: Net Loss', formatMoney(balanceSheet.netProfit)),
      stmtRow('Total Liabilities & Equity', formatMoney(balanceSheet.totalLiabilitiesAndEquity), 'stmt-grand'),
    ]);

    // 3. Cash Flow Statement
    const signedMoney = (v) => (v > 0 ? `+${formatMoney(v)}` : v < 0 ? `-${formatMoney(Math.abs(v))}` : formatMoney(0));
    const cfBody = el('div', { class: 'stmt-body' }, [
      el('div', { class: 'stmt-subhead', text: 'Cash Movements' }),
      stmtRow('Cash from Operating', signedMoney(cashFlow.operating), cashFlow.operating >= 0 ? 'ink-income' : 'ink-expense'),
      stmtRow('Cash from Investing', signedMoney(cashFlow.investing), cashFlow.investing >= 0 ? 'ink-income' : 'ink-expense'),
      stmtRow('Cash from Financing', signedMoney(cashFlow.financing), cashFlow.financing >= 0 ? 'ink-income' : 'ink-expense'),
      stmtRow(cashFlow.netCashChange >= 0 ? 'Net increase in cash' : 'Net decrease in cash', signedMoney(cashFlow.netCashChange), 'stmt-total'),
      stmtRow('Closing Cash & Bank', formatMoney(cashFlow.closingCash), 'stmt-grand'),
    ]);

    grid.append(
      el('section', { class: 'stmt-card stmt-pnl' }, [
        el('header', { class: 'stmt-head' }, [
          el('strong', { text: 'Trading & Profit & Loss Account' }),
          el('span', { text: 'P&L Statement' }),
        ]),
        pnlBody,
      ]),
      el('section', { class: 'stmt-card stmt-bs' }, [
        el('header', { class: 'stmt-head' }, [
          el('strong', { text: 'Balance Sheet' }),
          el('span', { text: balanceSheet.balanced ? 'Assets = Liab. + Equity' : 'Position' }),
        ]),
        bsBody,
      ]),
      el('section', { class: 'stmt-card stmt-cf' }, [
        el('header', { class: 'stmt-head' }, [
          el('strong', { text: 'Cash Flow Statement' }),
          el('span', { text: 'Liquidity' }),
        ]),
        cfBody,
      ])
    );
  }

  function renderAccountBook() {
    const activeBook = getActiveBook();
    const activeDesk = document.documentElement.getAttribute('data-desk') || 'cutting-mat';
    const deskPalette = DESK_BOOK_PALETTES[activeDesk] || DESK_BOOK_PALETTES['cutting-mat'];
    const bookIdx = Math.max(0, state.books.findIndex((b) => b.id === activeBook.id));
    const coverColor = deskPalette[bookIdx % deskPalette.length];
    $('#active-book-name').textContent = activeBook.name;
    $('#active-book-stamp').textContent = 'ACCOUNT BOOK';
    const ledgerEl = $('#ledger-book') || $('.ledger-book');
    if (ledgerEl) {
      ledgerEl.style.setProperty('--cover-book', coverColor);
      ledgerEl.style.setProperty('--cover-color', coverColor);
      ledgerEl.classList.toggle('cover-closed', !bookCoverOpen);
    }
    const coverTitle = $('#cover-book-title');
    if (coverTitle) coverTitle.textContent = activeBook.name.toUpperCase();
    const coverOwner = $('#cover-owner-name');
    if (coverOwner) coverOwner.textContent = (getUser(activeBook.createdBy || activeUserId).name || 'TEAM').toUpperCase();
    const coverStudio = $('#cover-studio-tag');
    if (coverStudio) coverStudio.textContent = (state.workspace?.name || 'CG STUDIO').toUpperCase().slice(0, 14);
    const coverYear = $('#cover-year-tag');
    if (coverYear) coverYear.textContent = String(new Date().getFullYear());
    renderCoverEmblem();
    $('#delete-book-btn').classList.toggle('hidden', state.books.length <= 1);

    // Circular Book Icons Rail on the right edge of the book
    const circlesList = $('#book-circles-list');
    circlesList.innerHTML = '';
    for (const b of state.books) {
      circlesList.appendChild(
        el('button', {
          type: 'button',
          class: `book-circle-btn ${b.id === activeBook.id ? 'active' : ''}`,
          style: `background:${b.color || '#3e2e24'}`,
          title: b.name,
          text: b.icon || b.name.slice(0, 2).toUpperCase(),
          onclick: () => switchBook(b.id),
        })
      );
    }

    const scopeBtn = $('#accounts-scope-btn');
    scopeBtn.textContent = accountsProjectOnly ? 'This project' : 'All projects';
    scopeBtn.classList.toggle('active', accountsProjectOnly);

    const csvParams = new URLSearchParams({ bookId: activeBook.id, workspaceId: activeWorkspaceId });
    if (accountsProjectOnly) csvParams.set('projectId', activeProjectId);
    $('#accounts-export-link').href = `/api/accounts/export.csv?${csvParams.toString()}`;

    const scopedEntries = state.accounts.filter(
      (a) => a.bookId === activeBook.id && (!accountsProjectOnly || a.projectId === activeProjectId)
    );

    const acct = window.CGAccounting;
    const stmt = acct.buildStatements(scopedEntries);
    const ledgers = acct.buildLedgers(scopedEntries);

    // Autocomplete accounts list for Journal composer
    const accListEl = $('#acc-accounts-list');
    if (accListEl) {
      accListEl.innerHTML = '';
      for (const name of acct.listKnownAccounts(scopedEntries)) {
        accListEl.appendChild(el('option', { value: name }));
      }
    }

    const revenueTotal = stmt.pnl.netSales + stmt.pnl.totalIndirectIncome;
    const expenseTotal = stmt.pnl.costOfGoods + stmt.pnl.totalIndirectExpense;
    $('#acc-total-income').textContent = formatMoney(revenueTotal);
    $('#acc-total-expense').textContent = formatMoney(expenseTotal);
    $('#acc-net-balance').textContent = formatMoney(stmt.cashFlow.closingCash);
    const profitEl = $('#acc-net-profit');
    if (profitEl) {
      profitEl.textContent = formatMoney(stmt.pnl.netProfit);
      profitEl.classList.toggle('ink-income', stmt.pnl.netProfit > 0);
      profitEl.classList.toggle('ink-expense', stmt.pnl.netProfit < 0);
    }

    const perUser = new Map(state.users.map((u) => [u.id, { user: u, total: 0, count: 0 }]));
    for (const entry of scopedEntries) {
      if (!perUser.has(entry.memberId)) {
        perUser.set(entry.memberId, { user: getUser(entry.memberId), total: 0, count: 0 });
      }
      const bucket = perUser.get(entry.memberId);
      bucket.count += 1;
      bucket.total += entry.type === 'expense' ? -entry.amount : entry.amount;
    }

    const memberStrip = $('#member-ledger-list');
    memberStrip.innerHTML = '';
    for (const item of perUser.values()) {
      if (!item.count) continue;
      memberStrip.appendChild(
        el('span', { class: 'member-ledger-pill' }, [
          authorBadge(item.user.id),
          el('span', { class: 'muted-text', text: `${item.count} ${item.count === 1 ? 'entry' : 'entries'}` }),
        ])
      );
    }

    // Render secondary accounting tabs
    renderLedgerTAccounts(ledgers);
    renderTrialBalance(stmt.trialBalance);
    renderStatements(stmt);
    setBookTab(bookTab);

    // Filter & render Double-Entry Journal table
    const q = ($('#acc-search').value || '').trim().toLowerCase();
    const typeFilter = $('#acc-filter-type').value || 'all';
    const memberFilter = $('#acc-filter-member').value || 'all';

    const filtered = scopedEntries
      .filter((a) => {
        if (typeFilter !== 'all' && a.type !== typeFilter) return false;
        if (memberFilter !== 'all' && a.memberId !== memberFilter) return false;
        if (!q) return true;
        const legs = acct.resolveLegs(a);
        return [a.title, a.category, a.notes, a.lf, legs.debitAccount, legs.creditAccount].join(' ').toLowerCase().includes(q);
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));

    const totalPages = Math.max(1, Math.ceil(filtered.length / BOOK_PAGE_SIZE));
    $('#book-page-indicator').parentElement.classList.toggle('hidden', totalPages === 1);
    if (bookPage > totalPages) bookPage = totalPages;
    if (bookPage < 1) bookPage = 1;

    $('#book-page-indicator').textContent = `Page ${bookPage} of ${totalPages}`;
    $('#book-prev-btn').disabled = bookPage <= 1;
    $('#book-next-btn').disabled = bookPage >= totalPages;

    const pageEntries = filtered.slice((bookPage - 1) * BOOK_PAGE_SIZE, bookPage * BOOK_PAGE_SIZE);
    const tbody = $('#accounts-tbody');
    tbody.innerHTML = '';

    if (pageEntries.length === 0) {
      tbody.appendChild(
        el('tr', {}, [
          el('td', {
            colspan: '6',
            class: 'empty-state',
            text: scopedEntries.length ? 'No journal entries match these filters' : 'No journal entries yet. Post your first entry below.',
          }),
        ])
      );
      return;
    }

    for (const entry of pageEntries) {
      const legs = acct.resolveLegs(entry);
      const member = getUser(entry.memberId);
      tbody.appendChild(
        el('tr', { class: 'journal-row' }, [
          el('td', { class: 'journal-date-cell', text: shortDate(new Date(`${entry.date}T00:00:00`)) }),
          el('td', { class: 'journal-part-cell' }, [
            el('div', { class: 'journal-dr-line' }, [
              el('strong', { text: `${legs.debitAccount}` }),
              el('span', { class: 'journal-dr-tag', text: 'Dr.' }),
            ]),
            el('div', { class: 'journal-cr-line', text: `To ${legs.creditAccount}` }),
            el('div', {
              class: 'muted-text journal-narration',
              text: `${entry.title || 'Journal entry'} · ${member.name}${entry.notes ? ' · ' + entry.notes : ''}`,
            }),
          ]),
          el('td', { class: 'lf-col', text: entry.lf || '' }),
          el('td', { class: 'num-col journal-amt-dr', text: formatMoney(entry.amount) }),
          el('td', { class: 'num-col journal-amt-cr', text: formatMoney(entry.amount) }),
          el('td', { class: 'actions-col' }, !canManage(entry) ? [] : [
            el('button', {
              type: 'button',
              class: 'book-link-btn',
              text: 'Edit',
              onclick: () => startEditAccount(entry),
            }),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              icon: 'close',
              title: 'Delete',
              onclick: (e) => {
                e.stopPropagation();
                deleteWithUndo(entry.id, `/api/accounts/${entry.id}`, 'Entry deleted');
              },
            }),
          ]),
        ])
      );
    }
  }

  function startEditAccount(entry) {
    const legs = window.CGAccounting.resolveLegs(entry);
    setBookTab('journal');
    $('#account-edit-id').value = entry.id;
    $('#account-form-heading').textContent = 'Edit journal entry';
    $('#account-submit-btn').textContent = 'Save';
    $('#account-cancel-edit-btn').classList.remove('hidden');
    $('#acc-debit').value = legs.debitAccount;
    $('#acc-credit').value = legs.creditAccount;
    $('#acc-lf').value = entry.lf || '';
    $('#acc-amount').value = entry.amount;
    $('#acc-title').value = entry.title;
    $('#acc-date').value = entry.date;
    $('#acc-member').value = entry.memberId;
    $('#acc-notes').value = entry.notes || '';
    $('#acc-debit').focus();
  }

  function resetAccountForm() {
    $('#account-edit-id').value = '';
    $('#account-form-heading').textContent = 'New journal entry';
    $('#account-submit-btn').textContent = 'Post entry';
    $('#account-cancel-edit-btn').classList.add('hidden');
    $('#account-form').reset();
    $('#acc-date').value = isoDate(new Date());
    if (activeUserId) $('#acc-member').value = activeUserId;
  }

  function renderAll() {
    renderProfileAndProjects();
    renderStickyNotes();
    renderMediaPool();
    renderTodos();
    renderWhiteboard();
    renderDiscussion();
    renderReelsTheater({ applyPlayback: false });
    renderCenterHero();
    renderAccountBook();
    renderSchedule();
    renderWorkflow();
    CG.emit('render');
  }

  // =====================================================
  // USER-REARRANGEABLE WORKSPACE (SECTIONS, COLLAPSE, ADAPTIVE GRID)
  // =====================================================
  function saveLayout() {
    localStorage.setItem('cg_layout_v6', JSON.stringify(layoutState));
  }

  const DESK_PRESETS = {
    work: ['todos', 'kpis', 'schedule'],
    create: ['stickies', 'whiteboard', 'workflow', 'files', 'pool'],
    talk: ['discussion', 'meeting'],
    accounts: ['book'],
    full: Object.keys(WIDGET_LABELS),
  };

  const SECTION_META = {
    work: { label: 'Work', hint: 'Overview, to-dos & calendar' },
    create: { label: 'Create', hint: 'Notes, whiteboard, workflow & files' },
    talk: { label: 'Talk', hint: 'Discussion & meetings' },
    accounts: { label: 'Accounts', hint: 'Account book & ledgers' },
    full: { label: 'All panels', hint: 'Every panel on the board' },
  };

  const PRESET_ALIASES = { focus: 'create', planner: 'work' };

  function normalizePreset(name) {
    if (PRESET_ALIASES[name]) return PRESET_ALIASES[name];
    return DESK_PRESETS[name] ? name : 'work';
  }

  function applyDeskPreset(presetName, { switchView = false } = {}) {
    const name = normalizePreset(presetName);
    const keep = new Set(DESK_PRESETS[name]);
    layoutState.hiddenWidgets = Object.keys(WIDGET_LABELS).filter((id) => !keep.has(id));
    layoutState.preset = name;
    saveLayout();
    const onDesk = document.body.classList.contains('view-desk');
    if (switchView || !onDesk) {
      CG.setView?.('board');
    } else {
      CG.setDeskSection?.(name);
    }
    applyLayout();
  }

  function toggleWidgetCollapsed(widgetId, forceCollapsed) {
    const set = new Set(layoutState.collapsedWidgets || []);
    const next = typeof forceCollapsed === 'boolean' ? forceCollapsed : !set.has(widgetId);
    if (next) set.add(widgetId);
    else set.delete(widgetId);
    layoutState.collapsedWidgets = Array.from(set);
    saveLayout();
    applyLayout();
  }

  function toggleAllCollapsed() {
    const hidden = new Set(layoutState.hiddenWidgets || []);
    const collapsed = new Set(layoutState.collapsedWidgets || []);
    const visibleIds = Object.keys(WIDGET_LABELS).filter((id) => id !== 'book' && !hidden.has(id));
    const anyExpanded = visibleIds.some((id) => !collapsed.has(id));
    if (anyExpanded) {
      visibleIds.forEach((id) => collapsed.add(id));
    } else {
      visibleIds.forEach((id) => collapsed.delete(id));
    }
    layoutState.collapsedWidgets = Array.from(collapsed);
    saveLayout();
    applyLayout();
  }

  function openPanelsMenu(anchor) {
    const hidden = new Set(layoutState.hiddenWidgets || []);
    // The dock re-renders on every toggle, so anchor to the dock itself
    CGUI.menu(
      anchor.closest('.desk-dock') || anchor,
      Object.entries(WIDGET_LABELS).map(([id, label]) => ({
        label,
        icon: WIDGET_ICONS[id],
        checked: !hidden.has(id),
        keepOpen: true,
        onSelect: () => toggleWidgetVisibility(id),
      })),
      { label: 'Panels' }
    );
  }

  function currentBoardSection() {
    const hiddenSet = new Set(layoutState.hiddenWidgets || []);
    if (hiddenSet.size === 0) return 'full';
    const allIds = Object.keys(WIDGET_LABELS);
    return (
      Object.entries(DESK_PRESETS).find(([, keep]) => {
        const keepSet = new Set(keep);
        return allIds.every((id) => keepSet.has(id) === !hiddenSet.has(id));
      })?.[0] || ''
    );
  }

  function renderDeskDock() {
    const hiddenSet = new Set(layoutState.hiddenWidgets || []);
    const onDesk = document.body.classList.contains('view-desk');
    const dockPills = $('#dock-hidden-pills');
    if (dockPills) {
      dockPills.innerHTML = '';
      dockPills.appendChild(
        el('button', {
          type: 'button',
          class: 'dock-preset-btn',
          'aria-haspopup': 'menu',
          title: 'Choose which panels are on the board',
          icon: 'plus',
          text: hiddenSet.size ? `Panels (${Object.keys(WIDGET_LABELS).length - hiddenSet.size}/${Object.keys(WIDGET_LABELS).length})` : 'Panels',
          onclick: (e) => openPanelsMenu(e.currentTarget),
        })
      );
    }

    const activeTab = onDesk ? (CG.getDeskSection?.() || 'full') : currentBoardSection();

    $$('.dock-preset-btn[data-preset]').forEach((btn) => {
      const match = btn.dataset.preset === activeTab;
      btn.classList.toggle('active', match);
      btn.setAttribute('aria-selected', String(match));
    });
  }

  function renderWidgetToggles() {
    const grid = $('#widget-toggles-grid');
    if (!grid) return;
    const hiddenSet = new Set(layoutState.hiddenWidgets || []);
    grid.innerHTML = '';
    $$('.board-widget').forEach((w) => {
      const id = w.dataset.widgetId;
      const isVisible = !hiddenSet.has(id);
      const label = WIDGET_LABELS[id] || id;
      grid.appendChild(
        el('button', {
          type: 'button',
          class: `element-toggle-pill ${isVisible ? 'visible' : ''}`,
          text: label,
          'aria-pressed': String(isVisible),
          title: isVisible ? `Hide ${label}` : `Show ${label}`,
          onclick: () => toggleWidgetVisibility(id),
        })
      );
    });
  }

  function toggleWidgetVisibility(widgetId, forceVisible) {
    const set = new Set(layoutState.hiddenWidgets || []);
    const shouldShow = typeof forceVisible === 'boolean' ? forceVisible : set.has(widgetId);
    if (shouldShow) set.delete(widgetId);
    else set.add(widgetId);
    layoutState.hiddenWidgets = Array.from(set);
    saveLayout();
    applyLayout();
  }

  function applyLayout() {
    const grid = $('#workspace-grid');
    grid.classList.toggle('free-mode', Boolean(layoutState.freeMode));
    $('#toggle-free-layout-btn').textContent = layoutState.freeMode ? 'Snap to grid' : 'Free layout';
    const hiddenSet = new Set(layoutState.hiddenWidgets || []);
    const collapsedSet = new Set(layoutState.collapsedWidgets || []);

    const widgetsById = new Map();
    $$('.board-widget').forEach((w) => widgetsById.set(w.dataset.widgetId, w));

    // Place widgets into columns in saved order
    for (const colName of ['left', 'center', 'right']) {
      const colEl = $(`#col-${colName}`);
      const ids = layoutState.columns[colName] || [];
      for (const id of ids) {
        const w = widgetsById.get(id);
        if (w) colEl.appendChild(w);
      }
    }
    // Any remaining widgets not in saved map stay visible
    for (const [id, w] of widgetsById.entries()) {
      const placed = Object.values(layoutState.columns).some((arr) => arr.includes(id));
      if (!placed) $('#col-center').appendChild(w);
    }

    // Apply size presets, visibility, collapse state, or free-mode coords
    for (const [id, w] of widgetsById.entries()) {
      w.classList.remove('widget-compact', 'widget-expanded', 'free-item', 'widget-removed', 'widget-collapsed');
      w.style.left = '';
      w.style.top = '';
      w.style.width = '';
      w.style.height = '';

      if (hiddenSet.has(id)) {
        w.classList.add('widget-removed');
      }
      const isCollapsed = id !== 'book' && collapsedSet.has(id);
      if (isCollapsed) {
        w.classList.add('widget-collapsed');
      }
      const collapseBtn = w.querySelector('.panel-collapse-btn');
      if (collapseBtn) {
        collapseBtn.setAttribute('aria-expanded', String(!isCollapsed));
        collapseBtn.title = isCollapsed ? `Expand ${WIDGET_LABELS[id] || id}` : `Collapse ${WIDGET_LABELS[id] || id}`;
        collapseBtn.replaceChildren(CGUI.icon(isCollapsed ? 'chevronDown' : 'chevronUp', 16));
      }

      if (layoutState.freeMode) {
        w.classList.add('free-item');
        const rect = layoutState.freeRects[id];
        if (rect) {
          w.style.left = `${rect.left}px`;
          w.style.top = `${rect.top}px`;
          w.style.width = `${rect.width}px`;
          if (rect.height) w.style.height = `${rect.height}px`;
        }
      } else {
        const sz = layoutState.sizes?.[id];
        if (sz === 'compact') w.classList.add('widget-compact');
        else if (sz === 'expanded') w.classList.add('widget-expanded');
      }
    }

    // Hide empty columns when arranged in grid mode so sections fill cleanly
    let activeCols = 0;
    for (const colName of ['left', 'center', 'right']) {
      const colEl = $(`#col-${colName}`);
      if (!colEl) continue;
      const hasVisible = !layoutState.freeMode && Boolean(colEl.querySelector('.board-widget:not(.widget-removed)'));
      colEl.classList.toggle('col-empty', !layoutState.freeMode && !hasVisible);
      if (hasVisible) activeCols += 1;
    }
    const section = currentBoardSection();
    grid.dataset.cols = layoutState.freeMode ? '3' : String(Math.max(1, activeCols));
    grid.dataset.section = section || 'custom';

    const secTitle = $('#board-section-title');
    const secHint = $('#board-section-hint');
    if (secTitle && secHint) {
      const meta = SECTION_META[section];
      const visibleCount = Object.keys(WIDGET_LABELS).length - hiddenSet.size;
      secTitle.textContent = meta ? meta.label : 'Custom';
      secHint.textContent = meta ? meta.hint : `${visibleCount} panel${visibleCount === 1 ? '' : 's'} shown`;
    }

    const collapseAllBtn = $('#collapse-all-btn');
    if (collapseAllBtn) {
      const collapsible = Object.keys(WIDGET_LABELS).filter((id) => id !== 'book' && !hiddenSet.has(id));
      const anyOpen = collapsible.some((id) => !collapsedSet.has(id));
      collapseAllBtn.classList.toggle('hidden', collapsible.length < 2);
      collapseAllBtn.replaceChildren(CGUI.icon(anyOpen ? 'chevronUp' : 'chevronDown', 16), document.createTextNode(anyOpen ? 'Collapse all' : 'Expand all'));
    }

    renderWidgetToggles();
    renderDeskDock();
  }

  function captureCurrentRectsBeforeFreeMode() {
    const gridRect = $('#workspace-grid').getBoundingClientRect();
    $$('.board-widget').forEach((w) => {
      const id = w.dataset.widgetId;
      if (!layoutState.freeRects[id]) {
        const r = w.getBoundingClientRect();
        layoutState.freeRects[id] = {
          left: Math.max(8, Math.round(r.left - gridRect.left)),
          top: Math.max(8, Math.round(r.top - gridRect.top)),
          width: Math.max(280, Math.round(r.width)),
          height: Math.max(200, Math.round(r.height)),
        };
      }
    });
  }

  const WIDGET_DOT_MATRICES = {
    stickies: [
      '01111111110', '01111111110', '01100000110', '01101110110', '01100000110',
      '01101100110', '01100000110', '01111111000', '01111110000', '01111100000', '00000000000',
    ],
    whiteboard: [
      '00000000000', '01111001110', '01001010001', '01001010001', '01111001110',
      '00000000000', '00000100000', '00001110000', '00011111000', '00111111100', '00000000000',
    ],
    schedule: [
      '00100000100', '01111111110', '01000000010', '01011011010', '01011011010',
      '01000000010', '01011011010', '01011011010', '01000000010', '01111111110', '00000000000',
    ],
    todos: [
      '00000000000', '00000000010', '00000000110', '00000001100', '01000011000',
      '01100110000', '00111100000', '00011000000', '00000000000', '01111111110', '00000000000',
    ],
    files: [
      '00111111000', '00100001100', '00100000110', '00101110110', '00100000110',
      '00101111110', '00100000110', '00101111110', '00100000110', '00111111110', '00000000000',
    ],
    pool: [
      '00000000000', '01100000000', '01111000000', '01111110000', '01111111100',
      '01111111110', '01111111100', '01111110000', '01111000000', '01100000000', '00000000000',
    ],
    workflow: [
      '00001110000', '00001010000', '00001110000', '00000100000', '01100100110',
      '01111111110', '01100100110', '00000100000', '00001110000', '00001010000', '00001110000',
    ],
    discussion: [
      '00111111100', '01111111110', '01100000110', '01101110110', '01100000110',
      '01111111110', '00111111100', '00111000000', '00110000000', '00100000000', '00000000000',
    ],
    kpis: [
      '00000000000', '00000000110', '00000000110', '00001100110', '00001100110',
      '01101100110', '01101100110', '01101100110', '01101100110', '11111111111', '00000000000',
    ],
    meeting: [
      '00000000000', '01111110000', '01000010010', '01011010110', '01011011110',
      '01000010110', '01111110010', '00000000000', '00111111100', '00000000000', '00000000000',
    ],
  };

  let closedWidgetCovers = (() => {
    try {
      const raw = JSON.parse(localStorage.getItem('cg_closed_covers') || '[]');
      return new Set(Array.isArray(raw) ? raw : []);
    } catch {
      return new Set();
    }
  })();

  function saveClosedCovers() {
    localStorage.setItem('cg_closed_covers', JSON.stringify(Array.from(closedWidgetCovers)));
  }

  function setWidgetCoverClosed(widgetId, isClosed) {
    const widget = $(`.board-widget[data-widget-id="${widgetId}"]`);
    if (!widget) return;
    if (isClosed) closedWidgetCovers.add(widgetId);
    else closedWidgetCovers.delete(widgetId);
    saveClosedCovers();
    widget.classList.toggle('cover-closed', isClosed);
    widget.style.transform = '';
    updateToggleAllCoversBtn();
  }

  function updateToggleAllCoversBtn() {
    const btn = $('#toggle-all-covers-btn');
    if (!btn) return;
    const anyOpen = !bookCoverOpen || $$('.board-widget.has-cover').some((w) => !w.classList.contains('cover-closed'));
    btn.textContent = anyOpen ? 'Close covers' : 'Open covers';
  }

  function setupWidgetCovers() {
    const year = String(new Date().getFullYear());
    $$('.board-widget').forEach((widget) => {
      const id = widget.dataset.widgetId;
      if (!id || id === 'book') return;
      if (widget.querySelector('.widget-front-cover')) return;

      widget.classList.add('has-cover');
      if (closedWidgetCovers.has(id)) {
        widget.classList.add('cover-closed');
      }

      const matrix = WIDGET_DOT_MATRICES[id] || PASSPORT_DOT_MATRIX;
      const emblem = el('div', { class: 'cover-dot-emblem', 'aria-hidden': 'true' });
      for (const row of matrix) {
        for (const ch of row) {
          emblem.appendChild(el('span', { class: `emblem-dot ${ch === '1' ? 'on' : 'off'}` }));
        }
      }

      const dapple = el('div', { class: 'cover-dappled-light', 'aria-hidden': 'true' });
      const cover = el(
        'div',
        {
          class: 'widget-front-cover',
          role: 'button',
          tabindex: '0',
          title: `Click to open ${WIDGET_LABELS[id] || id}`,
        },
        [
          el('div', { class: 'cover-pebble-tex', 'aria-hidden': 'true' }),
          el('div', { class: 'cover-spine-crease', 'aria-hidden': 'true' }),
          dapple,
          el('div', { class: 'cover-top-meta' }, [
            el('span', { text: 'CG STUDIO' }),
            el('span', { text: year }),
          ]),
          el('h3', { class: 'cover-book-title', text: (WIDGET_LABELS[id] || id).toUpperCase() }),
          emblem,
          el('div', { class: 'cover-bottom-meta' }, [
            el('span', { class: 'cover-owner', text: 'COMMON GROUND' }),
          ]),
        ]
      );

      cover.addEventListener('click', () => setWidgetCoverClosed(id, false));
      cover.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setWidgetCoverClosed(id, false);
        }
      });
      cover.addEventListener('mousemove', (e) => {
        if (!widget.classList.contains('cover-closed')) return;
        const r = cover.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width - 0.5;
        const ny = (e.clientY - r.top) / r.height - 0.5;
        cover.style.transform = `perspective(1200px) rotateX(${(-ny * 6).toFixed(2)}deg) rotateY(${(nx * 8).toFixed(2)}deg)`;
        dapple.style.transform = `translate(${(-nx * 12).toFixed(1)}px, ${(-ny * 12).toFixed(1)}px)`;
      });
      cover.addEventListener('mouseleave', () => {
        cover.style.transform = '';
        dapple.style.transform = '';
      });

      widget.appendChild(cover);
    });
    updateToggleAllCoversBtn();
  }

  function setPanelSize(id, size) {
    layoutState.sizes = { ...(layoutState.sizes || {}), [id]: size };
    saveLayout();
    applyLayout();
  }

  // Moves a panel without dragging, so the board can be arranged by keyboard and on touch screens
  function movePanel(id, direction) {
    const names = ['left', 'center', 'right'];
    const columns = layoutState.columns;
    const from = names.find((name) => (columns[name] || []).includes(id));
    if (!from) return;
    const hidden = new Set(layoutState.hiddenWidgets || []);
    const list = columns[from];
    const at = list.indexOf(id);
    if (direction === 'up' || direction === 'down') {
      const step = direction === 'up' ? -1 : 1;
      let to = at + step;
      while (list[to] && hidden.has(list[to])) to += step;
      if (!list[to]) return;
      list.splice(at, 1);
      list.splice(to, 0, id);
    } else {
      const target = names[names.indexOf(from) + (direction === 'left' ? -1 : 1)];
      if (!target) return;
      list.splice(at, 1);
      columns[target].unshift(id);
    }
    saveLayout();
    applyLayout();
    $(`.board-widget[data-widget-id="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  let maximizedId = '';
  function setMaximized(id) {
    const before = maximizedId;
    maximizedId = id || '';
    $$('.board-widget').forEach((w) => w.classList.toggle('widget-max', w.dataset.widgetId === maximizedId));
    document.body.classList.toggle('has-max', Boolean(maximizedId));
    drawWorkflow();
    if (!maximizedId && before) $(`.board-widget[data-widget-id="${before}"] .panel-menu-btn`)?.focus({ preventScroll: true });
  }

  // Opens, uncovers and scrolls to a panel (used by search)
  function revealPanel(id) {
    if (maximizedId && maximizedId !== id) setMaximized('');
    const onDesk = document.body.classList.contains('view-desk');
    if (!onDesk) {
      if ((layoutState.hiddenWidgets || []).includes(id)) {
        const sec = ['work', 'create', 'talk', 'accounts'].find((s) => DESK_PRESETS[s].includes(id));
        if (sec) applyDeskPreset(sec, { switchView: true });
        else toggleWidgetVisibility(id, true);
      }
      if ((layoutState.collapsedWidgets || []).includes(id)) toggleWidgetCollapsed(id, false);
    }
    if (id === 'book') setBookCoverOpen(true);
    else setWidgetCoverClosed(id, false);
    const widget = $(`.board-widget[data-widget-id="${id}"]`);
    if (!widget) return null;
    if (CG.openOnDesk?.(id)) return widget;
    widget.scrollIntoView({ block: 'center', behavior: 'smooth' });
    widget.classList.remove('panel-flash');
    void widget.offsetWidth;
    widget.classList.add('panel-flash');
    return widget;
  }

  function openPanelMenu(id, anchor) {
    const names = ['left', 'center', 'right'];
    const column = names.findIndex((name) => (layoutState.columns[name] || []).includes(id));
    const size = layoutState.sizes?.[id] || 'normal';
    const isMax = maximizedId === id;
    const isBook = id === 'book';
    const isCollapsed = (layoutState.collapsedWidgets || []).includes(id);
    const onDesk = document.body.classList.contains('view-desk');
    const canArrange = !layoutState.freeMode && !isMax && !onDesk;
    CGUI.menu(
      anchor,
      [
        isBook ? null : { label: isMax ? 'Exit full screen' : 'Full screen', icon: isMax ? 'shrink' : 'expand', onSelect: () => setMaximized(isMax ? '' : id) },
        isBook || isMax || onDesk ? null : { label: isCollapsed ? 'Expand panel' : 'Collapse panel', icon: isCollapsed ? 'chevronDown' : 'chevronUp', onSelect: () => toggleWidgetCollapsed(id) },
        ...(canArrange
          ? [
              isBook ? null : { label: size === 'compact' ? 'Standard height' : 'Compact height', icon: 'swap', onSelect: () => setPanelSize(id, size === 'compact' ? 'normal' : 'compact') },
              isBook ? null : 'separator',
              { label: 'Move up', icon: 'up', onSelect: () => movePanel(id, 'up') },
              { label: 'Move down', icon: 'down', onSelect: () => movePanel(id, 'down') },
              column > 0 ? { label: 'Move left', icon: 'left', onSelect: () => movePanel(id, 'left') } : null,
              column < 2 ? { label: 'Move right', icon: 'right', onSelect: () => movePanel(id, 'right') } : null,
            ]
          : []),
        onDesk ? null : 'separator',
        isBook ? { label: 'Export as CSV', icon: 'download', onSelect: () => $('#accounts-export-link').click() } : null,
        isBook && state.books.length > 1 ? { label: 'Delete this book…', icon: 'trash', danger: true, onSelect: () => $('#delete-book-btn').click() } : null,
        isMax || onDesk ? null : { label: 'Close cover', icon: 'book', onSelect: () => (isBook ? setBookCoverOpen(false) : setWidgetCoverClosed(id, true)) },
        onDesk ? null : {
          label: 'Hide panel',
          icon: 'eyeOff',
          onSelect: () => {
            setMaximized('');
            toggleWidgetVisibility(id, false);
            showToast(`${WIDGET_LABELS[id] || id} hidden`, { actionLabel: 'Undo', onAction: () => toggleWidgetVisibility(id, true) });
          },
        },
      ],
      { label: `${WIDGET_LABELS[id] || id} options` }
    );
  }

  function setupWorkspaceRearrange() {
    let draggedWidgetId = null;

    $$('.board-widget').forEach((widget) => {
      const id = widget.dataset.widgetId;
      const grip = widget.querySelector('.drag-grip');
      const actionsBar = widget.querySelector('.widget-actions') || widget.querySelector('.book-header-controls');

      if (actionsBar && id !== 'book' && !actionsBar.querySelector('.panel-collapse-btn')) {
        actionsBar.appendChild(
          el('button', {
            type: 'button',
            class: 'icon-btn panel-collapse-btn',
            title: `Collapse ${WIDGET_LABELS[id] || id}`,
            'aria-expanded': 'true',
            icon: 'chevronUp',
            onclick: () => toggleWidgetCollapsed(id),
          })
        );
      }

      if (actionsBar && !actionsBar.querySelector('.panel-menu-btn')) {
        actionsBar.appendChild(
          el('button', {
            type: 'button',
            class: 'icon-btn panel-menu-btn',
            title: `${WIDGET_LABELS[id] || id} options`,
            'aria-haspopup': 'menu',
            'aria-expanded': 'false',
            icon: 'more',
            onclick: (e) => openPanelMenu(id, e.currentTarget),
          })
        );
      }

      if (!grip) return;

      // Grid HTML5 Drag when not in freeMode
      grip.addEventListener('mousedown', () => {
        if (!layoutState.freeMode) {
          widget.setAttribute('draggable', 'true');
        }
      });

      widget.addEventListener('dragstart', (e) => {
        if (layoutState.freeMode) {
          e.preventDefault();
          return;
        }
        draggedWidgetId = widget.dataset.widgetId;
        widget.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggedWidgetId);
      });

      widget.addEventListener('dragend', () => {
        widget.setAttribute('draggable', 'false');
        widget.classList.remove('dragging');
        $$('.drag-over-target').forEach((n) => n.classList.remove('drag-over-target'));
        $$('.col-drop-active').forEach((n) => n.classList.remove('col-drop-active'));
        draggedWidgetId = null;
      });

      widget.addEventListener('dragover', (e) => {
        if (layoutState.freeMode || !draggedWidgetId || draggedWidgetId === widget.dataset.widgetId) return;
        e.preventDefault();
        widget.classList.add('drag-over-target');
      });

      widget.addEventListener('dragleave', () => {
        widget.classList.remove('drag-over-target');
      });

      widget.addEventListener('drop', (e) => {
        if (layoutState.freeMode || !draggedWidgetId) return;
        e.preventDefault();
        e.stopPropagation();
        const targetId = widget.dataset.widgetId;
        if (targetId === draggedWidgetId) return;

        // Remove draggedWidgetId from its old column
        for (const col of ['left', 'center', 'right']) {
          layoutState.columns[col] = (layoutState.columns[col] || []).filter((id) => id !== draggedWidgetId);
        }
        // Insert before targetId in target's column
        const targetCol = widget.closest('.grid-column')?.dataset.col || 'center';
        const arr = layoutState.columns[targetCol] || [];
        const idx = arr.indexOf(targetId);
        arr.splice(idx === -1 ? arr.length : idx, 0, draggedWidgetId);
        layoutState.columns[targetCol] = arr;
        saveLayout();
        applyLayout();
      });

      // Free-Mode Pointer Drag
      let freeDragging = false;
      let startX = 0;
      let startY = 0;
      let origLeft = 0;
      let origTop = 0;

      grip.addEventListener('pointerdown', (e) => {
        if (!layoutState.freeMode) return;
        e.preventDefault();
        freeDragging = true;
        startX = e.clientX;
        startY = e.clientY;
        origLeft = parseInt(widget.style.left || '20', 10);
        origTop = parseInt(widget.style.top || '20', 10);
        widget.style.zIndex = '40';
        grip.setPointerCapture(e.pointerId);
      });

      grip.addEventListener('pointermove', (e) => {
        if (!freeDragging) return;
        const nextLeft = Math.max(6, origLeft + (e.clientX - startX));
        const nextTop = Math.max(6, origTop + (e.clientY - startY));
        widget.style.left = `${nextLeft}px`;
        widget.style.top = `${nextTop}px`;
      });

      grip.addEventListener('pointerup', (e) => {
        if (!freeDragging) return;
        freeDragging = false;
        widget.style.zIndex = '10';
        const id = widget.dataset.widgetId;
        layoutState.freeRects[id] = {
          left: parseInt(widget.style.left || '20', 10),
          top: parseInt(widget.style.top || '20', 10),
          width: widget.offsetWidth,
          height: widget.offsetHeight,
        };
        saveLayout();
        try { grip.releasePointerCapture(e.pointerId); } catch {}
      });

      // Persist free resize changes via mouseup on widget
      widget.addEventListener('mouseup', () => {
        if (!layoutState.freeMode) return;
        const id = widget.dataset.widgetId;
        layoutState.freeRects[id] = {
          left: parseInt(widget.style.left || '20', 10),
          top: parseInt(widget.style.top || '20', 10),
          width: widget.offsetWidth,
          height: widget.offsetHeight,
        };
        saveLayout();
      });
    });

    // Drop into empty column space
    $$('.grid-column').forEach((colEl) => {
      colEl.addEventListener('dragover', (e) => {
        if (layoutState.freeMode || !draggedWidgetId) return;
        e.preventDefault();
        colEl.classList.add('col-drop-active');
      });
      colEl.addEventListener('dragleave', () => colEl.classList.remove('col-drop-active'));
      colEl.addEventListener('drop', (e) => {
        if (layoutState.freeMode || !draggedWidgetId) return;
        e.preventDefault();
        colEl.classList.remove('col-drop-active');
        const colName = colEl.dataset.col;
        for (const c of ['left', 'center', 'right']) {
          layoutState.columns[c] = (layoutState.columns[c] || []).filter((id) => id !== draggedWidgetId);
        }
        layoutState.columns[colName].push(draggedWidgetId);
        saveLayout();
        applyLayout();
      });
    });
  }

  // FILE UPLOAD HELPERS
  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  async function uploadImageFiles(files, { attachToDiscussion = false } = {}) {
    const caption = $('#image-caption-input').value.trim();
    for (const file of files) {
      try {
        const dataBase64 = await readFileAsDataUrl(file);
        const { image } = await api('/api/images', {
          method: 'POST',
          body: JSON.stringify({
            projectId: activeProjectId,
            filename: file.name,
            mimeType: file.type || 'image/png',
            dataBase64,
            caption: caption || file.name,
          }),
        });
        if (attachToDiscussion) {
          attachedImageId = image.id;
          updateReplyAndAttachBars();
        }
        showToast(`Uploaded ${file.name}`);
      } catch (err) {
        showToast(err.message);
      }
    }
    $('#image-caption-input').value = '';
    $('#image-file-input').value = '';
    $('#discussion-image-input').value = '';
  }

  async function uploadDocumentFiles(files) {
    const titleInput = $('#doc-title-input').value.trim();
    for (const file of files) {
      try {
        const res = await reach('/api/documents/upload', {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name),
            'X-Title': encodeURIComponent(titleInput || file.name),
            'X-Project-Id': activeProjectId,
            ...uploadHeaders(),
          },
          body: file,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Document upload failed');
        showToast(`Uploaded ${file.name}`);
      } catch (err) {
        showToast(err.message);
      }
    }
    $('#doc-title-input').value = '';
    $('#doc-file-input').value = '';
  }

  async function uploadReelFile(file) {
    if (!file) return;
    const title = $('#reel-title-input').value.trim() || file.name;
    try {
      showToast(`Uploading ${file.name}...`);
      const res = await reach('/api/reels/upload', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'video/mp4',
          'X-File-Name': encodeURIComponent(file.name),
          'X-Title': encodeURIComponent(title),
          'X-Project-Id': activeProjectId,
          ...uploadHeaders(),
        },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Video upload failed');
      $('#reel-title-input').value = '';
      $('#reel-file-input').value = '';
      showToast('Video reel uploaded!');
    } catch (err) {
      showToast(err.message);
    }
  }

  // =====================================================
  // SUBMIT COMPLETED WORK & REVIEW
  // =====================================================
  let submissionTodoId = '';
  function openSubmissionModal(todo, mode) {
    submissionTodoId = todo.id;
    const modal = $('#submission-modal');
    const sub = todo.submission;
    $('#submission-title').textContent = mode === 'submit' ? `Submit work: ${todo.title}` : mode === 'review' ? `Review: ${todo.title}` : todo.title;
    $('#submission-submit-area').classList.toggle('hidden', mode !== 'submit');
    $('#submission-view-area').classList.toggle('hidden', mode === 'submit' || !sub);
    $('#submission-review-area').classList.toggle('hidden', mode !== 'review');
    if (mode === 'submit') {
      $('#submission-note').value = '';
      $('#submission-link').value = '';
      const sel = $('#submission-attach');
      sel.innerHTML = '';
      sel.appendChild(el('option', { value: '', text: 'No attachment' }));
      const files = (state.files || []).filter((f) => f.projectId === todo.projectId || true);
      if (files.length) {
        const g = el('optgroup', { label: 'Shared docs & slides' });
        files.forEach((f) => g.appendChild(el('option', { value: `file:${f.id}`, text: `${f.kind === 'deck' ? '[Deck]' : '[Doc]'} ${f.title}` })));
        sel.appendChild(g);
      }
      if ((state.documents || []).length) {
        const g = el('optgroup', { label: 'Uploaded files' });
        state.documents.forEach((d) => g.appendChild(el('option', { value: `doc:${d.id}`, text: d.title })));
        sel.appendChild(g);
      }
    }
    if (sub) {
      const box = $('#submission-view-area');
      box.innerHTML = '';
      const file = sub.fileId ? (state.files || []).find((f) => f.id === sub.fileId) : null;
      const doc = sub.documentId ? (state.documents || []).find((d) => d.id === sub.documentId) : null;
      box.append(
        el('div', { class: 'submission-meta' }, [
          authorBadge(sub.by),
          el('span', { class: 'muted-text', text: `submitted ${formatRelativeTime(sub.submittedAt)}` }),
          el('span', { class: `submission-pill sub-${sub.status}`, text: { submitted: 'In review', approved: 'Approved', changes: 'Changes asked' }[sub.status] }),
        ]),
        sub.note ? el('p', { class: 'submission-note', text: sub.note }) : null,
        file ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: `Open ${file.title}`, onclick: () => { modal.close(); CG.emit('open-file', file.id); } }) : null,
        doc ? el('a', { class: 'btn btn-secondary btn-sm', href: doc.url, target: '_blank', rel: 'noopener', text: `Open ${doc.title}` }) : null,
        sub.linkUrl ? el('a', { class: 'btn btn-secondary btn-sm', href: sub.linkUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Open link' }) : null,
        sub.reviewedBy ? el('p', { class: 'muted-text', text: `${getUser(sub.reviewedBy).name}: ${sub.reviewComment || (sub.status === 'approved' ? 'Approved' : 'Please make changes')}` }) : null
      );
    }
    $('#submission-review-comment').value = '';
    if (!modal.open) modal.showModal();
  }

  function bindSubmissionEvents() {
    $('#close-submission-modal').addEventListener('click', () => $('#submission-modal').close());
    $('#submission-send-btn').addEventListener('click', async () => {
      const attach = $('#submission-attach').value;
      const body = {
        note: $('#submission-note').value.trim(),
        linkUrl: $('#submission-link').value.trim(),
        fileId: attach.startsWith('file:') ? attach.slice(5) : '',
        documentId: attach.startsWith('doc:') ? attach.slice(4) : '',
      };
      try {
        await api(`/api/todos/${submissionTodoId}/submit`, { method: 'POST', body: JSON.stringify(body) });
        $('#submission-modal').close();
        showToast('Submitted for review');
      } catch (err) {
        showToast(err.message);
      }
    });
    for (const [btnId, decision] of [['#submission-approve-btn', 'approved'], ['#submission-changes-btn', 'changes']]) {
      $(btnId).addEventListener('click', async () => {
        try {
          await api(`/api/todos/${submissionTodoId}/review`, {
            method: 'POST',
            body: JSON.stringify({ decision, comment: $('#submission-review-comment').value.trim() }),
          });
          $('#submission-modal').close();
          showToast(decision === 'approved' ? 'Approved — task marked done' : 'Sent back for changes');
        } catch (err) {
          showToast(err.message);
        }
      });
    }
  }

  // =====================================================
  // SHARED HUB for the feature modules (office.js, meeting.js, team.js)
  // =====================================================
  const hubHandlers = new Map();
  const CG = (window.CG = {
    api,
    reach,
    myWork,
    setTodoDone,
    upcomingEvents,
    el,
    $,
    $$,
    showToast,
    uploadHeaders,
    clientId,
    getUser,
    authorBadge,
    formatRelativeTime,
    getActiveProject,
    switchProject,
    switchWorkspace,
    revealPanel,
    applyTheme,
    applyDeskPreset,
    syncDock: renderDeskDock,
    openLightbox,
    openWorkspaceModal,
    openInviteModal,
    deleteWithUndo,
    describeDue,
    formatMoney,
    isoDate,
    drawShapeItem,
    redrawBoards() { renderWhiteboard(); drawWorkflow(); },
    exitFullScreen() { if (maximizedId) setMaximized(''); },
    setPlace(id) { if (deskPlace !== id) { deskPlace = id; sendPresenceHeartbeat(); } },
    get bookBalance() { return $('#acc-net-balance')?.textContent || ''; },
    get activeBook() { return getActiveBook(); },
    canManage,
    setActivePool,
    switchBook,
    selectCalendarDate,
    setTodoFilter(name) { $(`#todo-filter-pills [data-filter="${name}"]`)?.click(); },
    get workspaces() { return me.workspaces; },
    get panelLabels() { return WIDGET_LABELS; },
    get panelIcons() { return WIDGET_ICONS; },
    get state() { return state; },
    get activeUserId() { return activeUserId; },
    get activeProjectId() { return activeProjectId; },
    get activeWorkspaceId() { return activeWorkspaceId; },
    get isOwner() { return me.workspaces.find((w) => w.id === activeWorkspaceId)?.role === 'owner'; },
    on(name, fn) {
      if (!hubHandlers.has(name)) hubHandlers.set(name, new Set());
      hubHandlers.get(name).add(fn);
    },
    emit(name, payload) {
      for (const fn of hubHandlers.get(name) || []) {
        try { fn(payload); } catch (err) { console.error(err); }
      }
    },
  });
  const FORWARDED_EVENTS = ['alert', 'alerts_read', 'file_update', 'file_presence', 'meeting', 'rtc'];

  // =====================================================
  // WORKFLOW DESIGNER (per project, synced live)
  // =====================================================
  let wfDraft = { nodes: [], edges: [] };
  let wfProjectId = '';
  let wfSelectedId = '';
  let wfLinkMode = false;
  let wfLinkFrom = '';
  let wfDirty = false;
  let wfDragging = false;
  let wfSaveTimer = null;
  const WF_LABELS = { start: 'Start', task: 'New task', decision: 'Decision?', review: 'Review', end: 'Done' };

  function wfSetStatus(text) {
    $('#wf-status-label').textContent = text;
  }

  function wfScheduleSave() {
    wfDirty = true;
    wfSetStatus('Saving…');
    clearTimeout(wfSaveTimer);
    wfSaveTimer = setTimeout(async () => {
      try {
        await api('/api/workflows', { method: 'PUT', body: JSON.stringify({ projectId: wfProjectId, ...wfDraft }) });
        wfDirty = false;
        wfSetStatus('Saved');
      } catch (err) {
        wfSetStatus('Not saved');
        showToast(err.message);
      }
    }, 500);
  }

  function renderWorkflow() {
    if (!$('#wf-canvas')) return;
    const remote = (state.workflows || {})[activeProjectId];
    if (wfProjectId !== activeProjectId || (!wfDirty && !wfDragging)) {
      if (wfProjectId !== activeProjectId) {
        wfSelectedId = '';
        wfLinkFrom = '';
      }
      wfProjectId = activeProjectId;
      wfDraft = remote ? structuredClone({ nodes: remote.nodes || [], edges: remote.edges || [] }) : { nodes: [], edges: [] };
    }
    drawWorkflow();
  }

  function drawWorkflow() {
    const nodesWrap = $('#wf-nodes');
    const existing = new Map($$('#wf-nodes .wf-node').map((n) => [n.dataset.id, n]));
    const keep = new Set();
    for (const node of wfDraft.nodes) {
      keep.add(node.id);
      let elNode = existing.get(node.id);
      if (!elNode) {
        elNode = el('div', { class: 'wf-node', 'data-id': node.id });
        attachWorkflowNodeEvents(elNode);
        nodesWrap.appendChild(elNode);
      }
      elNode.className = `wf-node k-${node.kind} s-${node.status || 'todo'} ${node.id === wfSelectedId ? 'selected' : ''} ${node.id === wfLinkFrom ? 'link-source' : ''}`;
      elNode.style.left = `${node.x}px`;
      elNode.style.top = `${node.y}px`;
      elNode.innerHTML = '';
      elNode.appendChild(document.createTextNode(node.label || WF_LABELS[node.kind]));
      const who = node.assigneeId ? getUser(node.assigneeId).name : '';
      const statusText = { todo: '', doing: 'in progress', done: 'done' }[node.status || 'todo'];
      const sub = [who, statusText].filter(Boolean).join(' · ');
      if (sub) elNode.appendChild(el('small', { text: sub }));
    }
    for (const [id, n] of existing) if (!keep.has(id)) n.remove();

    // Edges
    const svg = $('#wf-edges');
    svg.querySelectorAll('path').forEach((p) => { if (!p.closest('marker')) p.remove(); });
    let maxX = 0;
    let maxY = 0;
    const centerOf = (id) => {
      const nEl = nodesWrap.querySelector(`[data-id="${CSS.escape(id)}"]`);
      if (!nEl) return null;
      return { x: nEl.offsetLeft, y: nEl.offsetTop, w: nEl.offsetWidth, h: nEl.offsetHeight };
    };
    for (const node of wfDraft.nodes) {
      const b = centerOf(node.id);
      if (b) { maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h); }
    }
    for (const edge of wfDraft.edges) {
      const a = centerOf(edge.from);
      const b = centerOf(edge.to);
      if (!a || !b) continue;
      const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
      // Clip the end point to the target box edge so the arrow is visible
      const dx = bx - ax, dy = by - ay;
      const tx = dx === 0 ? Infinity : (b.w / 2 + 4) / Math.abs(dx);
      const ty = dy === 0 ? Infinity : (b.h / 2 + 4) / Math.abs(dy);
      const t = Math.min(tx, ty, 1);
      const ex = bx - dx * t, ey = by - dy * t;
      const mx = (ax + ex) / 2;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${ax},${ay} C${mx},${ay} ${mx},${ey} ${ex},${ey}`);
      path.setAttribute('marker-end', 'url(#wf-arrowhead)');
      svg.appendChild(path);
    }
    svg.style.width = maxX + 40 > $('#wf-canvas').clientWidth ? `${maxX + 40}px` : '100%';
    svg.style.height = maxY + 40 > $('#wf-canvas').clientHeight ? `${maxY + 40}px` : '100%';
    $('#wf-hint').classList.toggle('hidden', wfDraft.nodes.length > 0);

    // Inspector
    const sel = wfDraft.nodes.find((n) => n.id === wfSelectedId);
    $('#wf-inspector').classList.toggle('hidden', !sel);
    if (sel) {
      const assigneeSel = $('#wf-node-assignee');
      assigneeSel.innerHTML = '';
      assigneeSel.appendChild(el('option', { value: '', text: 'Unassigned' }));
      for (const u of state.users) assigneeSel.appendChild(el('option', { value: u.id, text: u.name }));
      assigneeSel.value = sel.assigneeId || '';
      if (document.activeElement !== $('#wf-node-label')) $('#wf-node-label').value = sel.label || '';
      $('#wf-node-status').value = sel.status || 'todo';
    }
  }

  function attachWorkflowNodeEvents(nodeEl) {
    let start = null;
    nodeEl.addEventListener('pointerdown', (e) => {
      const id = nodeEl.dataset.id;
      if (wfLinkMode) {
        if (!wfLinkFrom) {
          wfLinkFrom = id;
        } else if (wfLinkFrom !== id) {
          const exists = wfDraft.edges.some((ed) => ed.from === wfLinkFrom && ed.to === id);
          if (!exists) wfDraft.edges.push({ from: wfLinkFrom, to: id });
          wfLinkFrom = '';
          wfScheduleSave();
        }
        drawWorkflow();
        return;
      }
      wfSelectedId = id;
      const node = wfDraft.nodes.find((n) => n.id === id);
      if (!node) return;
      start = { px: e.clientX, py: e.clientY, x: node.x, y: node.y, moved: false };
      wfDragging = true;
      nodeEl.setPointerCapture(e.pointerId);
      drawWorkflow();
    });
    nodeEl.addEventListener('pointermove', (e) => {
      if (!start) return;
      const node = wfDraft.nodes.find((n) => n.id === nodeEl.dataset.id);
      if (!node) return;
      const dx = e.clientX - start.px;
      const dy = e.clientY - start.py;
      if (Math.abs(dx) + Math.abs(dy) > 2) start.moved = true;
      node.x = Math.max(0, Math.round(start.x + dx));
      node.y = Math.max(0, Math.round(start.y + dy));
      drawWorkflow();
    });
    const end = () => {
      if (start?.moved) wfScheduleSave();
      start = null;
      wfDragging = false;
    };
    nodeEl.addEventListener('pointerup', end);
    nodeEl.addEventListener('pointercancel', end);
    nodeEl.addEventListener('dblclick', async () => {
      const node = wfDraft.nodes.find((n) => n.id === nodeEl.dataset.id);
      if (!node) return;
      const next = await CGUI.prompt({ title: 'Rename step', value: node.label || '', maxLength: 80, confirmLabel: 'Rename' });
      if (next !== null) {
        node.label = next.trim().slice(0, 80);
        wfScheduleSave();
        drawWorkflow();
      }
    });
  }

  function bindWorkflowEvents() {
    const addStep = (kind) => {
        const canvas = $('#wf-canvas');
        const count = wfDraft.nodes.length;
        const node = {
          id: 'wfn_' + Math.random().toString(36).slice(2, 10),
          kind,
          label: WF_LABELS[kind],
          assigneeId: '',
          status: 'todo',
          x: canvas.scrollLeft + 20 + (count % 4) * 160,
          y: canvas.scrollTop + 20 + Math.floor(count / 4) * 80,
        };
        wfDraft.nodes.push(node);
        // Auto-link from the selected step so building a flow is quick
        if (wfSelectedId && wfDraft.nodes.some((n) => n.id === wfSelectedId)) {
          wfDraft.edges.push({ from: wfSelectedId, to: node.id });
        }
        wfSelectedId = node.id;
        wfScheduleSave();
        drawWorkflow();
    };
    $('#wf-add-btn').addEventListener('click', (e) =>
      CGUI.menu(e.currentTarget, [
        { label: 'Start', icon: 'play', onSelect: () => addStep('start') },
        { label: 'Task', icon: 'square', onSelect: () => addStep('task') },
        { label: 'Decision', icon: 'diamond', onSelect: () => addStep('decision') },
        { label: 'Review', icon: 'check', onSelect: () => addStep('review') },
        { label: 'End', icon: 'circle', onSelect: () => addStep('end') },
      ], { label: 'Add a step' })
    );
    $('#wf-hint').appendChild(CGUI.emptyState({ icon: 'flow', title: 'Map out how work gets done', hint: 'Add steps, then connect them.', actionLabel: 'Add the first step', onAction: () => addStep('start') }));
    $('#wf-connect-btn').addEventListener('click', () => {
      wfLinkMode = !wfLinkMode;
      wfLinkFrom = '';
      $('#wf-connect-btn').classList.toggle('active', wfLinkMode);
      $('#wf-connect-btn').setAttribute('aria-pressed', String(wfLinkMode));
      if (wfLinkMode) showToast('Pick a step, then the step it leads to');
      drawWorkflow();
    });
    $('#wf-delete-btn').addEventListener('click', () => {
      if (!wfSelectedId) {
        showToast('Select a step first');
        return;
      }
      wfDraft.nodes = wfDraft.nodes.filter((n) => n.id !== wfSelectedId);
      wfDraft.edges = wfDraft.edges.filter((e) => e.from !== wfSelectedId && e.to !== wfSelectedId);
      wfSelectedId = '';
      wfScheduleSave();
      drawWorkflow();
    });
    $('#wf-canvas').addEventListener('pointerdown', (e) => {
      if (e.target.closest('.wf-node')) return;
      wfSelectedId = '';
      wfLinkFrom = '';
      drawWorkflow();
    });
    const updateSel = (field, value) => {
      const node = wfDraft.nodes.find((n) => n.id === wfSelectedId);
      if (!node) return;
      node[field] = value;
      wfScheduleSave();
      drawWorkflow();
    };
    $('#wf-node-label').addEventListener('input', (e) => updateSel('label', e.target.value.slice(0, 80)));
    $('#wf-node-assignee').addEventListener('change', (e) => updateSel('assigneeId', e.target.value));
    $('#wf-node-status').addEventListener('change', (e) => updateSel('status', e.target.value));
  }

  // =====================================================
  // THEMES
  // =====================================================
  function applyTheme(name) {
    const theme = CGUI.applyThemeAttributes(name);
    localStorage.setItem('cg_theme', theme);
    $$('.theme-swatch').forEach((b) => b.classList.toggle('active', b.dataset.themeName === theme));
    if (typeof renderWhiteboard === 'function' && state.projects.length) renderWhiteboard();
  }

  const DESK_BACKGROUNDS = ['studio', 'cutting-mat', 'oak-table', 'walnut-table', 'corkboard', 'blueprint', 'dot-grid'];
  const DESK_BOOK_PALETTES = {
    studio: ['#2f57e6', '#0f766e', '#7c3aed'],
    'cutting-mat': ['#2f57e6', '#0f766e', '#d9534f'],
    'oak-table': ['#5c3a21', '#3f6212', '#b45309'],
    'walnut-table': ['#242b2e', '#881337', '#9a3412'],
    'corkboard': ['#0f766e', '#3730a3', '#c2410c'],
    'blueprint': ['#0f172a', '#0369a1', '#1d4ed8'],
    'dot-grid': ['#242b2e', '#f39c12', '#4f46e5'],
  };

  function applyDeskBg(name) {
    const desk = DESK_BACKGROUNDS.includes(name) ? name : 'studio';
    document.documentElement.setAttribute('data-desk', desk);
    localStorage.setItem('cg_desk_bg', desk);
    $$('.desk-swatch').forEach((b) => b.classList.toggle('active', b.dataset.deskName === desk));
    if (state.books && state.books.length) renderAccountBook();
  }

  // =====================================================
  // MUSIC PLAYER (built-in ambient sounds + your own files/URLs)
  // =====================================================
  const music = {
    tracks: [
      { title: 'Focus Ambient', sub: 'Built-in generated sound', kind: 'ambient', preset: 'focus' },
      { title: 'Soft Rain', sub: 'Built-in generated sound', kind: 'ambient', preset: 'rain' },
      ...(() => {
        try {
          return JSON.parse(localStorage.getItem('cg_music_urls') || '[]').map((u) => ({ title: u.title, sub: 'Stream / URL', kind: 'audio', src: u.src, saved: true }));
        } catch {
          return [];
        }
      })(),
    ],
    index: 0,
    playing: false,
    ctx: null,
    nodes: [],
    gain: null,
  };

  function stopAmbient() {
    for (const n of music.nodes) {
      try { n.stop?.(); } catch {}
      try { n.disconnect(); } catch {}
    }
    music.nodes = [];
  }

  function startAmbient(preset) {
    if (!music.ctx) {
      music.ctx = new (window.AudioContext || window.webkitAudioContext)();
      music.gain = music.ctx.createGain();
      music.gain.connect(music.ctx.destination);
    }
    music.ctx.resume();
    music.gain.gain.value = Number($('#music-volume').value) * 0.5;
    const ctx = music.ctx;
    if (preset === 'rain') {
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.2 + white * 0.04;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1400;
      src.connect(filter).connect(music.gain);
      src.start();
      music.nodes.push(src, filter);
    } else {
      // Slow evolving chord: A minor 9 voicing with gentle LFO
      const freqs = [110, 164.81, 220, 261.63, 329.63, 493.88];
      for (const [i, f] of freqs.entries()) {
        const osc = ctx.createOscillator();
        osc.type = i % 2 ? 'sine' : 'triangle';
        osc.frequency.value = f;
        const g = ctx.createGain();
        g.gain.value = 0.08 / (i + 1);
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 0.05 + i * 0.03;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 0.04 / (i + 1);
        lfo.connect(lfoGain).connect(g.gain);
        osc.connect(g).connect(music.gain);
        osc.start();
        lfo.start();
        music.nodes.push(osc, g, lfo, lfoGain);
      }
    }
  }

  function renderMusic() {
    const t = music.tracks[music.index];
    $('#music-title').textContent = t ? t.title : 'No track';
    $('#music-sub').textContent = t ? t.sub : '';
    $('#music-play-btn').replaceChildren(CGUI.icon(music.playing ? 'pause' : 'play', 18));
    $('#music-disc').classList.toggle('spinning', music.playing);
    const list = $('#music-playlist');
    list.innerHTML = '';
    music.tracks.forEach((tr, i) => {
      list.appendChild(
        el('li', { class: i === music.index ? 'active' : '', onclick: () => playTrack(i) }, [
          el('span', { text: tr.title }),
          tr.kind === 'ambient'
            ? null
            : el('button', {
                type: 'button',
                class: 'btn btn-ghost btn-sm',
                icon: 'close',
                title: 'Remove from playlist',
                onclick: (e) => {
                  e.stopPropagation();
                  if (i === music.index) pauseMusic();
                  music.tracks.splice(i, 1);
                  if (music.index >= music.tracks.length) music.index = 0;
                  saveMusicUrls();
                  renderMusic();
                },
              }),
        ])
      );
    });
  }

  function saveMusicUrls() {
    localStorage.setItem('cg_music_urls', JSON.stringify(music.tracks.filter((t) => t.saved).map((t) => ({ title: t.title, src: t.src }))));
  }

  function pauseMusic() {
    stopAmbient();
    $('#music-audio').pause();
    music.playing = false;
    renderMusic();
  }

  async function playTrack(i) {
    stopAmbient();
    const audio = $('#music-audio');
    audio.pause();
    music.index = (i + music.tracks.length) % music.tracks.length;
    const t = music.tracks[music.index];
    if (!t) return;
    try {
      if (t.kind === 'ambient') {
        startAmbient(t.preset);
      } else {
        audio.src = t.src;
        audio.volume = Number($('#music-volume').value);
        await audio.play();
      }
      music.playing = true;
    } catch {
      music.playing = false;
      showToast(`Could not play "${t.title}"`);
    }
    renderMusic();
  }

  function bindMusicEvents() {
    $('#music-toggle-btn').addEventListener('click', () => {
      $('#music-player').classList.toggle('hidden');
      $('#profile-popover').classList.add('hidden');
      renderMusic();
    });
    $('#music-close-btn').addEventListener('click', () => $('#music-player').classList.add('hidden'));
    $('#music-play-btn').addEventListener('click', () => (music.playing ? pauseMusic() : playTrack(music.index)));
    $('#music-next-btn').addEventListener('click', () => playTrack(music.index + 1));
    $('#music-prev-btn').addEventListener('click', () => playTrack(music.index - 1));
    $('#music-volume').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('#music-audio').volume = v;
      if (music.gain) music.gain.gain.value = v * 0.5;
    });
    $('#music-audio').addEventListener('ended', () => playTrack(music.index + 1));
    $('#music-add-file-btn').addEventListener('click', () => $('#music-file-input').click());
    $('#music-file-input').addEventListener('change', (e) => {
      for (const f of Array.from(e.target.files || [])) {
        music.tracks.push({ title: f.name.replace(/\.[^.]+$/, ''), sub: 'Your file (this session)', kind: 'audio', src: URL.createObjectURL(f) });
      }
      e.target.value = '';
      renderMusic();
    });
    $('#music-url-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const src = $('#music-url-input').value.trim();
      if (!/^https?:\/\//i.test(src)) return;
      const title = decodeURIComponent(src.split('/').pop().split('?')[0] || 'Stream').replace(/\.[^.]+$/, '') || 'Stream';
      music.tracks.push({ title, sub: 'Stream / URL', kind: 'audio', src, saved: true });
      saveMusicUrls();
      $('#music-url-input').value = '';
      renderMusic();
    });
  }

  // =====================================================
  // DRAG & DROP FILES ANYWHERE (images, Word, PowerPoint, PDF...)
  // =====================================================
  function bindGlobalDrop() {
    const overlay = $('#drop-overlay');
    let depth = 0;
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      overlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay.classList.add('hidden');
    });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      overlay.classList.add('hidden');
      const files = Array.from(e.dataTransfer.files || []);
      if (!files.length) return;
      const images = files.filter((f) => /^image\//.test(f.type));
      const videos = files.filter((f) => /^video\//.test(f.type));
      const audio = files.filter((f) => /^audio\//.test(f.type));
      const docs = files.filter((f) => !images.includes(f) && !videos.includes(f) && !audio.includes(f));
      if (images.length) {
        setActivePool('images');
        uploadImageFiles(images);
      }
      if (docs.length) {
        if (!images.length) setActivePool('documents');
        uploadDocumentFiles(docs);
      }
      for (const v of videos) uploadReelFile(v);
      if (audio.length) {
        for (const f of audio) {
          music.tracks.push({ title: f.name.replace(/\.[^.]+$/, ''), sub: 'Your file (this session)', kind: 'audio', src: URL.createObjectURL(f) });
        }
        $('#music-player').classList.remove('hidden');
        renderMusic();
        showToast(`Added ${audio.length} song(s) to the music player`);
      }
    });
  }

  function bindEvents() {
    // Floating Profile FAB & Popover
    const fab = $('#profile-fab-btn');
    const popover = $('#profile-popover');
    fab.addEventListener('click', (e) => {
      e.stopPropagation();
      popover.classList.toggle('hidden');
      fab.setAttribute('aria-expanded', String(!popover.classList.contains('hidden')));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      if (!popover.classList.contains('hidden')) {
        popover.classList.add('hidden');
        fab.setAttribute('aria-expanded', 'false');
        fab.focus();
      } else if (maximizedId && !document.body.classList.contains('editor-open')) setMaximized('');
      else if (!document.body.classList.contains('editor-open') && $('#call-overlay').classList.contains('hidden')) CG.closeOnDesk?.();
    });
    document.addEventListener('click', (e) => {
      if (!popover.contains(e.target) && !fab.contains(e.target)) {
        popover.classList.add('hidden');
        fab.setAttribute('aria-expanded', 'false');
      }
    });
    $('#appbar-invite-btn').addEventListener('click', () => openInviteModal());


    // Layout Controls
    $('#toggle-free-layout-btn').addEventListener('click', () => {
      if (!layoutState.freeMode) captureCurrentRectsBeforeFreeMode();
      layoutState.freeMode = !layoutState.freeMode;
      saveLayout();
      applyLayout();
      showToast(layoutState.freeMode ? 'Drag panels anywhere and resize them from the corner' : 'Panels snap to columns again');
    });

    $('#reset-layout-btn').addEventListener('click', () => {
      layoutState = structuredClone(DEFAULT_LAYOUT);
      saveLayout();
      applyLayout();
      showToast('Layout reset');
    });

    $('#toggle-all-covers-btn').addEventListener('click', () => {
      const anyOpen = !bookCoverOpen || $$('.board-widget.has-cover').some((w) => !w.classList.contains('cover-closed'));
      const closeAll = anyOpen;
      setBookCoverOpen(!closeAll);
      $$('.board-widget.has-cover').forEach((w) => setWidgetCoverClosed(w.dataset.widgetId, closeAll));
      updateToggleAllCoversBtn();
    });

    $$('.dock-preset-btn[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => applyDeskPreset(btn.dataset.preset));
    });
    $('#collapse-all-btn')?.addEventListener('click', toggleAllCollapsed);

    // Themes & Desk Background
    applyTheme(localStorage.getItem('cg_theme') || 'auto');
    CGUI.systemDark.addEventListener('change', () => {
      if (localStorage.getItem('cg_theme') === 'auto') applyTheme('auto');
    });
    $$('.theme-swatch').forEach((btn) =>
      btn.addEventListener('click', () => {
        const name = btn.dataset.themeName;
        applyTheme(name);
        if (['ocean', 'sunset', 'lavender', 'forest'].includes(name)) {
          applyDeskBg('dot-grid');
        }
      })
    );
    applyDeskBg(localStorage.getItem('cg_desk_bg') || 'studio');
    $$('.desk-swatch').forEach((btn) => btn.addEventListener('click', () => applyDeskBg(btn.dataset.deskName)));
    bindWorkflowEvents();
    bindMusicEvents();
    bindGlobalDrop();

    // Pool Icon Tabs
    $$('.pool-icon-btn').forEach((btn) => {
      btn.addEventListener('click', () => setActivePool(btn.dataset.pool));
    });

    // Add / Delete Book modal
    $('#add-project-btn').addEventListener('click', () => {
      $('#project-edit-id').value = '';
      $('#project-modal-title').textContent = 'New project';
      $('#project-save-btn').textContent = 'Create project';
      $('#project-delete-btn').classList.add('hidden');
      $('#project-form').reset();
      $('#project-color-input').value = '#f39c12';
      renderDeletedProjects(true);
      $('#project-modal').showModal();
    });

    $('#edit-project-btn').addEventListener('click', () => {
      const proj = getActiveProject();
      $('#project-edit-id').value = proj.id;
      $('#project-modal-title').textContent = 'Edit project';
      $('#project-save-btn').textContent = 'Save';
      $('#project-name-input').value = proj.name;
      $('#project-desc-input').value = proj.description || '';
      $('#project-color-input').value = proj.color || '#f39c12';
      $('#project-delete-btn').classList.toggle('hidden', state.projects.length <= 1 || !canManage(proj));
      renderDeletedProjects(false);
      $('#project-modal').showModal();
    });
    $('#close-project-modal').addEventListener('click', () => $('#project-modal').close());

    $('#project-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = $('#project-edit-id').value;
      const payload = {
        name: $('#project-name-input').value.trim(),
        description: $('#project-desc-input').value.trim(),
        color: $('#project-color-input').value,
      };
      try {
        if (editId) {
          await api(`/api/projects/${editId}`, { method: 'PATCH', body: JSON.stringify(payload) });
          showToast('Project updated');
        } else {
          const { project } = await api('/api/projects', { method: 'POST', body: JSON.stringify(payload) });
          switchProject(project.id);
          showToast(`Created "${project.name}"`);
        }
        $('#project-modal').close();
      } catch (err) {
        showToast(err.message);
      }
    });

    $('#project-delete-btn').addEventListener('click', async () => {
      const editId = $('#project-edit-id').value;
      if (!editId) return;
      const name = state.projects.find((p) => p.id === editId)?.name || 'this project';
      if (!(await CGUI.confirm({ title: `Delete “${name}”?`, message: 'It’s put away for everyone, with its messages, to-dos, notes, files and events. You can bring it all back later. Money stays in your account books.', confirmLabel: 'Delete project', danger: true }))) return;
      try {
        await api(`/api/projects/${editId}`, { method: 'DELETE' });
        $('#project-modal').close();
        showToast(`Deleted “${name}”`, { actionLabel: 'Undo', duration: 8000, onAction: () => restoreProject(editId) });
      } catch (err) {
        showToast(err.message);
      }
    });

    // Add / Delete Account Books
    $('#add-book-btn').addEventListener('click', () => {
      $('#book-form').reset();
      $('#book-color-input').value = '#0f766e';
      $('#book-modal').showModal();
    });
    $('#close-book-modal').addEventListener('click', () => $('#book-modal').close());
    $('#book-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const { book } = await api('/api/books', {
          method: 'POST',
          body: JSON.stringify({
            name: $('#book-name-input').value.trim(),
            icon: $('#book-icon-input').value.trim(),
            color: $('#book-color-input').value,
          }),
        });
        $('#book-modal').close();
        switchBook(book.id);
        showToast(`Opened new book "${book.name}"`);
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#delete-book-btn').addEventListener('click', async () => {
      const b = getActiveBook();
      if (state.books.length <= 1) return;
      if (!(await CGUI.confirm({ title: `Delete “${b.name}”?`, message: `Its entries move to “${state.books.find((x) => x.id !== b.id)?.name}”. This can’t be undone.`, confirmLabel: 'Delete book', danger: true }))) return;
      try {
        await api(`/api/books/${b.id}`, { method: 'DELETE' });
        showToast(`Deleted book "${b.name}"`);
      } catch (err) {
        showToast(err.message);
      }
    });

    // Settings & Lightbox
    $('#settings-btn').addEventListener('click', () => {
      popover.classList.add('hidden');
      $('#setting-ws-name').value = state.workspace?.name || 'Common Ground';
      $('#setting-ws-currency').value = state.workspace?.currency || 'USD';
      $('#settings-modal').showModal();
    });
    $('#close-settings-modal').addEventListener('click', () => $('#settings-modal').close());
    $('#settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/workspace', {
          method: 'PATCH',
          body: JSON.stringify({
            name: $('#setting-ws-name').value.trim(),
            currency: $('#setting-ws-currency').value,
          }),
        });
        $('#settings-modal').close();
        showToast('Settings saved');
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#close-lightbox-modal').addEventListener('click', () => $('#lightbox-modal').close());

    // Sticky Notes
    $('#toggle-new-sticky-btn').addEventListener('click', () => {
      $('#note-form').classList.toggle('hidden');
      if (!$('#note-form').classList.contains('hidden')) $('#note-title').focus();
    });
    $('#cancel-new-sticky-btn').addEventListener('click', () => $('#note-form').classList.add('hidden'));
    $('#notes-scope-btn').addEventListener('click', () => {
      notesProjectOnly = !notesProjectOnly;
      renderStickyNotes();
    });
    $('#note-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = $('#note-title').value.trim();
      const points = $('#note-points')
        .value.split('\n')
        .map((line) => line.replace(/^[-*•]\s*/, '').trim())
        .filter(Boolean)
        .map((text) => ({ text, highlighted: false }));
      const tags = $('#note-tags').value.split(',').map((t) => t.trim()).filter(Boolean);
      try {
        await api('/api/notes', {
          method: 'POST',
          body: JSON.stringify({
            projectId: activeProjectId,
            title,
            points,
            tags,
            color: $('#note-color').value,
            pinned: $('#note-pinned').checked,
          }),
        });
        $('#note-form').reset();
        $('#note-pinned').checked = true;
        $('#note-form').classList.add('hidden');
      } catch (err) {
        showToast(err.message);
      }
    });

    // Pool: Images
    const imgDrop = $('#image-dropzone');
    const imgInput = $('#image-file-input');
    $('#image-pick-btn').addEventListener('click', () => imgInput.click());
    imgInput.addEventListener('change', () => {
      if (imgInput.files?.length) uploadImageFiles(Array.from(imgInput.files));
    });
    imgDrop.addEventListener('dragover', (e) => { e.preventDefault(); imgDrop.classList.add('dragover'); });
    imgDrop.addEventListener('dragleave', () => imgDrop.classList.remove('dragover'));
    imgDrop.addEventListener('drop', (e) => {
      e.preventDefault();
      imgDrop.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) uploadImageFiles(Array.from(e.dataTransfer.files));
    });

    // Pool: Documents
    const docDrop = $('#doc-dropzone');
    const docInput = $('#doc-file-input');
    $('#doc-pick-btn').addEventListener('click', () => docInput.click());
    docInput.addEventListener('change', () => {
      if (docInput.files?.length) uploadDocumentFiles(Array.from(docInput.files));
    });
    docDrop.addEventListener('dragover', (e) => { e.preventDefault(); docDrop.classList.add('dragover'); });
    docDrop.addEventListener('dragleave', () => docDrop.classList.remove('dragover'));
    docDrop.addEventListener('drop', (e) => {
      e.preventDefault();
      docDrop.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) uploadDocumentFiles(Array.from(e.dataTransfer.files));
    });

    // Pool: Reels shortcuts
    $('#pool-reel-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = $('#pool-reel-url').value.trim();
      if (!url) return;
      try {
        await api('/api/reels', {
          method: 'POST',
          body: JSON.stringify({ projectId: activeProjectId, url }),
        });
        $('#pool-reel-url').value = '';
        showToast('Reel added to pool');
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#pool-upload-reel-btn').addEventListener('click', () => $('#reel-file-input').click());
    $('#pool-open-theater-btn').addEventListener('click', () => toggleReelsTheater(true));

    // To-Do Pad
    $('#todo-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/todos', {
          method: 'POST',
          body: JSON.stringify({
            projectId: activeProjectId,
            title: $('#todo-title').value.trim(),
            priority: $('#todo-priority').value,
            assigneeId: $('#todo-assignee').value,
          }),
        });
        $('#todo-title').value = '';
      } catch (err) {
        showToast(err.message);
      }
    });
    $$('#todo-filter-pills .pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        todoFilter = pill.dataset.filter;
        $$('#todo-filter-pills .pill').forEach((p) => p.classList.toggle('active', p === pill));
        renderTodos();
      });
    });

    // Interactive Whiteboard Canvas & Shapes
    $$('.wb-tool').forEach((btn) => {
      btn.addEventListener('click', () => {
        wbTool = btn.dataset.tool;
        $$('.wb-tool').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    const wbCanvas = $('#wb-canvas');
    wbCanvas.addEventListener('pointerdown', async (e) => {
      const pt = getCanvasCoords(wbCanvas, e);
      const color = $('#wb-color').value;
      const width = Number($('#wb-width').value) || 3;

      if (wbTool === 'text') {
        const label = await CGUI.prompt({ title: 'Add text', placeholder: 'What should it say?', confirmLabel: 'Add', maxLength: 200 });
        if (!label || !label.trim()) return;
        try {
          await api('/api/whiteboard', {
            method: 'POST',
            body: JSON.stringify({
              projectId: activeProjectId,
              type: 'text',
              color,
              width,
              x1: pt.x,
              y1: pt.y,
              text: label.trim(),
            }),
          });
        } catch (err) {
          showToast(err.message);
        }
        return;
      }

      wbDrawing = true;
      wbStart = pt;
      wbCurrent = pt;
      wbPenPoints = [pt];
      wbCanvas.setPointerCapture(e.pointerId);
    });

    wbCanvas.addEventListener('pointermove', (e) => {
      if (!wbDrawing) return;
      wbCurrent = getCanvasCoords(wbCanvas, e);
      const color = $('#wb-color').value;
      const width = Number($('#wb-width').value) || 3;
      if (wbTool === 'pen' || wbTool === 'eraser') {
        wbPenPoints.push(wbCurrent);
        renderWhiteboard({ type: wbTool, color, width, points: wbPenPoints });
      } else {
        renderWhiteboard({
          type: wbTool,
          color,
          width,
          x1: wbStart.x,
          y1: wbStart.y,
          x2: wbCurrent.x,
          y2: wbCurrent.y,
        });
      }
    });

    wbCanvas.addEventListener('pointerup', async (e) => {
      if (!wbDrawing) return;
      wbDrawing = false;
      try { wbCanvas.releasePointerCapture(e.pointerId); } catch {}
      const color = $('#wb-color').value;
      const width = Number($('#wb-width').value) || 3;
      const payload = (wbTool === 'pen' || wbTool === 'eraser')
        ? { projectId: activeProjectId, type: wbTool, color, width, points: wbPenPoints }
        : {
            projectId: activeProjectId,
            type: wbTool,
            color,
            width,
            x1: wbStart.x,
            y1: wbStart.y,
            x2: wbCurrent.x,
            y2: wbCurrent.y,
          };
      try {
        await api('/api/whiteboard', { method: 'POST', body: JSON.stringify(payload) });
      } catch (err) {
        showToast(err.message);
      }
    });

    $('#wb-undo-btn').addEventListener('click', async () => {
      try {
        await api('/api/whiteboard/undo', {
          method: 'POST',
          body: JSON.stringify({ projectId: activeProjectId }),
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    new ResizeObserver(() => renderWhiteboard()).observe(wbCanvas);

    $('#wb-clear-btn').addEventListener('click', async () => {
      const marks = (state.whiteboard?.[activeProjectId] || []).length;
      if (!marks) return;
      if (!(await CGUI.confirm({ title: 'Clear the whiteboard?', message: 'Everything drawn here is erased for everyone. This can’t be undone.', confirmLabel: 'Clear', danger: true }))) return;
      try {
        await api('/api/whiteboard/clear', {
          method: 'POST',
          body: JSON.stringify({ projectId: activeProjectId }),
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    // Discussion & Watch Reels
    $('#discussion-search').addEventListener('input', renderDiscussion);
    $('#cancel-reply-btn').addEventListener('click', () => { replyToId = ''; updateReplyAndAttachBars(); });
    $('#cancel-attach-btn').addEventListener('click', () => { attachedImageId = ''; updateReplyAndAttachBars(); });
    $('#discussion-attach-btn').addEventListener('click', () => $('#discussion-image-input').click());
    $('#discussion-image-input').addEventListener('change', () => {
      const files = $('#discussion-image-input').files;
      if (files?.length) uploadImageFiles([files[0]], { attachToDiscussion: true });
    });
    $('#discussion-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = $('#discussion-input').value.trim();
      if (!text && !attachedImageId) return;
      try {
        await api('/api/discussions', {
          method: 'POST',
          body: JSON.stringify({ projectId: activeProjectId, text, imageId: attachedImageId, replyToId }),
        });
        $('#discussion-input').value = '';
        replyToId = '';
        attachedImageId = '';
        updateReplyAndAttachBars();
      } catch (err) {
        showToast(err.message);
      }
    });

    $('#toggle-reels-btn').addEventListener('click', () => toggleReelsTheater());
    $('#close-reels-btn').addEventListener('click', () => toggleReelsTheater(false));
    $('#reel-link-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = $('#reel-url-input').value.trim();
      const title = $('#reel-title-input').value.trim();
      if (!url) return;
      try {
        await api('/api/reels', {
          method: 'POST',
          body: JSON.stringify({ projectId: activeProjectId, url, title }),
        });
        $('#reel-url-input').value = '';
        $('#reel-title-input').value = '';
        showToast('Reel added');
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#reel-upload-btn').addEventListener('click', () => $('#reel-file-input').click());
    $('#reel-file-input').addEventListener('change', () => uploadReelFile($('#reel-file-input').files?.[0]));

    const reelVideo = $('#reel-video-player');
    reelVideo.addEventListener('play', () => {
      if (!applyingRemoteReelSync) sendReelSync({ playing: true, currentTime: reelVideo.currentTime || 0 });
    });
    reelVideo.addEventListener('pause', () => {
      if (!applyingRemoteReelSync) sendReelSync({ playing: false, currentTime: reelVideo.currentTime || 0 });
    });
    reelVideo.addEventListener('seeked', () => {
      if (!applyingRemoteReelSync) sendReelSync({ playing: !reelVideo.paused, currentTime: reelVideo.currentTime || 0 });
    });
    $('#reel-play-all-btn').addEventListener('click', () => sendReelSync({ playing: true, currentTime: reelVideo.currentTime || 0 }));
    $('#reel-pause-all-btn').addEventListener('click', () => sendReelSync({ playing: false, currentTime: reelVideo.currentTime || 0 }));
    $$('.react-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api('/api/reels/react', {
            method: 'POST',
            body: JSON.stringify({ projectId: activeProjectId, emoji: btn.dataset.emoji }),
          });
        } catch {}
      });
    });

    // Calendar
    $('#cal-prev-btn').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); renderSchedule(); });
    $('#cal-next-btn').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); renderSchedule(); });
    $('#cal-today-btn').addEventListener('click', () => selectCalendarDate(isoDate(new Date())));
    $('#new-event-btn').addEventListener('click', () => CG.editEvent({ date: selectedDate }));

    // Account Book (3D cover open/close, tilt, page turn)
    const bookEl = $('#ledger-book');
    const coverEl = $('#book-front-cover');
    if (coverEl && bookEl) {
      coverEl.addEventListener('click', () => setBookCoverOpen(true));
      coverEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setBookCoverOpen(true);
        }
      });
      coverEl.addEventListener('mousemove', (e) => {
        if (bookCoverOpen) return;
        const r = coverEl.getBoundingClientRect();
        const nx = (e.clientX - r.left) / r.width - 0.5;
        const ny = (e.clientY - r.top) / r.height - 0.5;
        bookEl.style.transform = `perspective(1500px) rotateX(${(-ny * 8).toFixed(2)}deg) rotateY(${(nx * 10).toFixed(2)}deg)`;
        const light = coverEl.querySelector('.cover-dappled-light');
        if (light) {
          light.style.transform = `translate(${(-nx * 14).toFixed(1)}px, ${(-ny * 14).toFixed(1)}px)`;
        }
      });
      coverEl.addEventListener('mouseleave', () => {
        bookEl.style.transform = '';
        const light = coverEl.querySelector('.cover-dappled-light');
        if (light) light.style.transform = '';
      });
    }
    const closeCoverBtn = $('#close-book-cover-btn');
    if (closeCoverBtn) {
      closeCoverBtn.addEventListener('click', () => setBookCoverOpen(false));
    }

    function animateBookPageTurn(direction) {
      const ruled = $('.book-ruled-area');
      if (!ruled) return;
      const cls = direction === 'prev' ? 'page-turn-prev' : 'page-turn-next';
      ruled.classList.remove('page-turn-next', 'page-turn-prev');
      void ruled.offsetWidth;
      ruled.classList.add(cls);
    }

    $('#acc-date').value = isoDate(new Date());
    $('#accounts-scope-btn').addEventListener('click', () => {
      accountsProjectOnly = !accountsProjectOnly;
      bookPage = 1;
      renderAccountBook();
    });
    $('#book-prev-btn').addEventListener('click', () => {
      if (bookPage > 1) {
        bookPage -= 1;
        animateBookPageTurn('prev');
        renderAccountBook();
      }
    });
    $('#book-next-btn').addEventListener('click', () => {
      bookPage += 1;
      animateBookPageTurn('next');
      renderAccountBook();
    });
    $$('.book-tab[data-book-tab]').forEach((btn) => {
      btn.addEventListener('click', () => setBookTab(btn.dataset.bookTab));
    });
    $('#ledger-account-filter')?.addEventListener('change', (e) => {
      ledgerFilterAccount = e.target.value || 'all';
      renderAccountBook();
    });
    $$('.journal-preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('#acc-debit').value = chip.dataset.dr || '';
        $('#acc-credit').value = chip.dataset.cr || '';
        if (chip.dataset.title && !$('#acc-title').value.trim()) {
          $('#acc-title').value = chip.dataset.title;
        }
        $('#acc-amount').focus();
      });
    });
    $('#account-cancel-edit-btn').addEventListener('click', resetAccountForm);
    $('#account-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = $('#account-edit-id').value;
      const activeBook = getActiveBook();
      const debitAccount = $('#acc-debit').value.trim();
      const creditAccount = $('#acc-credit').value.trim();
      const narration = $('#acc-title').value.trim() || `${debitAccount} to ${creditAccount}`;
      const crMeta = window.CGAccounting.classifyAccount(creditAccount);
      const drMeta = window.CGAccounting.classifyAccount(debitAccount);
      const derivedType = crMeta.group.includes('income') ? 'income'
        : drMeta.group.includes('expense') ? 'expense'
          : 'journal';
      const payload = {
        projectId: activeProjectId,
        bookId: activeBook.id,
        type: derivedType,
        debitAccount,
        creditAccount,
        lf: $('#acc-lf').value.trim(),
        amount: Number($('#acc-amount').value),
        title: narration,
        category: debitAccount.replace(/\s*A\/c$/i, '').slice(0, 40) || 'General',
        date: $('#acc-date').value,
        memberId: $('#acc-member').value,
        notes: $('#acc-notes').value.trim(),
      };
      try {
        if (editId) {
          await api(`/api/accounts/${editId}`, { method: 'PATCH', body: JSON.stringify(payload) });
          showToast('Journal entry updated');
        } else {
          await api('/api/accounts', { method: 'POST', body: JSON.stringify(payload) });
          showToast(`Posted to ${activeBook.name}`);
        }
        bookPage = 1;
        resetAccountForm();
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#acc-search').addEventListener('input', () => { bookPage = 1; renderAccountBook(); });
    $('#acc-filter-type').addEventListener('change', () => { bookPage = 1; renderAccountBook(); });
    $('#acc-filter-member').addEventListener('change', () => { bookPage = 1; renderAccountBook(); });
  }

  setActivePool(activePool);
  setupWidgetCovers();
  setupWorkspaceRearrange();
  applyLayout();
  bindEvents();
  bindAuthEvents();
  bindSubmissionEvents();
  // Feature modules (office.js, meeting.js, team.js) load after this file
  document.addEventListener('DOMContentLoaded', () => CG.emit('ready'));
  boot()
    .catch((err) => showToast(err.message))
    .finally(() => document.body.classList.remove('booting'));
  setInterval(sendPresenceHeartbeat, 20000);
  // Relative times ("5m ago") would otherwise go stale on a quiet board
  setInterval(() => {
    if (!document.hidden && state.projects.length && !document.activeElement?.closest('.board-widget')) renderAll();
  }, 60000);
})();
