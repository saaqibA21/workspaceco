// Helpers that watch the clock: reminders before events, and a focus timer for one to-do.
(() => {
  const CG = window.CG;
  if (!CG) return;
  const { $, el, showToast } = CG;

  function notify(title, text) {
    if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(title, { body: text, icon: '/icon.svg', tag: title });
    n.onclick = () => { window.focus(); n.close(); };
  }

  CG.notify = notify;
  CG.enableAlerts = async () => {
    if (!('Notification' in window)) return showToast('This browser can’t show alerts');
    const answer = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    showToast(answer === 'granted' ? 'Alerts are on while Common Ground is open' : 'Alerts are blocked in your browser’s settings for this site');
  };

  // ------------------------------------------------------------------ reminders, 10 minutes ahead
  const REMIND_MINUTES = 10;
  const reminded = new Set(JSON.parse(sessionStorage.getItem('cg_reminded') || '[]'));
  function checkEvents() {
    if (document.body.classList.contains('auth-locked')) return;
    const now = new Date();
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    for (const event of CG.upcomingEvents({ after: CG.isoDate(now), time, projectId: '' })) {
      if (!event.date || !/^\d{2}:\d{2}$/.test(event.time || '')) continue;
      const key = `${event.id}/${event.date}/${event.time}`;
      const minutes = Math.ceil((new Date(`${event.date}T${event.time}:00`) - Date.now()) / 60000);
      if (minutes < 0 || minutes > REMIND_MINUTES || reminded.has(key)) continue;
      reminded.add(key);
      sessionStorage.setItem('cg_reminded', JSON.stringify([...reminded]));
      const when = minutes ? `starts in ${minutes} min` : 'starts now';
      showToast(`${event.title} ${when}`, { duration: 12000, actionLabel: 'Open', onAction: () => { CG.selectCalendarDate(event.date); CG.revealPanel('schedule'); } });
      notify(event.title, when);
      CG.buzz('schedule');
    }
  }

  // ------------------------------------------------------------------ focus timer
  // Saved as an end time, so it stays right through reloads and sleeping tabs
  const KEY = 'cg_focus';
  const MINUTE = 60000;
  let focus = null;
  try { focus = JSON.parse(localStorage.getItem(KEY)); } catch {}
  if (focus && (typeof focus.total !== 'number' || typeof focus.title !== 'string')) focus = null;
  let ticker = 0;
  let audio = null;
  const pageTitle = () => document.title.replace(/^\d+:\d\d · /, '');

  const save = () => (focus ? localStorage.setItem(KEY, JSON.stringify(focus)) : localStorage.removeItem(KEY));
  const left = () => Math.max(0, focus.endsAt ? focus.endsAt - Date.now() : focus.left);
  const clock = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  function chime() {
    try {
      for (const [note, at] of [[659.3, 0], [880, 0.22], [1318.5, 0.44]]) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.frequency.value = note;
        gain.gain.setValueAtTime(0, audio.currentTime + at);
        gain.gain.linearRampToValueAtTime(0.16, audio.currentTime + at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + at + 1.4);
        osc.connect(gain).connect(audio.destination);
        osc.start(audio.currentTime + at);
        osc.stop(audio.currentTime + at + 1.5);
      }
    } catch {}
  }

  const time = el('div', { class: 'focus-time', role: 'timer' });
  const title = el('h2', { class: 'focus-title', id: 'focus-title' });
  const state = el('p', { class: 'focus-state', role: 'status' });
  const pause = el('button', { type: 'button', class: 'focus-btn strong', onclick: () => (left() ? toggle() : extend()) });
  const room = el('dialog', { class: 'focus-room', 'aria-labelledby': 'focus-title' }, [
    el('div', { class: 'focus-dial' }, [time]),
    state,
    title,
    el('div', { class: 'focus-row' }, [
      pause,
      el('button', { type: 'button', class: 'focus-btn', text: '+5 min', onclick: () => extend() }),
      el('button', { type: 'button', class: 'focus-btn done', text: 'Mark done', onclick: () => finish(true) }),
    ]),
    el('div', { class: 'focus-row quiet' }, [
      el('button', { type: 'button', class: 'focus-btn plain', text: 'Keep it running and go back', onclick: () => room.close() }),
      el('button', { type: 'button', class: 'focus-btn plain', text: 'End session', onclick: () => finish(false) }),
    ]),
  ]);
  document.body.appendChild(room);

  function draw() {
    const pill = $('#focus-pill');
    pill.classList.toggle('hidden', !focus);
    if (!focus) return;
    const ms = left();
    const shown = clock(ms);
    time.textContent = shown;
    room.style.setProperty('--done', (1 - ms / focus.total).toFixed(4));
    title.textContent = focus.title;
    const ended = ms === 0;
    room.classList.toggle('ended', ended);
    state.textContent = ended ? 'Time’s up. Nice work.' : focus.endsAt ? 'Focusing on' : 'Paused';
    pause.textContent = ended ? '5 more minutes' : focus.endsAt ? 'Pause' : 'Resume';
    pill.textContent = ended ? 'Time’s up' : shown;
    pill.setAttribute('aria-label', `Focus timer, ${shown} left`);
    if (focus.endsAt) document.title = `${shown} · ${pageTitle()}`;
  }

  function tick() {
    if (!focus) return;
    if (focus.endsAt && !left()) {
      Object.assign(focus, { endsAt: 0, left: 0 });
      save();
      document.title = pageTitle();
      chime();
      notify('Focus session finished', focus.title);
      if (!room.open && !document.querySelector('dialog[open]') && !document.body.classList.contains('editor-open')) room.showModal();
    }
    draw();
  }

  function run() {
    clearInterval(ticker);
    if (focus?.endsAt) ticker = setInterval(() => { tick(); if (!focus?.endsAt) clearInterval(ticker); }, 250);
    save();
    draw();
    CG.emit('focus');
  }

  function toggle() {
    if (focus.endsAt) Object.assign(focus, { left: left(), endsAt: 0 });
    else Object.assign(focus, { endsAt: Date.now() + focus.left });
    document.title = pageTitle();
    run();
  }

  function extend() {
    const now = left();
    const more = now + 5 * MINUTE;
    focus.total = now ? Math.max(focus.total, more) : more;
    if (focus.endsAt || !now) focus.endsAt = Date.now() + more;
    else focus.left = more;
    run();
  }

  async function finish(done) {
    const { todoId } = focus;
    focus = null;
    clearInterval(ticker);
    document.title = pageTitle();
    save();
    draw();
    CG.emit('focus');
    room.close();
    if (!done || !todoId) return;
    const set = (value) => CG.setTodoDone({ id: todoId }, value);
    try {
      showToast(await set(true), { actionLabel: 'Undo', onAction: () => set(false).catch((err) => showToast(err.message)) });
    } catch (err) {
      showToast(err.message);
    }
  }

  CG.startFocus = (todo) => {
    if (!focus) {
      const today = CG.isoDate(new Date());
      const rank = { high: 0, medium: 1, low: 2 };
      const pick = todo || CG.state.todos.filter((t) => !t.done && t.projectId === CG.activeProjectId).sort((a, b) => Number(!(a.dueDate && a.dueDate <= today)) - Number(!(b.dueDate && b.dueDate <= today)) || (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1))[0];
      const total = 25 * MINUTE;
      focus = { todoId: pick?.id || '', title: pick?.title || 'One thing at a time', total, left: total, endsAt: Date.now() + total };
      try { audio = audio || new AudioContext(); } catch {} // needs a click, so it's made here
    }
    run();
    if (!room.open) room.showModal();
    pause.focus();
  };

  CG.on('ready', () => {
    $('#focus-pill').addEventListener('click', () => CG.startFocus());
    run();
    setInterval(checkEvents, 15000);
  });
  CG.on('render', checkEvents);
  // Signing out leaves nothing personal on the login screen
  new MutationObserver(() => {
    if (!document.body.classList.contains('auth-locked') || !focus) return;
    focus = null;
    clearInterval(ticker);
    save();
    draw();
    if (room.open) room.close();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
})();
