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
    accounts: [],
    reels: [],
    reelStates: {},
    schedule: [],
    activity: [],
    onlineUserIds: [],
  };

  let activeUserId = localStorage.getItem('cg_user_id') || '';
  let activeProjectId = localStorage.getItem('cg_project_id') || '';
  let activePad = localStorage.getItem('cg_pad') || 'todos';
  let selectedDate = new Date().toISOString().slice(0, 10);
  let todoFilter = 'all';
  let notesProjectOnly = true;
  let accountsProjectOnly = true;
  let reelsOpen = false;
  let applyingRemoteReelSync = false;
  let loadedReelKey = '';
  let bookPage = 1;
  const BOOK_PAGE_SIZE = 6;

  let replyToId = '';
  let attachedImageId = '';
  let eventSource = null;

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

  function formatMoney(amount) {
    const currency = state.workspace?.currency || 'USD';
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(amount || 0));
    } catch {
      return `${currency} ${Number(amount || 0).toFixed(2)}`;
    }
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
    renderAll();
  }

  function connectEvents() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    const qs = new URLSearchParams({ clientId, userId: activeUserId });
    eventSource = new EventSource(`/api/events?${qs.toString()}`);

    const pill = $('#live-status');
    const pillText = $('#live-status-text');

    eventSource.onopen = () => {
      pill.classList.add('connected');
      pillText.textContent = 'Live Sync';
    };

    eventSource.onerror = () => {
      pill.classList.remove('connected');
      pillText.textContent = 'Reconnecting';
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

  function setActivePad(padName) {
    activePad = padName;
    localStorage.setItem('cg_pad', padName);
    $$('.pad-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.pad === padName));
    $$('.pad-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `pad-${padName}`));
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

  function switchActiveUser(userId) {
    activeUserId = userId;
    localStorage.setItem('cg_user_id', activeUserId);
    renderHeader();
    renderCenterHero();
    renderTodos();
    renderTeamCards();
    connectEvents();
    sendPresenceHeartbeat();
  }

  function renderHeader() {
    $('#workspace-title').textContent = state.workspace?.name || 'Common Ground';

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

    const userSelect = $('#active-user-select');
    userSelect.innerHTML = '';
    for (const u of state.users) {
      const opt = el('option', { value: u.id, text: u.role ? `${u.name} (${u.role})` : u.name });
      if (u.id === activeUserId) opt.selected = true;
      userSelect.appendChild(opt);
    }
    const current = getUser(activeUserId);
    $('#active-user-dot').style.background = current.color;
    $('#quick-actor-label').textContent = `Posting as ${current.name}`;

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
            title: `${u.name}${u.role ? ' · ' + u.role : ''} (${isOnline ? 'Online' : 'Offline'})`,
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

  // CENTER HERO: WELCOME + 3 BENTO KPIs + 7-DAY WEEK STRIP
  function renderCenterHero() {
    const current = getUser(activeUserId);
    const proj = getActiveProject();
    $('#hero-greeting').textContent = `Welcome back, ${current.name}!`;
    $('#hero-sub').textContent = `Make sure you're ready · Active Project: ${proj.name}`;

    const projNotes = state.notes.filter((n) => n.projectId === proj.id);
    const projPoints = projNotes.reduce((sum, n) => sum + (n.points?.length || 0), 0);
    const projTodos = state.todos.filter((t) => t.projectId === proj.id);
    const openCount = projTodos.filter((t) => !t.done).length;
    const doneCount = projTodos.filter((t) => t.done).length;
    const projImages = state.images.filter((i) => i.projectId === proj.id);
    const projAccounts = state.accounts.filter((a) => a.projectId === proj.id);

    $('#kpi-sticky-points').textContent = String(projPoints);
    $('#kpi-todos-open').textContent = String(openCount);
    $('#kpi-todos-done').textContent = String(doneCount);

    // Dark Bento Snapshot tiles
    $('#tile-notes-count').textContent = String(projNotes.length);
    $('#tile-images-count').textContent = String(projImages.length);
    $('#tile-accounts-count').textContent = String(projAccounts.length);

    // 7-day calendar strip centered around selected/today week (Mon..Sun)
    const strip = $('#week-strip');
    strip.innerHTML = '';
    const anchor = new Date();
    const dayIdx = (anchor.getDay() + 6) % 7; // Monday = 0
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
              renderSchedule();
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
  }

  // LEFT CORNER: STICKY NOTES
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
      wall.appendChild(el('div', { class: 'empty-state', text: 'No sticky notes here yet. Click "+ Sticky" to jot points.' }));
      return;
    }

    for (const note of visibleNotes) {
      const tintClass = `tint-${note.color || 'amber'}`;
      const pointsList = el('ul', { class: 'sticky-points-list' });

      for (const pt of note.points || []) {
        const starBtn = el('button', {
          type: 'button',
          class: `point-star ${pt.highlighted ? 'highlighted' : ''}`,
          title: 'Highlight point',
          text: pt.highlighted ? '★' : '☆',
          onclick: async () => {
            const nextPoints = note.points.map((p) => (p.id === pt.id ? { ...p, highlighted: !p.highlighted } : p));
            await updateNotePoints(note.id, nextPoints);
          },
        });
        const removePtBtn = el('button', {
          type: 'button',
          class: 'btn btn-danger btn-sm',
          style: 'margin-left:auto;padding:0 4px;',
          title: 'Remove point',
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

      const addPtInput = el('input', { type: 'text', placeholder: '+ Jot point...', maxlength: 1000 });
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
              note.pinned ? el('span', { class: 'sticky-pin', title: 'Pinned' }) : null,
              el('h3', { text: note.title }),
            ]),
            el('div', { class: 'btn-row' }, [
              el('button', {
                type: 'button',
                class: 'btn btn-ghost btn-sm',
                style: 'padding:1px 5px;font-size:0.7rem;',
                text: note.pinned ? 'Unpin' : 'Pin',
                onclick: async () => {
                  try {
                    await api(`/api/notes/${note.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ pinned: !note.pinned }),
                    });
                  } catch (err) {
                    showToast(err.message);
                  }
                },
              }),
              el('button', {
                type: 'button',
                class: 'btn btn-danger btn-sm',
                style: 'padding:1px 5px;font-size:0.7rem;',
                text: '×',
                title: 'Delete sticky note',
                onclick: async () => {
                  try {
                    await api(`/api/notes/${note.id}`, { method: 'DELETE' });
                  } catch (err) {
                    showToast(err.message);
                  }
                },
              }),
            ]),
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

  // LEFT CORNER PAD: TO-DOS & IMAGES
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
              style: 'padding:0 5px;',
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

  function openLightbox(img) {
    $('#lightbox-img').src = img.url;
    $('#lightbox-img').alt = img.caption || img.originalName;
    $('#lightbox-title').textContent = img.caption || img.originalName;
    const uploader = getUser(img.createdBy);
    $('#lightbox-meta').textContent = `Pinned by ${uploader.name} · ${formatRelativeTime(img.createdAt)}`;
    $('#lightbox-download').href = img.url;
    $('#lightbox-download').setAttribute('download', img.originalName);
    $('#lightbox-modal').showModal();
  }

  function renderImages() {
    const projImages = state.images.filter((img) => img.projectId === activeProjectId);
    $('#badge-images').textContent = String(projImages.length);

    const grid = $('#images-grid');
    grid.innerHTML = '';
    if (projImages.length === 0) {
      grid.appendChild(el('div', { class: 'empty-state', style: 'grid-column:1/-1;', text: 'No images pinned to this project yet.' }));
      return;
    }

    for (const img of projImages) {
      grid.appendChild(
        el('article', { class: 'polaroid-card' }, [
          el('div', { class: 'polaroid-thumb', onclick: () => openLightbox(img) }, [
            el('img', { src: img.url, alt: img.caption || img.originalName, loading: 'lazy' }),
          ]),
          el('div', { class: 'polaroid-caption', text: img.caption || img.originalName }),
          el('div', { class: 'polaroid-actions' }, [
            el('button', {
              type: 'button',
              class: 'disc-action-btn',
              title: 'Share in Center Discussion',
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
              style: 'padding:0 5px;',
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

  // CENTER: PER-PROJECT DISCUSSION SPACE
  function renderDiscussion() {
    const proj = getActiveProject();
    $('#active-project-color').style.background = proj.color || '#f39c12';
    $('#active-project-name').textContent = proj.name;
    $('#active-project-desc').textContent = proj.description || 'Shared discussion space for this project.';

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
          text: `No discussion messages in "${proj.name}" yet. Start the conversation below!`,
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
          {
            class: `disc-message ${msg.userId === activeUserId ? 'self' : ''} ${msg.pinned ? 'pinned' : ''}`,
          },
          [
            el('div', { class: 'disc-msg-top' }, [
              authorBadge(msg.userId),
              el('span', { class: 'muted-text', text: formatRelativeTime(msg.createdAt) }),
            ]),
            replyTarget
              ? el('div', {
                  class: 'disc-reply-quote',
                  text: `↩ ${getUser(replyTarget.userId).name}: ${(replyTarget.text || '[Image]').slice(0, 90)}`,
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
                    title: 'Send this point to Sticky Notes corner',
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
                        showToast('Pinned to Sticky Notes corner');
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
                    title: 'Turn message into a To-Do item',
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
                        showToast('Added to To-Do Pad');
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

    if (wasNearBottom) {
      feed.scrollTop = feed.scrollHeight;
    }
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

  // COLLABORATORS / RECENTLY ACTIVE CARDS
  function renderTeamCards() {
    const grid = $('#team-cards-grid');
    grid.innerHTML = '';
    for (const u of state.users) {
      const count =
        state.notes.filter((n) => n.createdBy === u.id).length +
        state.todos.filter((t) => t.createdBy === u.id || t.assigneeId === u.id).length +
        state.discussions.filter((d) => d.userId === u.id).length +
        state.accounts.filter((a) => a.memberId === u.id).length;

      grid.appendChild(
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
              title: u.id === activeUserId ? 'Active user' : `Switch to ${u.name}`,
              text: u.id === activeUserId ? '✓' : '⋮',
            }),
          ]
        )
      );
    }
  }

  // RIGHT SIDE TOP: SCHEDULE CARD
  function renderSchedule() {
    const items = (state.schedule || [])
      .filter((s) => s.projectId === activeProjectId)
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || ''));

    $('#schedule-subtitle').textContent = `${items.length} Session${items.length === 1 ? '' : 's'}`;

    const list = $('#schedule-list');
    list.innerHTML = '';
    if (items.length === 0) {
      list.appendChild(el('div', { class: 'empty-state', text: 'No sessions scheduled for this project.' }));
      return;
    }

    for (const item of items) {
      const [hhRaw, mm] = String(item.time || '10:00').split(':');
      const hh = Number(hhRaw);
      const ampm = hh >= 12 ? 'PM' : 'AM';
      const displayTime = `${String(hh).padStart(2, '0')}:${mm || '00'}`;

      list.appendChild(
        el('div', { class: 'schedule-item' }, [
          el('div', { class: 'schedule-time-badge' }, [
            el('small', { text: ampm }),
            el('strong', { text: displayTime }),
          ]),
          el('div', { class: 'schedule-body' }, [
            el('strong', { text: item.title }),
            el('span', { text: `${item.date}${item.subtitle ? ' · ' + item.subtitle : ''}` }),
          ]),
          el('button', {
            type: 'button',
            class: 'orange-circle-btn',
            title: 'Remove session',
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

  // RIGHT SIDE BOTTOM: BOUND ACCOUNT LEDGER BOOK
  function renderAccountBook() {
    const scopeBtn = $('#accounts-scope-btn');
    scopeBtn.textContent = accountsProjectOnly ? 'This Project' : 'All Books';
    scopeBtn.classList.toggle('active', accountsProjectOnly);

    $('#accounts-export-link').href = accountsProjectOnly
      ? `/api/accounts/export.csv?projectId=${encodeURIComponent(activeProjectId)}`
      : '/api/accounts/export.csv';

    const scopedEntries = state.accounts.filter((a) => !accountsProjectOnly || a.projectId === activeProjectId);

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
        el('span', { class: 'member-ledger-pill', title: `Credit: ${formatMoney(item.income)} · Debit: ${formatMoney(item.expense)}` }, [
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
          el('td', { colspan: '5', class: 'empty-state', text: 'Ledger page is blank. Write an entry below!' }),
        ])
      );
      return;
    }

    for (const entry of pageEntries) {
      const isIncome = entry.type === 'income';
      const member = getUser(entry.memberId);
      tbody.appendChild(
        el('tr', {}, [
          el('td', { style: 'width:60px;font-size:0.71rem;', text: entry.date.slice(5) }),
          el('td', {}, [
            el('div', { style: 'font-weight:600;', text: entry.title }),
            el('div', {
              class: 'muted-text',
              style: 'font-size:0.69rem;',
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
              style: 'padding:1px 5px;font-size:0.67rem;',
              text: 'Edit',
              onclick: () => startEditAccount(entry),
            }),
            el('button', {
              type: 'button',
              class: 'btn btn-danger btn-sm',
              style: 'padding:1px 5px;font-size:0.71rem;',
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
    $('#account-form-heading').textContent = 'Edit Ledger Entry';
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
    renderHeader();
    renderCenterHero();
    renderStickyNotes();
    renderTodos();
    renderImages();
    renderReelsTheater({ applyPlayback: false });
    renderDiscussion();
    renderTeamCards();
    renderSchedule();
    renderAccountBook();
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
    $('.board-center-discussion').classList.toggle('reels-open', reelsOpen);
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
        body: JSON.stringify({
          projectId: activeProjectId,
          ...patch,
        }),
      });
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderReelsTheater({ applyPlayback = false } = {}) {
    const projReels = (state.reels || []).filter((r) => r.projectId === activeProjectId);
    $('#badge-reels').textContent = String(projReels.length);

    const reelState = (state.reelStates && state.reelStates[activeProjectId]) || {
      activeReelId: projReels[0]?.id || '',
      playing: false,
      currentTime: 0,
    };
    const activeReel = projReels.find((r) => r.id === reelState.activeReelId) || projReels[0] || null;

    const queueList = $('#reel-queue-list');
    queueList.innerHTML = '';
    if (projReels.length === 0) {
      queueList.appendChild(el('div', { class: 'empty-state', text: 'Queue is empty. Add a link or upload a video!' }));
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
                style: 'padding:1px 6px;',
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
          try {
            videoEl.currentTime = targetTime;
          } catch {}
        }
        if (reelState.playing) {
          videoEl.play().catch(() => {
            statusEl.textContent = 'Click Play/Unmute on video to join playback';
          });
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
      statusEl.textContent = `Embedded ${activeReel.sourceType} · Shared by ${getUser(activeReel.createdBy).name}`;
    }
  }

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

  function bindEvents() {
    $$('.pad-tab').forEach((btn) => {
      btn.addEventListener('click', () => setActivePad(btn.dataset.pad));
    });

    // Dark Bento Asset tile shortcuts
    $('#tile-stickies-btn').addEventListener('click', () => {
      $('#note-form').classList.remove('hidden');
      $('#note-title').focus();
    });
    $('#tile-images-btn').addEventListener('click', () => setActivePad('images'));
    $('#tile-accounts-btn').addEventListener('click', () => $('#acc-title').focus());
    $('#tile-quick-upload-btn').addEventListener('click', () => {
      setActivePad('images');
      $('#image-file-input').click();
    });

    // User switch
    $('#active-user-select').addEventListener('change', (e) => switchActiveUser(e.target.value));

    // Theme toggle
    const savedTheme = localStorage.getItem('cg_theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    $('#theme-toggle-btn').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('cg_theme', next);
    });

    // Add Member modal
    $('#add-user-btn').addEventListener('click', () => $('#member-modal').showModal());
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

    // Project Create / Edit modal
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
        showToast('Project deleted');
      } catch (err) {
        showToast(err.message);
      }
    });

    // Settings modal
    $('#settings-btn').addEventListener('click', () => {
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
        showToast('Workspace settings saved');
      } catch (err) {
        showToast(err.message);
      }
    });

    // Lightbox modal
    $('#close-lightbox-modal').addEventListener('click', () => $('#lightbox-modal').close());

    // Sticky Notes composer & scope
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
      const tags = $('#note-tags')
        .value.split(',')
        .map((t) => t.trim())
        .filter(Boolean);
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
        showToast('Sticky note pinned');
      } catch (err) {
        showToast(err.message);
      }
    });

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

    // Images Pad
    const dropzone = $('#image-dropzone');
    const fileInput = $('#image-file-input');
    $('#image-pick-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      fileInput.click();
    });
    fileInput.addEventListener('change', () => {
      if (fileInput.files?.length) uploadImageFiles(Array.from(fileInput.files));
    });
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) uploadImageFiles(Array.from(e.dataTransfer.files));
    });

    // Center Project Discussion
    $('#discussion-search').addEventListener('input', renderDiscussion);
    $('#cancel-reply-btn').addEventListener('click', () => {
      replyToId = '';
      updateReplyAndAttachBars();
    });
    $('#cancel-attach-btn').addEventListener('click', () => {
      attachedImageId = '';
      updateReplyAndAttachBars();
    });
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
          body: JSON.stringify({
            projectId: activeProjectId,
            text,
            imageId: attachedImageId,
            replyToId,
          }),
        });
        $('#discussion-input').value = '';
        replyToId = '';
        attachedImageId = '';
        updateReplyAndAttachBars();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Schedule Card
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
        showToast('Session added to schedule');
      } catch (err) {
        showToast(err.message);
      }
    });

    // Watch Reels Together
    $('#hero-reels-btn').addEventListener('click', () => toggleReelsTheater(true));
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
        showToast('Reel added to queue');
      } catch (err) {
        showToast(err.message);
      }
    });

    const reelFileInput = $('#reel-file-input');
    $('#reel-upload-btn').addEventListener('click', () => reelFileInput.click());
    reelFileInput.addEventListener('change', async () => {
      const file = reelFileInput.files?.[0];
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
        reelFileInput.value = '';
        showToast('Video reel uploaded!');
      } catch (err) {
        showToast(err.message);
      }
    });

    const reelVideo = $('#reel-video-player');
    reelVideo.addEventListener('play', () => {
      if (applyingRemoteReelSync) return;
      sendReelSync({ playing: true, currentTime: reelVideo.currentTime || 0 });
    });
    reelVideo.addEventListener('pause', () => {
      if (applyingRemoteReelSync) return;
      sendReelSync({ playing: false, currentTime: reelVideo.currentTime || 0 });
    });
    reelVideo.addEventListener('seeked', () => {
      if (applyingRemoteReelSync) return;
      sendReelSync({ playing: !reelVideo.paused, currentTime: reelVideo.currentTime || 0 });
    });

    $('#reel-play-all-btn').addEventListener('click', () => {
      sendReelSync({ playing: true, currentTime: reelVideo.currentTime || 0 });
    });
    $('#reel-pause-all-btn').addEventListener('click', () => {
      sendReelSync({ playing: false, currentTime: reelVideo.currentTime || 0 });
    });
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

    // Account Ledger Book
    $('#acc-date').value = new Date().toISOString().slice(0, 10);
    $('#accounts-scope-btn').addEventListener('click', () => {
      accountsProjectOnly = !accountsProjectOnly;
      bookPage = 1;
      renderAccountBook();
    });
    $('#book-prev-btn').addEventListener('click', () => {
      if (bookPage > 1) {
        bookPage -= 1;
        renderAccountBook();
      }
    });
    $('#book-next-btn').addEventListener('click', () => {
      bookPage += 1;
      renderAccountBook();
    });
    $('#account-cancel-edit-btn').addEventListener('click', resetAccountForm);
    $('#account-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = $('#account-edit-id').value;
      const payload = {
        projectId: activeProjectId,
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
          showToast('Ledger entry updated');
        } else {
          await api('/api/accounts', { method: 'POST', body: JSON.stringify(payload) });
          showToast('Written to account book');
        }
        bookPage = 1;
        resetAccountForm();
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#acc-search').addEventListener('input', () => {
      bookPage = 1;
      renderAccountBook();
    });
    $('#acc-filter-type').addEventListener('change', () => {
      bookPage = 1;
      renderAccountBook();
    });
    $('#acc-filter-member').addEventListener('change', () => {
      bookPage = 1;
      renderAccountBook();
    });
  }

  setActivePad(activePad);
  bindEvents();
  loadInitialState().catch((err) => showToast(err.message));
  setInterval(sendPresenceHeartbeat, 20000);
})();
