// The desk: the home screen. Each object on it is a real tool showing something live, and opens
// into that tool. The tools themselves are the panels from the board; this only presents them.
(() => {
  const CG = window.CG;
  if (!CG) return;
  const { $, $$, el } = CG;
  const body = document.body;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const EASE = 'cubic-bezier(0.2, 0.85, 0.25, 1)';

  // Objects on the desk, in reading order. Everything else is organized by section in the dock.
  const OBJECTS = ['todos', 'stickies', 'whiteboard', 'schedule', 'book', 'discussion'];
  // Smaller things that also do something
  const PROPS = ['shelf', 'plant', 'cup'];
  const TOOLS = ['files', 'pool', 'meeting', 'workflow', 'kpis'];
  const DESK_SECTIONS = {
    work: { objects: new Set(['todos', 'schedule', 'plant', 'cup', 'shelf', 'lamp']), tools: ['kpis'] },
    create: { objects: new Set(['stickies', 'whiteboard', 'pad', 'shelf', 'lamp']), tools: ['files', 'pool', 'workflow'] },
    talk: { objects: new Set(['discussion', 'shelf', 'lamp']), tools: ['meeting'] },
    accounts: { objects: new Set(['book', 'shelf', 'lamp']), tools: [] },
    full: { objects: null, tools: TOOLS },
  };
  const TOOL_SHORT = {
    files: 'Docs',
    pool: 'Files',
    meeting: 'Meetings',
    workflow: 'Workflow',
    kpis: 'Team',
  };
  let deskSection = localStorage.getItem('cg_desk_section') || 'full';
  if (!DESK_SECTIONS[deskSection]) deskSection = 'full';
  const HINGED = new Set(['stickies', 'book']);
  const buttons = new Map();
  const drawn = new Map();
  let openId = '';
  let animating = null;

  const s = (cls, text, children) => el('span', { class: cls, ...(text === undefined || text === null ? {} : { text }) }, children || []);
  const mine = (list) => (list || []).filter((x) => x.projectId === CG.activeProjectId);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const panel = (id) => $(`.board-widget[data-widget-id="${id}"]`);

  function clock(time) {
    if (!/^\d{1,2}:\d{2}/.test(time || '')) return time || '';
    const [h, m] = time.split(':').map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function upcoming() {
    const now = new Date();
    const today = CG.isoDate(now);
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    return CG.upcomingEvents({ after: today, time })[0];
  }

  function eventWhen(e) {
    const today = CG.isoDate(new Date());
    const day = e.date === today ? '' : new Date(`${e.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    return [day, clock(e.time)].filter(Boolean).join(', ') || 'Today';
  }

  // Ticking crosses the line out in pencil first, then saves
  const ticking = new Set();
  function tick(todo) {
    const btn = el('button', { type: 'button', class: 'pad-tick', 'aria-label': `Mark “${todo.title}” as done` });
    btn.addEventListener('click', async () => {
      if (ticking.has(todo.id)) return;
      ticking.add(todo.id);
      btn.closest('.pad-row').classList.add('struck');
      const save = (done) => CG.setTodoDone(todo, done);
      try {
        const [message] = await Promise.all([save(true), new Promise((ok) => setTimeout(ok, still.matches ? 0 : 750))]);
        CG.showToast(message, { actionLabel: 'Undo', onAction: () => save(false).catch((err) => CG.showToast(err.message)) });
      } catch (err) {
        CG.showToast(err.message);
      }
      ticking.delete(todo.id);
      drawn.delete('todos');
      render();
      if (document.activeElement === body) focusOf('todos')?.focus({ preventScroll: true });
    });
    return btn;
  }

  // Each returns { label, data, build }. `data` decides whether the object needs drawing again.
  const phone = window.matchMedia('(max-width: 640px)');
  phone.addEventListener('change', () => render());
  const VIEWS = {
    todos() {
      const open = mine(CG.state.todos).filter((t) => !t.done);
      const rank = { high: 0, medium: 1, low: 2 };
      const today = CG.isoDate(new Date());
      const pressing = (t) => (t.dueDate && t.dueDate <= today ? 0 : 1);
      const top = [...open].sort((a, b) => pressing(a) - pressing(b) || (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1) || (a.dueDate || '9999').localeCompare(b.dueDate || '9999')).slice(0, phone.matches ? 3 : 4);
      return {
        label: `To-dos, ${open.length} open`,
        data: [open.length, top.map((t) => [t.id, t.title, t.priority, CG.describeDue(t.dueDate).text])],
        build: () => [
          s('pad-clip'),
          s('pad-title', 'To do'),
          ...(top.length ? top.map((t) => s(`pad-row${t.priority === 'high' ? ' high' : ''}`, null, [tick(t), s('pad-text', null, [s('pad-ink', t.title)]), t.dueDate ? s(`pad-due ${CG.describeDue(t.dueDate).tone}`, CG.describeDue(t.dueDate).text) : null])) : [s('pad-clear', 'All clear.')]),
          s('pad-foot', null, [
            open.length > top.length ? s('pad-more', `and ${open.length - top.length} more`) : null,
            top.length ? el('button', { type: 'button', class: 'pad-focus', title: `Focus on “${top[0].title}”`, onclick: () => CG.startFocus(top[0]) }, ['Focus']) : null,
          ]),
        ],
      };
    },
    stickies() {
      const notes = mine(CG.state.notes);
      const note = [...notes].sort((a, b) => Number(b.pinned || 0) - Number(a.pinned || 0) || String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
      const points = (note?.points || []).slice(0, 3).map((p) => p.text);
      const project = CG.getActiveProject().name;
      return {
        label: `Notes, ${plural(notes.length, 'note')}`,
        thick: 34 + Math.min(34, notes.length * 2),
        data: [notes.length, note?.title, note?.color, points, project],
        build: () => [
          s('nb-cover', null, [
            s('nb-label', null, [s('nb-name', 'Notes'), s('nb-project', project)]),
            note ? s(`nb-sticky tint-${note.color || 'amber'}`, null, [s('nb-sticky-title', note.title), ...points.map((p) => s('nb-sticky-line', p))]) : s('nb-sticky blank', null, [s('nb-sticky-line', 'Your first note goes here')]),
            s('nb-band'),
          ]),
          s('nb-ribbon'),
        ],
      };
    },
    whiteboard() {
      const items = CG.state.whiteboard?.[CG.activeProjectId] || [];
      return {
        label: `Whiteboard, ${items.length ? plural(items.length, 'mark') : 'empty'}`,
        data: [CG.activeProjectId, items.length, items.at(-1)?.id],
        build: () => {
          const canvas = el('canvas', { class: 'sk-canvas', width: 900, height: 560 });
          const ctx = canvas.getContext('2d');
          for (const item of items) CG.drawShapeItem(ctx, item);
          return [s('sk-wire'), s('sk-sheet', null, [canvas, items.length ? null : s('sk-empty', 'Sketch something')]), s('sk-pencil')];
        },
      };
    },
    schedule() {
      const now = new Date();
      const next = upcoming();
      return {
        label: `Calendar, ${now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}${next ? `. Next: ${next.title}, ${eventWhen(next)}` : ''}`,
        data: [CG.isoDate(now), next?.title, next?.date, next?.time],
        build: () => [
          s('cal-top', now.toLocaleDateString(undefined, { month: 'long' })),
          s('cal-num', String(now.getDate())),
          s('cal-week', now.toLocaleDateString(undefined, { weekday: 'long' })),
          s('cal-next', null, next ? [s('cal-when', eventWhen(next)), s('cal-what', next.title)] : [s('cal-when', 'Nothing coming up')]),
        ],
      };
    },
    book() {
      const book = CG.activeBook;
      const balance = CG.bookBalance;
      const index = Math.max(0, CG.state.books.findIndex((b) => b.id === book.id));
      // The other account books lie under the one in use
      const others = CG.state.books.map((b, i) => ({ color: i % 3, id: b.id })).filter((b) => b.id !== book.id).slice(0, 2);
      return {
        label: `Account book, ${book.name}, balance ${balance}`,
        thick: 40 + Math.min(30, (CG.state.accounts || []).filter((a) => a.bookId === book.id).length * 0.6),
        data: [book.id, book.name, balance, index, others],
        after: (obj) => {
          obj.querySelectorAll('.under-book').forEach((n) => n.remove());
          obj.style.setProperty('--under', others.length);
          obj.querySelector('.obj-lift').before(...others.map((b, i) => s(`under-book c${b.color} n${i}`, null, [s('obj-edge edge-front'), s('obj-edge edge-left'), s('obj-edge edge-right'), s('under-top')])));
        },
        build: () => [
          s(`lg-cover c${index % 3}`, null, [s('lg-stitch'), s('lg-title', book.name), s('lg-plate', null, [s('lg-small', 'Balance'), s('lg-money', balance)])]),
        ],
      };
    },
    discussion() {
      const all = mine(CG.state.discussions);
      const last = all.slice(-4);
      return {
        label: `Discussion, ${plural(all.length, 'message')}`,
        data: [CG.activeUserId, last.map((m) => [m.id, m.text])],
        build: () => [
          s('ph-screen', null, [
            s('ph-head', 'Messages'),
            s('ph-feed', null, last.length
              ? last.map((m) => {
                  const own = m.userId === CG.activeUserId;
                  const user = CG.getUser(m.userId);
                  return s(`ph-msg${own ? ' own' : ''}`, null, [own ? null : s('ph-who', user.name.split(' ')[0]), s('ph-text', m.text || 'Photo')]);
                })
              : [s('ph-none', 'Say hello')]),
          ]),
        ],
      };
    },
  };

  const NARROW = [0, 9, 4, 13, 2, 7]; // books are never all the same size
  Object.assign(VIEWS, {
    // Every project is a book on the shelf; the open one is pulled up
    shelf() {
      const all = CG.state.projects;
      const max = 7;
      const at = all.findIndex((p) => p.id === CG.activeProjectId);
      const books = all.length <= max || at < max ? all.slice(0, max) : [...all.slice(0, max - 1), all[at]];
      return {
        label: 'Projects',
        data: [CG.activeProjectId, books.map((p) => [p.id, p.name, p.color])],
        after: (obj) => obj.style.setProperty('--w', Math.min(340, 16 + (books.length + 1) * 43)),
        build: () => [
          s('sh-end'),
          ...books.map((p, i) => el('button', {
            type: 'button',
            class: `sh-book ${p.id === CG.activeProjectId ? 'open' : ''}`,
            style: `--c:${/^#[0-9a-f]{3,8}$/i.test(p.color || '') ? p.color : '#4357e8'};--n:${NARROW[i % 6]}`,
            title: p.name,
            'aria-label': `Project: ${p.name}`,
            'aria-pressed': String(p.id === CG.activeProjectId),
            onclick: () => CG.switchProject(p.id),
          }, [s(`sh-name ${p.name.length > 10 ? 'long' : ''}`, p.name)])),
          el('button', { type: 'button', class: 'sh-book new', title: 'New project', 'aria-label': 'New project', onclick: () => $('#add-project-btn').click() }, [CGUI.icon('plus', 16)]),
          s('sh-end right'),
        ],
      };
    },
    // Grows a leaf for everything the team finished in the last 7 days
    plant() {
      const since = new Date(Date.now() - 7 * 86400000).toISOString();
      const done = CG.state.todos.filter((t) => t.done && (t.updatedAt || '') > since).length;
      const leaves = 4 + Math.min(done, 9);
      return {
        label: `${plural(done, 'to-do')} finished this week. The plant grows with each one`,
        data: [leaves],
        build: () => [
          ...Array.from({ length: leaves }, (_, i) => {
            const side = leaves === 1 ? 0 : (i / (leaves - 1)) * 2 - 1;
            return el('span', { class: 'pl-leaf', style: `--a:${(side * 68).toFixed(0)}deg;--l:${(1 - Math.abs(side) * 0.24 + (i % 2) * 0.13).toFixed(2)};--g:${i % 3}` });
          }),
          s('pl-pot'),
        ],
      };
    },
    // Steams while a focus session is on
    cup() {
      const hot = !$('#focus-pill').classList.contains('hidden');
      return {
        label: hot ? 'Open the focus timer' : 'Start a focus session',
        data: [hot],
        build: () => [...(hot ? [s('cp-steam'), s('cp-steam two')] : []), s('cp-saucer'), s('cp-handle'), s('cp-body'), s('cp-top')],
      };
    },
  });

  function renderPeople() {
    const online = new Set(CG.state.onlineUserIds || []);
    const at = new Map();
    for (const [userId, id] of Object.entries(CG.state.places || {})) {
      if (userId === CG.activeUserId || !online.has(userId)) continue;
      at.set(id, [...(at.get(id) || []), CG.getUser(userId)]);
    }
    const badges = (id) => (at.get(id) || []).slice(0, 3).map((u) => el('span', { class: 'desk-person', style: `background:${u.color}`, title: `${u.name} is here`, text: u.name.slice(0, 2).toUpperCase() }));
    for (const [id, btn] of buttons) btn.querySelector('.desk-people').replaceChildren(...badges(id));
    for (const btn of $$('#dock-tools [data-tool]')) btn.querySelector('.desk-people')?.replaceChildren(...badges(btn.dataset.tool));
  }

  // ------------------------------------------------------------------ the brief: what matters now, each part a way in
  const SEEN = () => `cg_seen_${CG.activeWorkspaceId}`;
  let since = '';
  let sinceFor = '';
  let hiddenAt = 0;
  let briefKey = '';
  const PANEL_OF = { todo: 'todos', note: 'stickies', schedule: 'schedule', account: 'book', book: 'book', discussion: 'discussion', whiteboard: 'whiteboard', workflow: 'workflow', image: 'pool', document: 'pool', reel: 'pool', link: 'pool', file: 'files', meeting: 'meeting' };

  function markSeen() {
    if (CG.activeWorkspaceId && CG.state.projects.length) localStorage.setItem(SEEN(), new Date().toISOString());
  }

  function news() {
    if (sinceFor !== CG.activeWorkspaceId) {
      sinceFor = CG.activeWorkspaceId;
      since = localStorage.getItem(SEEN()) || new Date().toISOString();
    }
    return (CG.state.activity || []).filter((a) => a.createdAt > since && a.userId !== CG.activeUserId);
  }

  function showNews(anchor, list) {
    CGUI.menu(anchor, [
      ...list.slice(0, 8).map((a) => ({ label: `${CG.getUser(a.userId).name}: ${a.summary}`, icon: CG.panelIcons[PANEL_OF[a.entityType]] || 'users', onSelect: () => PANEL_OF[a.entityType] && open(PANEL_OF[a.entityType]) })),
      'separator',
      { label: 'Mark all as seen', icon: 'check', onSelect: () => { since = new Date().toISOString(); markSeen(); renderBrief(); } },
    ], { label: 'What changed' });
  }

  function until(event) {
    const minutes = Math.ceil((new Date(`${event.date}T${event.time || '00:00'}:00`) - Date.now()) / 60000);
    if (!event.time || minutes > 90) return eventWhen(event);
    return minutes <= 0 ? 'now' : `in ${minutes} min`;
  }

  function renderBrief() {
    const today = CG.isoDate(new Date());
    const todos = mine(CG.state.todos).filter((t) => !t.done);
    const late = todos.filter((t) => t.dueDate && t.dueDate < today).length;
    const due = todos.filter((t) => t.dueDate === today).length;
    const next = upcoming();
    const fresh = news();
    const people = [...new Set(fresh.map((a) => CG.getUser(a.userId).name.split(' ')[0]))];
    const elsewhere = CG.myWork().filter((t) => t.projectId !== CG.activeProjectId).length;
    const parts = CG.firstDay() || [
      late ? { text: `${late} overdue`, tone: 'late', go: () => open('todos') } : null,
      due ? { text: `${due} due today`, go: () => open('todos') } : null,
      { text: todos.length ? `${plural(todos.length, 'thing')} to do` : 'Nothing left to do', go: () => open('todos') },
      elsewhere ? { text: `${elsewhere} more for you in other projects`, go: () => { CG.setTodoFilter('mine'); open('todos'); } } : null,
      next ? { text: `${next.title}, ${until(next)}`, go: () => { CG.selectCalendarDate(next.date); open('schedule'); } } : null,
      fresh.length ? { text: `${plural(fresh.length, 'update')} from ${people.length > 2 ? `${people.length} people` : people.join(' and ')}`, tone: 'fresh', go: (e) => showNews(e.currentTarget, fresh) } : null,
    ].filter(Boolean);
    const key = JSON.stringify([parts, fresh[0]?.id, CG.activeProjectId]);
    if (key === briefKey) return;
    briefKey = key;
    $('#desk-summary').replaceChildren(...parts.map((p) => el('button', { type: 'button', class: `brief ${p.tone || ''}`, text: p.text, onclick: p.go })));
  }

  // Shadows follow the real sun: long in the morning and evening, short at noon. The lamp takes over at night.
  function renderSun() {
    const now = new Date();
    const hour = now.getHours() + now.getMinutes() / 60;
    const dark = document.documentElement.dataset.theme === 'dark';
    const home = $('#desk-home');
    const day = hour > 6.5 && hour < 18.5 && !dark;
    const side = day ? 1 - (hour - 6.5) / 6 : 0.75; // 1 in the morning, 0 at noon, -1 in the evening
    home.style.setProperty('--sun', side.toFixed(3));
    home.style.setProperty('--reach', (day ? 0.55 + Math.abs(side) * 1.5 : 1.2).toFixed(3));
    const lamp = $('.obj-lamp .obj-open');
    lamp.setAttribute('aria-pressed', String(dark));
    lamp.setAttribute('aria-label', dark ? 'Turn the lamp off (light theme)' : 'Turn the lamp on (dark theme)');
    lamp.title = dark ? 'Turn the lamp off' : 'Turn the lamp on';
  }

  // The phone buzzes when someone else writes
  let lastMessage = null;
  function announceMessage() {
    const last = mine(CG.state.discussions).at(-1);
    const key = `${CG.activeProjectId}/${last?.id || ''}`;
    const fresh = lastMessage && lastMessage.split('/')[0] === CG.activeProjectId && lastMessage !== key && last && last.userId !== CG.activeUserId && Date.now() - Date.parse(last.createdAt) < 60000;
    lastMessage = key;
    if (!fresh) return;
    CG.buzz('discussion');
  }

  function renderHello() {
    const hour = new Date().getHours();
    $('#desk-home').dataset.light = hour < 6 || hour >= 20 ? 'night' : hour < 11 ? 'morning' : hour < 16 ? 'day' : 'evening';
    $('#desk-greeting').textContent = $('#hero-greeting').dataset.greeting || '';
    renderBrief();
  }

  function render() {
    if (!CG.state.projects.length) return;
    renderHello();
    renderSun();
    for (const id of [...OBJECTS, ...PROPS]) {
      if (id === 'todos' && ticking.size) continue; // let the pencil finish
      const view = VIEWS[id]();
      const key = JSON.stringify(view.data);
      const btn = buttons.get(id);
      btn.querySelector('.obj-open').setAttribute('aria-label', view.label);
      if (PROPS.includes(id)) btn.querySelector('.obj-open').title = view.label;
      if (view.thick) btn.style.setProperty('--d', view.thick);
      // Unchanged objects are left alone, so live updates never interrupt a hover or lose focus
      if (drawn.get(id) === key) continue;
      drawn.set(id, key);
      const kept = id === 'shelf' && btn.contains(document.activeElement) ? document.activeElement.title : '';
      btn.querySelector('.obj-body').replaceChildren(...view.build().filter(Boolean));
      if (kept) btn.querySelector(`.sh-book[title="${CSS.escape(kept)}"]`)?.focus({ preventScroll: true });
      view.after?.(btn);
    }
    renderPeople();
    announceMessage();
    if (!document.hidden) markSeen();
  }

  function hasMovedSpots() {
    return Object.keys(spots[shape()] || {}).length > 0;
  }

  function renderSpotlight() {
    const allowed = DESK_SECTIONS[deskSection]?.objects;
    for (const obj of $$('#desk-scene .obj')) {
      const id = obj.dataset.obj;
      const inSec = !allowed || allowed.has(id);
      obj.classList.toggle('is-dimmed', Boolean(allowed && !inSec));
      obj.classList.toggle('is-focused', Boolean(allowed && inSec && id !== 'shelf' && id !== 'lamp'));
    }
  }

  function openDeskToolsMenu(anchor) {
    CGUI.menu(
      anchor.closest('.desk-dock') || anchor,
      TOOLS.map((id) => ({
        label: CG.panelLabels[id],
        icon: CG.panelIcons[id],
        checked: openId === id,
        onSelect: () => (openId === id ? close() : open(id)),
      })),
      { label: 'Desk tools' }
    );
  }

  function renderDockTools() {
    const host = $('#dock-tools');
    if (!host) return;
    host.innerHTML = '';
    const secTools = DESK_SECTIONS[deskSection]?.tools || [];
    if (deskSection === 'full') {
      host.appendChild(
        el('button', {
          type: 'button',
          class: `dock-preset-btn ${TOOLS.includes(openId) ? 'active' : ''}`,
          id: 'dock-tools-menu-btn',
          'aria-haspopup': 'menu',
          title: 'Docs, files, workflow, meetings and team',
          icon: 'plus',
          text: TOOLS.includes(openId) ? TOOL_SHORT[openId] : 'More tools',
          onclick: (e) => openDeskToolsMenu(e.currentTarget),
        })
      );
    } else {
      for (const id of secTools) {
        host.appendChild(
          el('button', {
            type: 'button',
            class: `dock-preset-btn dock-tool dock-tool-labeled ${openId === id ? 'active' : ''}`,
            'data-tool': id,
            title: CG.panelLabels[id],
            'aria-label': CG.panelLabels[id],
            'aria-pressed': String(openId === id),
            onclick: () => (openId === id ? close() : open(id)),
          }, [CGUI.icon(CG.panelIcons[id], 16), el('span', { text: TOOL_SHORT[id] || CG.panelLabels[id] }), el('span', { class: 'desk-people' })])
        );
      }
    }
    if (hasMovedSpots()) {
      host.appendChild(
        el('button', {
          type: 'button',
          class: 'dock-preset-btn',
          id: 'dock-tidy-btn',
          title: 'Tidy dragged objects back into place',
          icon: 'undo',
          text: 'Tidy',
          onclick: () => { tidyDesk(); CG.showToast('Desk tidied'); },
        })
      );
    }
  }

  function setDeskSection(name) {
    deskSection = DESK_SECTIONS[name] ? name : 'full';
    localStorage.setItem('cg_desk_section', deskSection);
    renderSpotlight();
    renderDockTools();
    renderPeople();
    CG.syncDock?.();
  }

  function syncChrome() {
    const desk = body.classList.contains('view-desk');
    const back = $('#dock-desk-btn');
    const boardBtn = $('#dock-board-btn');
    back.classList.toggle('active', desk && !openId);
    back.setAttribute('aria-pressed', String(desk && !openId));
    boardBtn?.classList.toggle('active', !desk);
    boardBtn?.setAttribute('aria-pressed', String(!desk));
    renderDockTools();
    renderSpotlight();
    if (boardBtn) boardBtn.title = 'Switch to organized board grid';
    $('#desk-home').inert = Boolean(openId);
    $('.skip-link').setAttribute('href', desk ? '#desk-home' : '#workspace-grid');
    CG.setPlace(desk ? openId : '');
    CG.syncDock?.();
  }

  const focusOf = (id) => buttons.get(id)?.querySelector('.obj-open') || $(`#dock-tools [data-tool="${id}"]`) || $('#dock-tools-menu-btn') || $('#dock-board-btn');
  const sourceOf = (id) => buttons.get(id) || $(`#dock-tools [data-tool="${id}"]`) || $('#dock-tools-menu-btn') || $('#dock-board-btn');

  // Transform that makes the open panel sit exactly over the object it came from
  function overObject(widget, id) {
    const from = sourceOf(id).getBoundingClientRect();
    const to = widget.getBoundingClientRect();
    return `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`;
  }

  function finishAnimation() {
    animating?.forEach((a) => a.finish());
    animating = null;
  }

  // A copy of the object lifts off the desk and grows into the panel; books swing their cover open
  function liftObject(id, widget) {
    const source = buttons.get(id);
    if (!source) return null;
    const bodyEl = source.querySelector('.obj-body');
    const from = source.getBoundingClientRect();
    const to = widget.getBoundingClientRect();
    const ghost = el('div', { class: `desk-ghost ${source.className}`, 'aria-hidden': 'true' });
    const copy = bodyEl.cloneNode(true);
    const paint = bodyEl.querySelector('canvas');
    if (paint) copy.querySelector('canvas').getContext('2d').drawImage(paint, 0, 0);
    ghost.appendChild(copy);
    ghost.style.cssText = `--d:0;left:${from.left + (from.width - source.offsetWidth) / 2}px;top:${from.top + (from.height - source.offsetHeight) / 2}px;width:${source.offsetWidth}px;height:${source.offsetHeight}px`;
    $('#desk-home').after(ghost);
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const grow = Math.min(to.width / source.offsetWidth, to.height / source.offsetHeight);
    const move = ghost.animate([{ transform: `translate(0px, 0px) scale(${from.width / source.offsetWidth}) perspective(1700px) rotateX(35deg) rotateZ(${getComputedStyle(source).getPropertyValue('--r').trim() || '0deg'})` }, { transform: `translate(${dx}px, ${dy}px) scale(${grow}) perspective(1700px) rotateX(0deg) rotateZ(0deg)` }], { duration: 520, easing: EASE, fill: 'forwards' });
    const cover = HINGED.has(id) ? copy.querySelector('.nb-cover, .lg-cover') : null;
    if (cover) cover.animate([{ transform: 'perspective(1400px) rotateY(0deg)' }, { transform: 'perspective(1400px) rotateY(-125deg)' }], { duration: 480, delay: 60, easing: 'ease-in-out', fill: 'forwards' });
    ghost.animate([{ opacity: 1 }, { opacity: 1, offset: 0.45 }, { opacity: 0 }], { duration: 480, fill: 'forwards' });
    move.finished.catch(() => {}).then(() => ghost.remove());
    return move;
  }

  function open(id) {
    const widget = panel(id);
    if (!widget || !body.classList.contains('view-desk')) return false;
    if (openId === id) return true;
    finishAnimation();
    const switching = Boolean(openId);
    if (switching) {
      CG.exitFullScreen();
      panel(openId).classList.remove('desk-open');
    }
    openId = id;
    if (id === 'book') $('#ledger-book').classList.contains('cover-closed') && $('#book-front-cover').click();
    else widget.classList.contains('cover-closed') && widget.querySelector('.widget-front-cover')?.click();
    widget.classList.add('desk-open');
    widget.scrollTop = 0;
    body.classList.add('desk-busy');
    syncChrome();
    CG.redrawBoards();
    widget.setAttribute('tabindex', '-1');
    widget.setAttribute('aria-label', CG.panelLabels[id]);
    widget.focus({ preventScroll: true });
    if (still.matches || switching) {
      if (!still.matches) animating = [widget.animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE })];
      return true;
    }
    buttons.get(id)?.classList.add('lifted');
    const start = overObject(widget, id);
    const lift = liftObject(id, widget);
    const panelIn = widget.animate(
      [{ transform: start, opacity: 0, transformOrigin: '0 0' }, { opacity: 0, offset: lift ? 0.3 : 0 }, { opacity: 1, offset: 0.75 }, { transform: 'none', opacity: 1, transformOrigin: '0 0' }],
      { duration: 520, easing: EASE }
    );
    animating = [panelIn, lift].filter(Boolean);
    return true;
  }

  function close({ instant = false } = {}) {
    if (!openId) return false;
    finishAnimation();
    CG.exitFullScreen();
    const id = openId;
    const widget = panel(id);
    openId = '';
    // The object has to be back in view before it can take focus
    const settle = () => {
      if (openId === id) return;
      buttons.get(id)?.classList.remove('lifted');
      if (!openId && body.classList.contains('view-desk') && (document.activeElement === body || widget.contains(document.activeElement))) focusOf(id)?.focus({ preventScroll: true });
    };
    const done = () => {
      if (openId !== id) widget.classList.remove('desk-open');
      settle();
    };
    syncChrome();
    body.classList.remove('desk-busy');
    if (instant || still.matches) {
      done();
      return true;
    }
    const out = widget.animate([{ transform: 'none', opacity: 1, transformOrigin: '0 0' }, { opacity: 0, offset: 0.7 }, { transform: overObject(widget, id), opacity: 0, transformOrigin: '0 0' }], { duration: 340, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
    setTimeout(settle, 170);
    animating = [out];
    out.finished.catch(() => {}).then(done);
    return true;
  }

  function setView(view) {
    const desk = view !== 'board';
    if (openId) close({ instant: true });
    localStorage.setItem('cg_view', desk ? 'desk' : 'board');
    body.classList.toggle('view-desk', desk);
    syncChrome();
    window.scrollTo(0, 0);
    if (desk) render();
    else CG.redrawBoards();
  }

  // ------------------------------------------------------------------ objects with real depth
  function makeObject(id, i, onclick, label) {
    return el('div', { class: `obj obj-${id}`, 'data-obj': id, style: `--i:${i}` }, [
      s('obj-shadow'),
      s('obj-lift', null, [
        s('obj-edge edge-front'), s('obj-edge edge-left'), s('obj-edge edge-right'),
        s('obj-top', null, [
          el('button', { type: 'button', class: 'obj-open', onclick, ...(label ? { 'aria-label': label, title: label } : {}) }),
          el('span', { class: 'obj-body', 'aria-hidden': 'true' }),
          s('desk-people'),
        ]),
      ]),
    ]);
  }

  // Looking around: the camera leans a little towards the pointer
  function setupCamera(scene) {
    if (still.matches || !window.matchMedia('(hover: hover)').matches) return;
    let goal = [0, 0], at = [0, 0], frame = 0;
    const step = () => {
      at = at.map((v, i) => v + (goal[i] - v) * 0.09);
      scene.style.setProperty('--mx', at[0].toFixed(4));
      scene.style.setProperty('--my', at[1].toFixed(4));
      frame = Math.abs(goal[0] - at[0]) + Math.abs(goal[1] - at[1]) > 0.002 ? requestAnimationFrame(step) : 0;
    };
    const aim = (x, y) => { goal = [x, y]; if (!frame) frame = requestAnimationFrame(step); };
    $('#desk-home').addEventListener('pointermove', (e) => {
      if (!openId && e.pointerType === 'mouse') aim((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
    });
    $('#desk-home').addEventListener('pointerleave', () => aim(0, 0));
  }

  // Objects can be picked up and put down anywhere; each screen shape remembers its own arrangement
  const SPOTS_KEY = 'cg_desk_spots_2'; // 2: things moved when the desk got its table
  const portrait = window.matchMedia('(max-width: 1099px), (max-aspect-ratio: 5/4)');
  const shape = () => (phone.matches ? 'phone' : portrait.matches ? 'portrait' : 'wide');
  let spots = {};
  try { spots = JSON.parse(localStorage.getItem(SPOTS_KEY)) || {}; } catch {}

  function placeObjects() {
    for (const obj of $$('#desk-scene .obj')) {
      const [dx, dy] = spots[shape()]?.[obj.dataset.obj] || [0, 0];
      obj.style.setProperty('--dx', dx);
      obj.style.setProperty('--dy', dy);
    }
  }

  function tidyDesk() {
    spots = {};
    localStorage.removeItem(SPOTS_KEY);
    placeObjects();
    renderDockTools();
    renderPeople();
  }

  const css = (node, name) => getComputedStyle(node).getPropertyValue(name).trim();

  function setupDragging(scene) {
    let drag = null;
    let dropped = false;
    scene.addEventListener('dragstart', (e) => e.preventDefault());
    scene.addEventListener('pointerdown', (e) => {
      const obj = e.target.closest('.obj');
      if (!obj || e.button !== 0) return;
      const touch = e.pointerType === 'touch';
      const num = (name) => parseFloat(css(obj, name)) || 0;
      const width = num('--W') || 1220;
      drag = { obj, id: e.pointerId, x: e.clientX, y: e.clientY, last: e.clientX, unit: scene.offsetWidth / width, from: [num('--dx'), num('--dy')], home: [num('--x'), num('--y')], size: [num('--w') * (num('--k') || 1), num('--h') * (num('--k') || 1)], room: [width, num('--H') || 640], moved: false, ready: !touch };
      // By touch, a swipe scrolls the page; hold for a moment to pick something up
      if (touch) {
        const held = drag;
        held.timer = setTimeout(() => { if (drag === held) { held.ready = true; obj.classList.add('held'); navigator.vibrate?.(12); } }, 380);
      }
    });
    scene.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const mx = e.clientX - drag.x, my = e.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(mx, my) < 6) return;
        if (!drag.ready) { clearTimeout(drag.timer); drag = null; return; }
        drag.moved = true;
        drag.obj.classList.add('held');
        scene.setPointerCapture(drag.id);
      }
      const keep = (v, i) => Math.min(Math.max(v, -20 - drag.home[i]), drag.room[i] + 20 - drag.size[i] - drag.home[i]);
      drag.now = [keep(drag.from[0] + mx / drag.unit, 0), keep(drag.from[1] + my / drag.unit / Math.cos((parseFloat(css(drag.obj, '--tilt')) || 0) * Math.PI / 180), 1)].map((v) => Math.round(v * 10) / 10);
      drag.obj.style.setProperty('--dx', drag.now[0]);
      drag.obj.style.setProperty('--dy', drag.now[1]);
      drag.obj.style.setProperty('--swing', `${Math.max(-7, Math.min(7, (e.clientX - drag.last) * 0.7)).toFixed(1)}deg`);
      drag.last = e.clientX;
    });
    const end = () => {
      if (!drag) return;
      clearTimeout(drag.timer);
      drag.obj.classList.remove('held');
      if (drag.timer && drag.ready && !drag.moved) { dropped = true; setTimeout(() => { dropped = false; }, 0); }
      if (drag.moved) {
        drag.obj.style.removeProperty('--swing');
        spots[shape()] = { ...spots[shape()], [drag.obj.dataset.obj]: drag.now };
        localStorage.setItem(SPOTS_KEY, JSON.stringify(spots));
        renderDockTools();
        renderPeople();
        dropped = true;
        setTimeout(() => { dropped = false; }, 0);
      }
      drag = null;
    };
    scene.addEventListener('touchmove', (e) => { if (drag?.ready) e.preventDefault(); }, { passive: false });
    scene.addEventListener('contextmenu', (e) => { if (drag?.timer) e.preventDefault(); });
    scene.addEventListener('pointerup', end);
    scene.addEventListener('pointercancel', end);
    scene.addEventListener('click', (e) => { if (dropped) { e.stopPropagation(); e.preventDefault(); } }, true);
    for (const query of [phone, portrait]) query.addEventListener('change', placeObjects);
    placeObjects();
  }

  // ------------------------------------------------------------------ quick note: peel one off, write, stick it in the notebook
  const dayFirst = new Intl.DateTimeFormat().formatToParts(new Date()).find((p) => p.type === 'day' || p.type === 'month')?.type !== 'month';
  // Events you could be talking about when you write "move the investor call": this project's first
  const known = () => {
    const events = CG.upcomingEvents({ after: CG.isoDate(new Date()), projectId: '' });
    return [...events.filter((e) => e.projectId === CG.activeProjectId), ...events.filter((e) => e.projectId !== CG.activeProjectId)];
  };
  const read = (value, events = known()) => window.CGSmart.parse(value, { users: CG.state.users, events, dayFirst });
  const KINDS = {
    note: { label: 'Note', icon: 'note', save: 'Stick in notebook', panel: 'stickies', url: '/api/notes', done: 'In your notebook' },
    todo: { label: 'To-do', icon: 'todo', save: 'Add to the list', panel: 'todos', url: '/api/todos', done: 'On your list' },
    event: { label: 'Event', icon: 'calendar', save: 'Put in calendar', panel: 'schedule', url: '/api/schedule', done: 'In your calendar' },
    money: { label: 'Money', icon: 'book', save: 'Write in ledger', panel: 'book', url: '/api/accounts', done: 'In your ledger' },
  };
  const longDate = (date) => new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

  function openSticky(prefill) {
    if ($('.desk-sticky')) return;
    const padObj = $('.obj-pad');
    const text = el('textarea', { 'aria-label': 'Quick note', placeholder: 'Call Sam tomorrow at 3pm', maxlength: 600 });
    text.value = typeof prefill === 'string' ? prefill : '';
    const details = el('p', { class: 'desk-sticky-details', role: 'status' });
    const submit = el('button', { type: 'submit', class: 'desk-sticky-btn strong' });
    let chosen = '';
    const kinds = Object.entries(KINDS).map(([kind, k]) => el('button', { type: 'button', class: 'desk-kind', 'data-kind': kind, text: k.label, icon: k.icon, onclick: () => { chosen = kind; update(); text.focus(); } }));
    // What will be saved, worked out again on every keystroke
    const plan = () => {
      let p = read(text.value);
      if (p.moveId && chosen && chosen !== 'event') p = read(text.value, []);
      p.type = chosen || p.type;
      if (p.type === 'event' && !p.date) p.date = CG.isoDate(new Date());
      if (p.type === 'event' && !p.time) p.time = '10:00';
      return p;
    };
    function update() {
      const p = plan();
      for (const btn of kinds) btn.setAttribute('aria-pressed', String(btn.dataset.kind === p.type));
      submit.textContent = p.moveId ? 'Move it' : KINDS[p.type].save;
      submit.disabled = !text.value.trim() || (p.type === 'money' && !p.amount);
      details.textContent = !text.value.trim() ? '' : {
        note: '',
        todo: [p.repeat && window.CGSmart.REPEATS[p.repeat], p.date && `Due ${longDate(p.date)}`, p.priority !== 'medium' && `${p.priority[0].toUpperCase()}${p.priority.slice(1)} priority`, p.assigneeId && CG.getUser(p.assigneeId).name].filter(Boolean).join(' · '),
        event: p.moveId
          ? `${p.title}: from ${longDate(p.moveFrom)} to ${longDate(p.date)}, ${clock(p.time)}`
          : [`${longDate(p.date)}, ${clock(p.time)}${p.endTime ? ` to ${clock(p.endTime)}` : ''}`, window.CGSmart.REPEATS[p.repeat]].filter(Boolean).join(' · '),
        money: p.amount ? `${p.flow === 'income' ? 'Money in' : 'Money out'}: ${CG.formatMoney(p.amount)}${p.date ? ` · ${longDate(p.date)}` : ''}` : 'Add an amount, like 500',
      }[p.type];
    }
    text.addEventListener('input', update);
    const form = el('form', { class: 'desk-sticky', 'aria-label': 'Quick note' }, [
      text,
      details,
      el('div', { class: 'desk-kinds', role: 'group', 'aria-label': 'Save as' }, kinds),
      el('div', { class: 'desk-sticky-row' }, [el('button', { type: 'button', class: 'desk-sticky-btn', text: 'Cancel', onclick: () => cancel() }), submit]),
    ]);
    const veil = el('div', { class: 'desk-veil' }, [form]);
    const over = (node, turn) => {
      const a = node.getBoundingClientRect(), b = form.getBoundingClientRect();
      return `translate(${a.left + a.width / 2 - b.left - b.width / 2}px, ${a.top + a.height / 2 - b.top - b.height / 2}px) scale(${a.width / b.width}) rotate(${turn}deg)`;
    };
    const leave = (node, turn) => {
      veil.classList.add('leaving');
      const gone = () => { veil.remove(); $('#desk-home').inert = Boolean(openId); if (!openId) padObj.querySelector('.obj-open').focus({ preventScroll: true }); };
      if (still.matches) return gone();
      form.animate([{ transform: 'rotate(-1.5deg)' }, { transform: over(node, turn), opacity: 0.2 }], { duration: 420, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'forwards' });
      setTimeout(gone, 420);
    };
    let saving = false;
    const cancel = () => { if (!saving) leave(padObj, -8); };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!text.value.trim() || saving) return text.focus();
      const p = plan();
      if (submit.disabled) return text.focus();
      saving = true;
      const kind = KINDS[p.type];
      const lines = [p.title, ...p.points];
      const long = p.title.length > 80;
      const projectId = CG.activeProjectId;
      const body = {
        note: { projectId, title: long ? `${p.title.slice(0, 77)}…` : p.title, points: long ? lines : p.points, tags: [], color: 'amber', pinned: false },
        todo: { projectId, title: lines.join(', ').slice(0, 240), priority: p.priority, assigneeId: p.assigneeId, dueDate: p.date, repeat: p.repeat },
        event: { projectId, title: p.title.slice(0, 120), subtitle: p.points.join(', ').slice(0, 200), date: p.date, time: p.time, endTime: p.endTime, repeat: p.repeat },
        money: { projectId, bookId: CG.activeBook.id, title: p.title.slice(0, 160), type: p.flow, amount: p.amount, memberId: CG.activeUserId, date: p.date || CG.isoDate(new Date()), category: 'General' },
      }[p.type];
      try {
        if (p.moveId) {
          const old = known().find((x) => x.id === p.moveId);
          const patch = (id, value) => CG.api(`/api/schedule/${id}`, { method: 'PATCH', body: JSON.stringify(value) });
          const { item } = await patch(p.moveId, { date: p.date, time: p.time, endTime: p.endTime, ...(old.repeat ? { only: p.moveFrom } : {}) });
          leave(buttons.get('schedule'), 4);
          CG.showToast(`${item.title} moved`, { actionLabel: 'Undo', onAction: () => patch(item.id, { date: p.moveFrom, time: old.time, endTime: old.endTime || '' }).catch((err) => CG.showToast(err.message)) });
          return;
        }
        const saved = Object.values(await CG.api(kind.url, { method: 'POST', body: JSON.stringify(body) }))[0];
        leave(buttons.get(kind.panel), 4);
        CG.showToast(kind.done, saved?.id ? { actionLabel: 'Undo', onAction: () => CG.api(`${kind.url}/${saved.id}`, { method: 'DELETE' }).catch((err) => CG.showToast(err.message)) } : {});
      } catch (err) {
        saving = false;
        CG.showToast(err.message);
      }
    });
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === text) { e.preventDefault(); form.requestSubmit(); }
    });
    veil.addEventListener('pointerdown', (e) => { if (e.target === veil && !text.value.trim()) cancel(); });
    update();
    $('#desk-home').after(veil);
    $('#desk-home').inert = true;
    if (!still.matches) form.animate([{ transform: over(padObj, -8) }, { transform: 'rotate(-1.5deg)' }], { duration: 460, easing: EASE });
    text.focus();
  }

  function setup() {
    const scene = $('#desk-scene');
    scene.append(s('desk-table', null, [s('table-top'), s('table-edge')]), s('desk-mat'));
    OBJECTS.forEach((id, i) => {
      const obj = makeObject(id, i, () => open(id));
      // The pad's own ticks are real buttons, so its text has to stay readable
      if (id === 'todos') obj.querySelector('.obj-body').removeAttribute('aria-hidden');
      buttons.set(id, obj);
      scene.appendChild(obj);
    });
    const pad = makeObject('pad', OBJECTS.length, openSticky, 'Write anything down (N)');
    pad.querySelector('.obj-body').append(s('sp-text', 'Write anything'));
    const lamp = makeObject('lamp', OBJECTS.length + 1, () => {
      CG.applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
      renderSun();
    });
    lamp.querySelector('.obj-body').append(s('lamp-base'), s('lamp-stem'), s('lamp-dome'));
    scene.append(pad, lamp);
    const act = { shelf: () => {}, plant: () => { CG.setTodoFilter('done'); open('todos'); }, cup: () => CG.startFocus() };
    PROPS.forEach((id, i) => {
      const prop = makeObject(id, OBJECTS.length + 2 + i, act[id]);
      buttons.set(id, prop);
      scene.append(prop);
    });
    // The books are the buttons, not the shelf
    buttons.get('shelf').querySelector('.obj-open').hidden = true;
    buttons.get('shelf').querySelector('.obj-body').removeAttribute('aria-hidden');
    setupDragging(scene);
    setupCamera(scene);
    renderDockTools();
    $('#dock-board-btn')?.addEventListener('click', () => setView('board'));
    $('#dock-desk-btn').addEventListener('click', () => {
      if (!body.classList.contains('view-desk')) setView('desk');
      else close();
    });
    // Tapping the desk around an open panel puts it back
    $('#workspace-grid').addEventListener('click', (e) => {
      if (openId && (e.target.id === 'workspace-grid' || e.target.classList.contains('grid-column'))) close();
    });
    // These settings arrange the board, so show it
    for (const sel of ['#toggle-free-layout-btn', '#reset-layout-btn', '#toggle-all-covers-btn', '#widget-toggles-grid']) {
      $(sel)?.addEventListener('click', () => { if (body.classList.contains('view-desk')) setView('board'); });
    }
  }

  CG.setView = setView;
  CG.tidyDesk = tidyDesk;
  CG.setDeskSection = setDeskSection;
  CG.getDeskSection = () => deskSection;
  CG.quickNote = (prefill) => { setView('desk'); openSticky(prefill); };
  CG.captureLabel = (value) => KINDS[read(value).type].label;
  CG.buzz = (id) => {
    const top = buttons.get(id)?.querySelector('.obj-top');
    if (!top) return;
    top.classList.remove('buzz');
    void top.offsetWidth;
    top.classList.add('buzz');
  };
  document.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (openId || !body.classList.contains('view-desk') || body.matches('.auth-locked, .booting, .editor-open') || document.querySelector('dialog[open]') || !$('#call-overlay').classList.contains('hidden') || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    e.preventDefault();
    openSticky();
  });
  // Keeps "in 7 min", the date and the light honest while the page sits open
  setInterval(() => { if (!document.hidden && CG.state.projects?.length) render(); }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { markSeen(); hiddenAt = Date.now(); return; }
    // Back after a real break: the brief covers what happened meanwhile
    if (hiddenAt && Date.now() - hiddenAt > 600000 && !news().length) since = new Date(hiddenAt).toISOString();
    render();
  });
  CG.openOnDesk = open;
  CG.closeOnDesk = close;
  setup();
  setView(localStorage.getItem('cg_view') || 'desk');
  CG.on('render', render);
  CG.on('presence', renderPeople);
  CG.on('focus', () => { if (CG.state.projects.length) render(); });
})();
