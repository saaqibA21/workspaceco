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

  let activeUserId = localStorage.getItem('cg_user_id') || '';
  let activeProjectId = localStorage.getItem('cg_project_id') || '';
  let activeBookId = localStorage.getItem('cg_book_id') || '';
  let activePool = localStorage.getItem('cg_pool') || 'images';
  let selectedDate = new Date().toISOString().slice(0, 10);
  let todoFilter = 'all';
  let notesProjectOnly = true;
  let accountsProjectOnly = false;
  let reelsOpen = false;
  let applyingRemoteReelSync = false;
  let loadedReelKey = '';
  let bookPage = 1;
  const BOOK_PAGE_SIZE = 6;

  let replyToId = '';
  let attachedImageId = '';
  let eventSource = null;

  // Whiteboard drawing state
  let wbTool = 'pen';
  let wbDrawing = false;
  let wbStart = { x: 0, y: 0 };
  let wbCurrent = { x: 0, y: 0 };
  let wbPenPoints = [];

  // Layout rearrange state
  const DEFAULT_LAYOUT = {
    freeMode: false,
    columns: {
      left: ['stickies', 'pool', 'todos'],
      center: ['whiteboard', 'discussion', 'kpis'],
      right: ['book', 'schedule'],
    },
    sizes: {},
    freeRects: {},
  };

  let layoutState = (() => {
    try {
      const raw = localStorage.getItem('cg_layout_v3');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.columns) return parsed;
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
    return node;
  }

  function showToast(message) {
    const box = $('#toast-container');
    const toast = el('div', { class: 'toast', text: message });
    box.appendChild(toast);
    setTimeout(() => toast.remove(), 3200);
  }

  function getUser(id) {
    return state.users.find((u) => u.id === id) || { id: id || 'system', name: 'System', color: '#6b7280', role: '' };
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
    return new Date(iso).toLocaleDateString();
  }

  function authorBadge(userId) {
    const u = getUser(userId);
    return el('span', { class: 'author-badge' }, [
      el('span', { class: 'author-dot', style: `background:${u.color}` }),
      el('span', { text: u.name }),
    ]);
  }

  async function api(url, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(activeUserId ? { 'X-User-Id': activeUserId } : {}),
      ...(options.headers || {}),
    };
    const res = await fetch(url, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function loadInitialState() {
    const data = await api('/api/state', { method: 'GET' });
    applyState(data);
    connectEvents();
  }

  function applyState(nextState) {
    state = nextState;
    if (!state.users.some((u) => u.id === activeUserId)) {
      activeUserId = state.users[0]?.id || '';
      if (activeUserId) localStorage.setItem('cg_user_id', activeUserId);
    }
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

  function connectEvents() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    const qs = new URLSearchParams({ clientId, userId: activeUserId });
    eventSource = new EventSource(`/api/events?${qs.toString()}`);

    const dot = $('#live-status-dot');
    const txt = $('#live-status-text');

    eventSource.onopen = () => {
      dot.classList.add('connected');
      txt.textContent = 'Live Sync';
    };

    eventSource.onerror = () => {
      dot.classList.remove('connected');
      txt.textContent = 'Reconnecting';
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
        renderPresence();
      } catch {}
    });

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
          spawnFloatingEmoji(data.emoji || '❤️');
        }
      } catch {}
    });
  }

  async function sendPresenceHeartbeat() {
    if (!activeUserId) return;
    try {
      await api('/api/presence', {
        method: 'POST',
        body: JSON.stringify({ clientId, userId: activeUserId }),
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

  function switchBook(bookId) {
    activeBookId = bookId;
    localStorage.setItem('cg_book_id', bookId);
    bookPage = 1;
    resetAccountForm();
    renderAccountBook();
  }

  function switchActiveUser(userId) {
    activeUserId = userId;
    localStorage.setItem('cg_user_id', activeUserId);
    renderProfileAndProjects();
    renderCenterHero();
    renderTodos();
    connectEvents();
    sendPresenceHeartbeat();
  }

  // PROFILE FAB & PROJECT PILLS
  function renderProfileAndProjects() {
    $('#workspace-title').textContent = state.workspace?.name || 'Common Ground';
    const current = getUser(activeUserId);
    $('#profile-fab-initials').textContent = current.name.slice(0, 2).toUpperCase();
    $('#profile-fab-btn').style.background = current.color || '#242b2e';
    $('#profile-fab-btn').title = `${current.name} — Workspace Menu`;
    $('#quick-actor-label').textContent = `Posting as ${current.name}`;

    const userSelect = $('#active-user-select');
    userSelect.innerHTML = '';
    for (const u of state.users) {
      const opt = el('option', { value: u.id, text: u.role ? `${u.name} (${u.role})` : u.name });
      if (u.id === activeUserId) opt.selected = true;
      userSelect.appendChild(opt);
    }

    const pillsWrap = $('#project-pills');
    pillsWrap.innerHTML = '';
    for (const p of state.projects) {
      pillsWrap.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: `project-pill ${p.id === activeProjectId ? 'active' : ''}`,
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
    syncSelect($('#acc-filter-member'), { value: 'all', text: 'All' });
    syncSelect($('#acc-member'), null, $('#acc-member')?.value || activeUserId);
  }

  // CENTER HERO: KPIs + WEEK STRIP + COLLABORATORS
  function renderCenterHero() {
    const current = getUser(activeUserId);
    const proj = getActiveProject();
    $('#hero-greeting').textContent = `Welcome back, ${current.name}!`;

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
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const iso = d.toISOString().slice(0, 10);
      strip.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: `day-pill ${iso === selectedDate ? 'active' : ''}`,
            onclick: () => {
              selectedDate = iso;
              $('#sch-date').value = iso;
              renderCenterHero();
            },
          },
          [
            el('strong', { text: String(d.getDate()) }),
            el('span', { text: dayNames[i] }),
            el('span', { text: monthNames[d.getMonth()] }),
          ]
        )
      );
    }

    const teamGrid = $('#team-cards-grid');
    teamGrid.innerHTML = '';
    for (const u of state.users) {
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
            onclick: () => switchActiveUser(u.id),
          },
          [
            el('div', { class: 'team-member-left' }, [
              el('div', { class: 'team-avatar', style: `background:${u.color}`, text: u.name.slice(0, 2).toUpperCase() }),
              el('div', { class: 'team-member-info' }, [
                el('strong', { text: u.name }),
                el('span', { text: `${u.role || 'Member'} · ${count} items` }),
              ]),
            ]),
            el('button', {
              type: 'button',
              class: 'orange-circle-btn',
              text: u.id === activeUserId ? '✓' : '⋮',
            }),
          ]
        )
      );
    }
  }

  // LEFT: TWO-COLUMN STICKY NOTES
  function renderStickyNotes() {
    const scopeBtn = $('#notes-scope-btn');
    scopeBtn.textContent = notesProjectOnly ? 'This Project' : 'All Projects';
    scopeBtn.classList.toggle('active', notesProjectOnly);

    const visibleNotes = state.notes
      .filter((n) => !notesProjectOnly || n.projectId === activeProjectId)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));

    $('#badge-notes').textContent = String(visibleNotes.length);

    const wall = $('#notes-grid');
    wall.innerHTML = '';
    if (visibleNotes.length === 0) {
      wall.appendChild(el('div', { class: 'empty-state', style: 'grid-column:1/-1;', text: 'No sticky notes yet. Click "+ Sticky"!' }));
      return;
    }

    for (const note of visibleNotes) {
      const tintClass = `tint-${note.color || 'amber'}`;
      const pointsList = el('ul', { class: 'sticky-points-list' });

      for (const pt of note.points || []) {
        const starBtn = el('button', {
          type: 'button',
          class: `point-star ${pt.highlighted ? 'highlighted' : ''}`,
          text: pt.highlighted ? '★' : '☆',
          onclick: async () => {
            const nextPoints = note.points.map((p) => (p.id === pt.id ? { ...p, highlighted: !p.highlighted } : p));
            await updateNotePoints(note.id, nextPoints);
          },
        });
        const removePtBtn = el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          style: 'margin-left:auto;padding:0 3px;',
          text: '×',
          onclick: async () => {
            const nextPoints = note.points.filter((p) => p.id !== pt.id);
            await updateNotePoints(note.id, nextPoints);
          },
        });
        pointsList.appendChild(
          el('li', { class: 'sticky-point-row' }, [
            starBtn,
            el('span', { class: `point-text ${pt.highlighted ? 'highlighted' : ''}`, text: pt.text }),
            removePtBtn,
          ])
        );
      }

      const addPtInput = el('input', { type: 'text', placeholder: '+ point', maxlength: 1000 });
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
        [addPtInput, el('button', { type: 'submit', class: 'btn btn-secondary btn-sm', text: '+' })]
      );

      wall.appendChild(
        el('article', { class: `sticky-note ${tintClass}` }, [
          el('div', { class: 'sticky-top' }, [
            el('div', { class: 'sticky-title-row' }, [
              note.pinned ? el('span', { class: 'sticky-pin' }) : null,
              el('h3', { text: note.title, title: note.title }),
            ]),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              style: 'padding:0 4px;font-size:0.7rem;',
              text: '×',
              onclick: async () => {
                try {
                  await api(`/api/notes/${note.id}`, { method: 'DELETE' });
                } catch (err) {
                  showToast(err.message);
                }
              },
            }),
          ]),
          pointsList,
          addPtForm,
          el('div', { class: 'sticky-footer' }, [
            authorBadge(note.updatedBy || note.createdBy),
            el('span', { text: formatRelativeTime(note.updatedAt) }),
          ]),
        ])
      );
    }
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
      imgGrid.appendChild(el('div', { class: 'empty-state', style: 'grid-column:1/-1;', text: 'No images yet.' }));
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
                text: '→ Discuss',
                onclick: () => {
                  attachedImageId = img.id;
                  updateReplyAndAttachBars();
                  $('#discussion-input').focus();
                },
              }),
              el('button', {
                type: 'button',
                class: 'btn btn-danger btn-sm',
                style: 'padding:0 4px;',
                text: '×',
                onclick: async () => {
                  try {
                    await api(`/api/images/${img.id}`, { method: 'DELETE' });
                  } catch (err) {
                    showToast(err.message);
                  }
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
      docsList.appendChild(el('li', { class: 'empty-state', text: 'No documents uploaded yet.' }));
    } else {
      for (const doc of projDocs) {
        docsList.appendChild(
          el('li', { class: 'doc-row' }, [
            el('span', { class: 'doc-badge', text: doc.ext || 'DOC' }),
            el('div', { class: 'doc-meta' }, [
              el('strong', { text: doc.title }),
              el('span', { class: 'muted-text', text: `${formatBytes(doc.size)} · ${getUser(doc.createdBy).name}` }),
            ]),
            el('a', { href: doc.url, target: '_blank', rel: 'noopener', class: 'btn btn-ghost btn-sm', text: 'Open' }),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              style: 'padding:0 5px;',
              text: '×',
              onclick: async () => {
                try {
                  await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
                } catch (err) {
                  showToast(err.message);
                }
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
      poolReelsList.appendChild(el('li', { class: 'empty-state', text: 'No reels yet. Add a link or upload video!' }));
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
              style: 'padding:0 5px;',
              text: '×',
              onclick: async () => {
                try {
                  await api(`/api/reels/${reel.id}`, { method: 'DELETE' });
                } catch (err) {
                  showToast(err.message);
                }
              },
            }),
          ])
        );
      }
    }
  }

  // TO-DO LIST PAD
  function renderTodos() {
    const projectTodos = state.todos.filter((t) => t.projectId === activeProjectId);
    const doneCount = projectTodos.filter((t) => t.done).length;
    $('#badge-todos').textContent = String(projectTodos.filter((t) => !t.done).length);
    $('#todo-progress-label').textContent = `${doneCount}/${projectTodos.length}`;

    const filtered = projectTodos.filter((t) => {
      if (todoFilter === 'open') return !t.done;
      if (todoFilter === 'done') return t.done;
      if (todoFilter === 'mine') return t.assigneeId === activeUserId;
      return true;
    });

    const list = $('#todo-list');
    list.innerHTML = '';
    if (filtered.length === 0) {
      list.appendChild(el('li', { class: 'empty-state', text: 'No tasks for this project.' }));
      return;
    }

    for (const todo of filtered) {
      const cb = el('input', {
        type: 'checkbox',
        onchange: async () => {
          try {
            await api(`/api/todos/${todo.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ done: cb.checked }),
            });
          } catch (err) {
            showToast(err.message);
          }
        },
      });
      cb.checked = Boolean(todo.done);

      const assigneeName = todo.assigneeId ? getUser(todo.assigneeId).name : '';
      list.appendChild(
        el('li', { class: `todo-row ${todo.done ? 'done' : ''}` }, [
          el('div', { class: 'todo-left' }, [cb, el('span', { class: 'todo-title', text: todo.title })]),
          el('div', { class: 'btn-row' }, [
            el('span', { class: `priority-badge priority-${todo.priority}`, text: todo.priority }),
            assigneeName ? el('span', { class: 'muted-text', text: assigneeName }) : null,
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              style: 'padding:0 4px;',
              text: '×',
              onclick: async () => {
                try {
                  await api(`/api/todos/${todo.id}`, { method: 'DELETE' });
                } catch (err) {
                  showToast(err.message);
                }
              },
            }),
          ]),
        ])
      );
    }
  }

  // CENTER: INTERACTIVE WHITEBOARD WITH SHAPES & DRAWING
  function drawShapeItem(ctx, item) {
    ctx.save();
    ctx.strokeStyle = item.color || '#22272a';
    ctx.fillStyle = item.color || '#22272a';
    ctx.lineWidth = item.width || 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { type, x1, y1, x2, y2, points, text } = item;

    if (type === 'pen' && Array.isArray(points) && points.length > 0) {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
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
      ctx.font = `700 ${14 + (item.width || 3)}px Inter, sans-serif`;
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
    ctx.clearRect(0, 0, canvas.width, canvas.height);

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
      x: Math.round(((evt.clientX - rect.left) / rect.width) * canvas.width),
      y: Math.round(((evt.clientY - rect.top) / rect.height) * canvas.height),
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
      pinnedBar.appendChild(el('strong', { text: '📌 Pinned:' }));
      pinnedBar.appendChild(el('span', { text: pinnedMsgs[pinnedMsgs.length - 1].text || '[Image]' }));
    } else {
      pinnedBar.classList.add('hidden');
    }

    const feed = $('#discussion-feed');
    const wasNearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
    feed.innerHTML = '';

    if (messages.length === 0) {
      feed.appendChild(
        el('div', {
          class: 'empty-state',
          text: `No discussion messages in "${proj.name}" yet.`,
        })
      );
      return;
    }

    for (const msg of messages) {
      const replyTarget = msg.replyToId ? state.discussions.find((d) => d.id === msg.replyToId) : null;
      const attachedImg = msg.imageId ? state.images.find((i) => i.id === msg.imageId) : null;

      feed.appendChild(
        el(
          'article',
          { class: `disc-message ${msg.userId === activeUserId ? 'self' : ''} ${msg.pinned ? 'pinned' : ''}` },
          [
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
            msg.text ? el('div', { class: 'disc-msg-text', text: msg.text }) : null,
            attachedImg
              ? el('img', {
                  src: attachedImg.url,
                  alt: attachedImg.caption || attachedImg.originalName,
                  class: 'disc-msg-img',
                  onclick: () => openLightbox(attachedImg),
                })
              : null,
            el('div', { class: 'disc-msg-actions' }, [
              el('button', {
                type: 'button',
                class: 'disc-action-btn',
                text: 'Reply',
                onclick: () => {
                  replyToId = msg.id;
                  updateReplyAndAttachBars();
                  $('#discussion-input').focus();
                },
              }),
              el('button', {
                type: 'button',
                class: 'disc-action-btn',
                text: msg.pinned ? 'Unpin' : 'Pin',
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
                    text: '→ Sticky',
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
                        showToast('Added to Sticky Notes');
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
                    text: '→ To-Do',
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
                        showToast('Added to To-Do List');
                      } catch (err) {
                        showToast(err.message);
                      }
                    },
                  })
                : null,
              el('button', {
                type: 'button',
                class: 'disc-action-btn',
                text: 'Delete',
                onclick: async () => {
                  try {
                    await api(`/api/discussions/${msg.id}`, { method: 'DELETE' });
                  } catch (err) {
                    showToast(err.message);
                  }
                },
              }),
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
    $('#toggle-reels-btn').textContent = reelsOpen ? '🎬 Hide Reels' : '🎬 Watch Together';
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
                el('strong', { text: `${isActive ? '▶ ' : ''}${reel.title}` }),
                el('span', { text: `${reel.sourceType === 'upload' ? 'Uploaded Video' : reel.sourceType} · ${getUser(reel.createdBy).name}` }),
              ]),
              el('button', {
                type: 'button',
                class: 'btn btn-danger btn-sm',
                style: 'padding:1px 5px;',
                text: '×',
                onclick: async (e) => {
                  e.stopPropagation();
                  try {
                    await api(`/api/reels/${reel.id}`, { method: 'DELETE' });
                  } catch (err) {
                    showToast(err.message);
                  }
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
  function renderSchedule() {
    const items = (state.schedule || [])
      .filter((s) => s.projectId === activeProjectId)
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || ''));

    $('#schedule-subtitle').textContent = `${items.length} Session${items.length === 1 ? '' : 's'}`;
    const list = $('#schedule-list');
    list.innerHTML = '';
    if (items.length === 0) {
      list.appendChild(el('div', { class: 'empty-state', text: 'No sessions scheduled.' }));
      return;
    }

    for (const item of items) {
      const [hhRaw, mm] = String(item.time || '10:00').split(':');
      const hh = Number(hhRaw);
      const ampm = hh >= 12 ? 'PM' : 'AM';
      list.appendChild(
        el('div', { class: 'schedule-item' }, [
          el('div', { class: 'schedule-time-badge' }, [
            el('small', { text: ampm }),
            el('strong', { text: `${String(hh).padStart(2, '0')}:${mm || '00'}` }),
          ]),
          el('div', { class: 'schedule-body' }, [
            el('strong', { text: item.title }),
            el('span', { text: `${item.date}${item.subtitle ? ' · ' + item.subtitle : ''}` }),
          ]),
          el('button', {
            type: 'button',
            class: 'orange-circle-btn',
            text: '×',
            onclick: async () => {
              try {
                await api(`/api/schedule/${item.id}`, { method: 'DELETE' });
              } catch (err) {
                showToast(err.message);
              }
            },
          }),
        ])
      );
    }
  }

  // RIGHT: MULTI-BOOK ACCOUNT LEDGER WITH CIRCULAR BOOK ICONS
  function renderAccountBook() {
    const activeBook = getActiveBook();
    $('#active-book-name').textContent = activeBook.name;
    $('#active-book-stamp').textContent = 'ACCOUNT BOOK';
    $('.ledger-book').style.background = activeBook.color || '#3e2e24';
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
    scopeBtn.textContent = accountsProjectOnly ? 'This Project' : 'All Projects';
    scopeBtn.classList.toggle('active', accountsProjectOnly);

    const csvParams = new URLSearchParams({ bookId: activeBook.id });
    if (accountsProjectOnly) csvParams.set('projectId', activeProjectId);
    $('#accounts-export-link').href = `/api/accounts/export.csv?${csvParams.toString()}`;

    const scopedEntries = state.accounts.filter(
      (a) => a.bookId === activeBook.id && (!accountsProjectOnly || a.projectId === activeProjectId)
    );

    let income = 0;
    let expense = 0;
    const perUser = new Map(state.users.map((u) => [u.id, { user: u, income: 0, expense: 0 }]));
    for (const entry of scopedEntries) {
      if (!perUser.has(entry.memberId)) {
        perUser.set(entry.memberId, { user: getUser(entry.memberId), income: 0, expense: 0 });
      }
      const bucket = perUser.get(entry.memberId);
      if (entry.type === 'income') {
        income += entry.amount;
        bucket.income += entry.amount;
      } else {
        expense += entry.amount;
        bucket.expense += entry.amount;
      }
    }

    $('#acc-total-income').textContent = formatMoney(income);
    $('#acc-total-expense').textContent = formatMoney(expense);
    $('#acc-net-balance').textContent = formatMoney(income - expense);

    const memberStrip = $('#member-ledger-list');
    memberStrip.innerHTML = '';
    for (const item of perUser.values()) {
      const net = item.income - item.expense;
      memberStrip.appendChild(
        el('span', { class: 'member-ledger-pill' }, [
          authorBadge(item.user.id),
          el('strong', {
            class: net >= 0 ? 'ink-income' : 'ink-expense',
            text: `${net >= 0 ? '+' : ''}${formatMoney(net)}`,
          }),
        ])
      );
    }

    const q = ($('#acc-search').value || '').trim().toLowerCase();
    const typeFilter = $('#acc-filter-type').value || 'all';
    const memberFilter = $('#acc-filter-member').value || 'all';

    const filtered = scopedEntries
      .filter((a) => {
        if (typeFilter !== 'all' && a.type !== typeFilter) return false;
        if (memberFilter !== 'all' && a.memberId !== memberFilter) return false;
        if (!q) return true;
        return [a.title, a.category, a.notes].join(' ').toLowerCase().includes(q);
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));

    const totalPages = Math.max(1, Math.ceil(filtered.length / BOOK_PAGE_SIZE));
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
          el('td', { colspan: '5', class: 'empty-state', text: `"${activeBook.name}" is blank. Write an entry below!` }),
        ])
      );
      return;
    }

    for (const entry of pageEntries) {
      const isIncome = entry.type === 'income';
      const member = getUser(entry.memberId);
      tbody.appendChild(
        el('tr', {}, [
          el('td', { style: 'width:52px;font-size:0.69rem;', text: entry.date.slice(5) }),
          el('td', {}, [
            el('div', { style: 'font-weight:600;', text: entry.title }),
            el('div', {
              class: 'muted-text',
              style: 'font-size:0.67rem;',
              text: `${entry.category} · ${member.name}${entry.notes ? ' · ' + entry.notes : ''}`,
            }),
          ]),
          el('td', {
            class: `num-col ${isIncome ? 'ink-income' : ''}`,
            text: isIncome ? formatMoney(entry.amount) : '—',
          }),
          el('td', {
            class: `num-col ${!isIncome ? 'ink-expense' : ''}`,
            text: !isIncome ? formatMoney(entry.amount) : '—',
          }),
          el('td', { class: 'actions-col' }, [
            el('button', {
              type: 'button',
              class: 'book-link-btn',
              style: 'padding:1px 4px;font-size:0.65rem;',
              text: 'Edit',
              onclick: () => startEditAccount(entry),
            }),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              style: 'padding:1px 4px;font-size:0.68rem;',
              text: '×',
              onclick: async () => {
                try {
                  await api(`/api/accounts/${entry.id}`, { method: 'DELETE' });
                } catch (err) {
                  showToast(err.message);
                }
              },
            }),
          ]),
        ])
      );
    }
  }

  function startEditAccount(entry) {
    $('#account-edit-id').value = entry.id;
    $('#account-form-heading').textContent = 'Edit Entry';
    $('#account-submit-btn').textContent = 'Update';
    $('#account-cancel-edit-btn').classList.remove('hidden');
    $('#acc-type').value = entry.type;
    $('#acc-amount').value = entry.amount;
    $('#acc-title').value = entry.title;
    $('#acc-category').value = entry.category;
    $('#acc-date').value = entry.date;
    $('#acc-member').value = entry.memberId;
    $('#acc-notes').value = entry.notes || '';
    $('#acc-title').focus();
  }

  function resetAccountForm() {
    $('#account-edit-id').value = '';
    $('#account-form-heading').textContent = 'Write Entry in Book';
    $('#account-submit-btn').textContent = 'Write Entry';
    $('#account-cancel-edit-btn').classList.add('hidden');
    $('#account-form').reset();
    $('#acc-date').value = new Date().toISOString().slice(0, 10);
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
  }

  // =====================================================
  // USER-REARRANGEABLE WORKSPACE (GRID DRAG + FREE DRAG/RESIZE)
  // =====================================================
  function saveLayout() {
    localStorage.setItem('cg_layout_v3', JSON.stringify(layoutState));
  }

  function applyLayout() {
    const grid = $('#workspace-grid');
    grid.classList.toggle('free-mode', Boolean(layoutState.freeMode));
    $('#toggle-free-layout-btn').textContent = layoutState.freeMode ? 'Snap Grid Mode' : 'Free Drag Mode';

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

    // Apply size presets or free-mode coords
    for (const [id, w] of widgetsById.entries()) {
      w.classList.remove('widget-compact', 'widget-expanded', 'free-item');
      w.style.left = '';
      w.style.top = '';
      w.style.width = '';
      w.style.height = '';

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

  function setupWorkspaceRearrange() {
    let draggedWidgetId = null;

    $$('.board-widget').forEach((widget) => {
      const grip = widget.querySelector('.drag-grip');
      const resizeBtn = widget.querySelector('.resize-step-btn');

      if (resizeBtn) {
        resizeBtn.addEventListener('click', () => {
          const id = widget.dataset.widgetId;
          const order = ['normal', 'expanded', 'compact'];
          const cur = layoutState.sizes?.[id] || 'normal';
          const next = order[(order.indexOf(cur) + 1) % order.length];
          layoutState.sizes = layoutState.sizes || {};
          layoutState.sizes[id] = next;
          saveLayout();
          applyLayout();
        });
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
        const res = await fetch('/api/documents/upload', {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name),
            'X-Title': encodeURIComponent(titleInput || file.name),
            'X-Project-Id': activeProjectId,
            ...(activeUserId ? { 'X-User-Id': activeUserId } : {}),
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
      const res = await fetch('/api/reels/upload', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'video/mp4',
          'X-File-Name': encodeURIComponent(file.name),
          'X-Title': encodeURIComponent(title),
          'X-Project-Id': activeProjectId,
          ...(activeUserId ? { 'X-User-Id': activeUserId } : {}),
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

  function bindEvents() {
    // Floating Profile FAB & Popover
    const fab = $('#profile-fab-btn');
    const popover = $('#profile-popover');
    fab.addEventListener('click', (e) => {
      e.stopPropagation();
      popover.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!popover.contains(e.target) && e.target !== fab) {
        popover.classList.add('hidden');
      }
    });

    $('#active-user-select').addEventListener('change', (e) => switchActiveUser(e.target.value));

    // Layout Controls
    $('#toggle-free-layout-btn').addEventListener('click', () => {
      if (!layoutState.freeMode) captureCurrentRectsBeforeFreeMode();
      layoutState.freeMode = !layoutState.freeMode;
      saveLayout();
      applyLayout();
      showToast(layoutState.freeMode ? 'Free Drag & Resize enabled!' : 'Snap Grid Mode enabled');
    });

    $('#reset-layout-btn').addEventListener('click', () => {
      layoutState = structuredClone(DEFAULT_LAYOUT);
      saveLayout();
      applyLayout();
      showToast('Workspace layout reset');
    });

    // Theme
    const savedTheme = localStorage.getItem('cg_theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    $('#theme-toggle-btn').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('cg_theme', next);
    });

    // Pool Icon Tabs
    $$('.pool-icon-btn').forEach((btn) => {
      btn.addEventListener('click', () => setActivePool(btn.dataset.pool));
    });

    // Add Member modal
    $('#add-user-btn').addEventListener('click', () => {
      popover.classList.add('hidden');
      $('#member-modal').showModal();
    });
    $('#close-member-modal').addEventListener('click', () => $('#member-modal').close());
    $('#member-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const { user } = await api('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            name: $('#member-name').value.trim(),
            role: $('#member-role').value.trim(),
            color: $('#member-color').value,
          }),
        });
        activeUserId = user.id;
        localStorage.setItem('cg_user_id', activeUserId);
        $('#member-form').reset();
        $('#member-modal').close();
        connectEvents();
        showToast(`Welcome, ${user.name}!`);
      } catch (err) {
        showToast(err.message);
      }
    });

    // Add / Delete Book modal
    $('#add-project-btn').addEventListener('click', () => {
      $('#project-edit-id').value = '';
      $('#project-modal-title').textContent = 'New Project Discussion';
      $('#project-save-btn').textContent = 'Create Project';
      $('#project-delete-btn').classList.add('hidden');
      $('#project-form').reset();
      $('#project-color-input').value = '#f39c12';
      $('#project-modal').showModal();
    });

    $('#edit-project-btn').addEventListener('click', () => {
      const proj = getActiveProject();
      $('#project-edit-id').value = proj.id;
      $('#project-modal-title').textContent = 'Edit Project';
      $('#project-save-btn').textContent = 'Save Changes';
      $('#project-name-input').value = proj.name;
      $('#project-desc-input').value = proj.description || '';
      $('#project-color-input').value = proj.color || '#f39c12';
      $('#project-delete-btn').classList.toggle('hidden', state.projects.length <= 1);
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
      try {
        await api(`/api/projects/${editId}`, { method: 'DELETE' });
        $('#project-modal').close();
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
        const label = prompt('Enter text for whiteboard:');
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
      if (wbTool === 'pen') {
        wbPenPoints.push(wbCurrent);
        renderWhiteboard({ type: 'pen', color, width, points: wbPenPoints });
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
      const payload = wbTool === 'pen'
        ? { projectId: activeProjectId, type: 'pen', color, width, points: wbPenPoints }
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

    $('#wb-clear-btn').addEventListener('click', async () => {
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

    // Schedule
    $('#sch-date').value = selectedDate;
    $('#toggle-schedule-form-btn').addEventListener('click', () => {
      $('#schedule-form').classList.toggle('hidden');
      if (!$('#schedule-form').classList.contains('hidden')) $('#sch-title').focus();
    });
    $('#cancel-schedule-form-btn').addEventListener('click', () => $('#schedule-form').classList.add('hidden'));
    $('#schedule-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/schedule', {
          method: 'POST',
          body: JSON.stringify({
            projectId: activeProjectId,
            date: $('#sch-date').value,
            time: $('#sch-time').value,
            title: $('#sch-title').value.trim(),
            subtitle: $('#sch-subtitle').value.trim(),
          }),
        });
        $('#sch-title').value = '';
        $('#sch-subtitle').value = '';
        $('#schedule-form').classList.add('hidden');
      } catch (err) {
        showToast(err.message);
      }
    });

    // Account Book
    $('#acc-date').value = new Date().toISOString().slice(0, 10);
    $('#accounts-scope-btn').addEventListener('click', () => {
      accountsProjectOnly = !accountsProjectOnly;
      bookPage = 1;
      renderAccountBook();
    });
    $('#book-prev-btn').addEventListener('click', () => {
      if (bookPage > 1) { bookPage -= 1; renderAccountBook(); }
    });
    $('#book-next-btn').addEventListener('click', () => {
      bookPage += 1;
      renderAccountBook();
    });
    $('#account-cancel-edit-btn').addEventListener('click', resetAccountForm);
    $('#account-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = $('#account-edit-id').value;
      const activeBook = getActiveBook();
      const payload = {
        projectId: activeProjectId,
        bookId: activeBook.id,
        type: $('#acc-type').value,
        amount: Number($('#acc-amount').value),
        title: $('#acc-title').value.trim(),
        category: $('#acc-category').value.trim() || 'General',
        date: $('#acc-date').value,
        memberId: $('#acc-member').value,
        notes: $('#acc-notes').value.trim(),
      };
      try {
        if (editId) {
          await api(`/api/accounts/${editId}`, { method: 'PATCH', body: JSON.stringify(payload) });
          showToast('Book entry updated');
        } else {
          await api('/api/accounts', { method: 'POST', body: JSON.stringify(payload) });
          showToast(`Written to "${activeBook.name}"`);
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
  setupWorkspaceRearrange();
  applyLayout();
  bindEvents();
  loadInitialState().catch((err) => showToast(err.message));
  setInterval(sendPresenceHeartbeat, 20000);
})();
