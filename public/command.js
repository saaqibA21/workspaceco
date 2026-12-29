// Search and commands (Ctrl/Cmd + K): one place to find anything in the workspace or do anything.
(() => {
  const CG = window.CG;
  if (!CG) return;
  const { $, el, showToast } = CG;

  const MAX_PER_GROUP = 5;
  let results = [];
  let selected = 0;

  const dialog = () => $('#command-palette');
  const click = (selector) => () => $(selector)?.click();
  // Opens a panel's form, unless it's already open, and puts the cursor in it
  const compose = (panel, toggle, form, field) => () => {
    CG.revealPanel(panel);
    if (form && $(form).classList.contains('hidden')) $(toggle).click();
    $(field)?.focus({ preventScroll: true });
  };

  function actions() {
    const list = [
      { icon: 'todo', text: 'New to-do', run: compose('todos', '', '', '#todo-title') },
      { icon: 'note', text: 'New note', run: compose('stickies', '#toggle-new-sticky-btn', '#note-form', '#note-title') },
      { icon: 'doc', text: 'New document', run: click('#new-doc-btn') },
      { icon: 'slides', text: 'New slide deck', run: click('#new-deck-btn') },
      { icon: 'calendar', text: 'New event', run: () => CG.editEvent() },
      { icon: 'check', text: 'Show my work in every project', keywords: 'mine assigned to-dos today', run: () => { CG.setTodoFilter('mine'); CG.revealPanel('todos'); } },
      { icon: 'chat', text: 'Write a message', run: compose('discussion', '', '', '#discussion-input') },
      { icon: 'folder', text: 'New project', run: click('#add-project-btn') },
      { icon: 'edit', text: 'Edit this project', keywords: 'rename delete color', run: click('#edit-project-btn') },
      { icon: 'userPlus', text: 'Invite people', run: () => CG.openInviteModal() },
      { icon: 'sun', text: 'Use light theme', keywords: 'appearance mode', run: () => CG.applyTheme('light') },
      { icon: 'moon', text: 'Use dark theme', keywords: 'appearance mode night', run: () => CG.applyTheme('dark') },
      { icon: 'settings', text: 'Match my device theme', keywords: 'appearance auto system', run: () => CG.applyTheme('auto') },
      { icon: 'note', text: 'Quick note on the desk', keywords: 'sticky write', run: () => CG.quickNote() },
      { icon: 'play', text: 'Start a focus session', keywords: 'timer pomodoro concentrate', run: () => CG.startFocus() },
      { icon: 'bell', text: 'Turn on alerts on this computer', keywords: 'notifications reminders mentions', run: () => CG.enableAlerts() },
      { icon: 'undo', text: 'Tidy the desk', keywords: 'reset arrange objects', run: () => { CG.setView('desk'); CG.tidyDesk(); } },
      { icon: 'eye', text: 'View: Desk', keywords: 'home objects', run: () => CG.setView('desk') },
      { icon: 'eye', text: 'View: Work', keywords: 'layout section todos calendar overview', run: () => CG.applyDeskPreset('work', { switchView: true }) },
      { icon: 'eye', text: 'View: Create', keywords: 'layout section notes whiteboard workflow docs files', run: () => CG.applyDeskPreset('create', { switchView: true }) },
      { icon: 'eye', text: 'View: Talk', keywords: 'layout section discussion chat meetings', run: () => CG.applyDeskPreset('talk', { switchView: true }) },
      { icon: 'eye', text: 'View: Accounts', keywords: 'layout section ledger book money', run: () => CG.applyDeskPreset('accounts', { switchView: true }) },
      { icon: 'eye', text: 'View: All panels', keywords: 'layout preset full board', run: () => CG.applyDeskPreset('full', { switchView: true }) },
      { icon: 'settings', text: 'Workspace settings', keywords: 'currency name', run: click('#settings-btn') },
      { icon: 'music', text: 'Music player', run: click('#music-toggle-btn') },
      { icon: 'plus', text: 'New workspace', run: () => CG.openWorkspaceModal('create') },
      { icon: 'logout', text: 'Log out', keywords: 'sign out', run: click('#logout-btn') },
    ];
    for (const [id, label] of Object.entries(CG.panelLabels)) {
      list.push({ icon: CG.panelIcons[id], text: `Go to ${label}`, keywords: 'panel open show', run: () => CG.revealPanel(id) });
    }
    for (const w of CG.workspaces) {
      if (w.id !== CG.activeWorkspaceId) list.push({ icon: 'swap', text: `Switch to ${w.name}`, keywords: 'workspace', run: () => CG.switchWorkspace(w.id).catch((err) => showToast(err.message)) });
    }
    return list;
  }

  function content() {
    const s = CG.state;
    const projectName = (id) => s.projects.find((p) => p.id === id)?.name || '';
    // Go to the item's project first, then to the panel it lives in
    const goTo = (projectId, panel, then) => () => {
      if (projectId && projectId !== CG.activeProjectId && s.projects.some((p) => p.id === projectId)) CG.switchProject(projectId);
      if (panel) CG.revealPanel(panel);
      then?.();
    };
    return [
      { group: 'Projects', items: s.projects.map((p) => ({ icon: 'folder', text: p.name, keywords: p.description, run: () => CG.switchProject(p.id) })) },
      { group: 'To-dos', items: s.todos.map((t) => ({ icon: 'todo', text: t.title, meta: `${t.done ? 'Done · ' : ''}${projectName(t.projectId)}`, run: goTo(t.projectId, 'todos', () => CG.setTodoFilter('all')) })) },
      { group: 'Notes', items: s.notes.map((n) => ({ icon: 'note', text: n.title, keywords: [...(n.points || []).map((p) => p.text), ...(n.tags || [])].join(' '), meta: projectName(n.projectId), run: goTo(n.projectId, 'stickies') })) },
      { group: 'Docs & slides', items: (s.files || []).map((f) => ({ icon: f.kind === 'deck' ? 'slides' : 'doc', text: f.title, meta: projectName(f.projectId), run: goTo(f.projectId, '', () => CG.emit('open-file', f.id)) })) },
      { group: 'Events', items: [...CG.upcomingEvents({ after: CG.isoDate(new Date()), projectId: '' }), ...(s.schedule || []).filter((e) => !e.repeat && e.date < CG.isoDate(new Date()))].map((e) => ({ icon: 'calendar', text: e.title, keywords: e.subtitle, meta: e.date, run: goTo(e.projectId, 'schedule', () => CG.selectCalendarDate(e.date)) })) },
      { group: 'Messages', items: s.discussions.filter((d) => d.text).map((d) => ({ icon: 'chat', text: d.text, keywords: CG.getUser(d.userId).name, meta: CG.getUser(d.userId).name, run: goTo(d.projectId, 'discussion') })).reverse() },
      { group: 'Files', items: [
        ...(s.documents || []).map((d) => ({ icon: 'folder', text: d.title, meta: projectName(d.projectId), run: goTo(d.projectId, 'pool', () => CG.setActivePool('documents')) })),
        ...(s.images || []).map((i) => ({ icon: 'image', text: i.caption || i.originalName, meta: projectName(i.projectId), run: () => CG.openLightbox(i) })),
        ...(s.links || []).map((l) => ({ icon: 'link', text: l.title, meta: projectName(l.projectId), run: goTo(l.projectId, 'pool', () => CG.setActivePool('links')) })),
      ] },
      { group: 'Account book', items: (s.accounts || []).map((a) => ({ icon: 'book', text: a.title, keywords: `${a.category} ${a.notes || ''}`, meta: a.date, run: goTo('', 'book', () => { if (a.bookId) CG.switchBook(a.bookId); }) })) },
    ];
  }

  // Every word must appear; matches in the title rank above matches elsewhere
  function score(item, words) {
    const text = String(item.text || '').toLowerCase();
    const all = `${text} ${String(item.keywords || '').toLowerCase()}`;
    if (!words.every((w) => all.includes(w))) return 0;
    const phrase = words.join(' ');
    if (text.startsWith(phrase)) return 4;
    if (words.every((w) => text.split(/\s+/).some((t) => t.startsWith(w)))) return 3;
    return text.includes(phrase) ? 2 : 1;
  }

  function search(query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
      const all = actions();
      return [
        { group: 'Quick actions', items: all.slice(0, 8) },
        { group: 'Go to', items: all.filter((a) => a.text.startsWith('Go to ')) },
      ];
    }
    return [{ group: 'Actions', items: actions() }, ...content()]
      .map(({ group, items }) => {
        const ranked = items.map((item) => ({ item, rank: score(item, words) })).filter((r) => r.rank).sort((a, b) => b.rank - a.rank);
        return { group, best: ranked[0]?.rank || 0, items: ranked.slice(0, MAX_PER_GROUP).map((r) => r.item) };
      })
      .filter((g) => g.items.length)
      .sort((a, b) => b.best - a.best)
      .concat({ group: 'Capture', items: [{ icon: 'plus', text: `Write down “${query}”`, meta: CG.captureLabel(query), run: () => CG.quickNote(query) }] });
  }

  function render() {
    const box = $('#palette-results');
    const query = $('#palette-input').value.trim();
    box.innerHTML = '';
    results = [];
    for (const { group, items } of search(query)) {
      box.appendChild(el('div', { class: 'palette-group', role: 'presentation', text: group }));
      for (const item of items) {
        const index = results.push(item) - 1;
        const row = el('div', { class: 'palette-item', role: 'option', id: `palette-option-${index}`, onclick: () => run(index), onmousemove: () => { if (selected !== index) select(index, false); } }, [
          CGUI.icon(item.icon || 'circle', 18),
          el('span', { class: 'palette-text', text: item.text }),
          item.meta ? el('span', { class: 'palette-meta', text: item.meta }) : null,
        ]);
        box.appendChild(row);
      }
    }
    if (!results.length) box.appendChild(CGUI.emptyState({ icon: 'search', title: 'No results', hint: `Nothing matches “${query}”.` }));
    select(0);
  }

  function select(index, scroll = true) {
    selected = index;
    $('#palette-results').querySelectorAll('.palette-item').forEach((row, i) => {
      row.setAttribute('aria-selected', String(i === index));
      if (i === index && scroll) row.scrollIntoView({ block: 'nearest' });
    });
    if (results.length) $('#palette-input').setAttribute('aria-activedescendant', `palette-option-${index}`);
    else $('#palette-input').removeAttribute('aria-activedescendant');
  }

  function run(index) {
    const item = results[index];
    if (!item) return;
    dialog().close();
    // After close(), which hands focus back to wherever it was
    setTimeout(() => item.run(), 0);
  }

  function open() {
    const busy = document.body.matches('.auth-locked, .booting, .editor-open') || document.querySelector('dialog[open]') || !$('#call-overlay').classList.contains('hidden');
    if (busy) return;
    $('#palette-input').value = '';
    dialog().showModal();
    render();
    $('#palette-input').focus();
  }

  CG.on('ready', () => {
    $('#command-kbd').textContent = CGUI.isMac ? '⌘K' : 'Ctrl K';
    $('#command-btn').addEventListener('click', open);
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        if (document.body.classList.contains('editor-open')) return;
        e.preventDefault();
        if (dialog().open) dialog().close();
        else open();
      }
    });
    $('#palette-input').addEventListener('input', render);
    $('#palette-input').addEventListener('keydown', (e) => {
      if (!results.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        select((selected + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        run(selected);
      }
    });
    dialog().addEventListener('mousedown', (e) => { if (e.target === dialog()) dialog().close(); });
  });
})();
