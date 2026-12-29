// Shared interface kit: icons, dialogs, toasts and menus. Loaded in <head> before everything else
// so the saved theme is applied before the first paint. Exposes window.CGUI.
(() => {
  // ------------------------------------------------------------------ theme before first paint
  const root = document.documentElement;
  const DARK_THEMES = new Set(['dark', 'forest']);
  const THEMES = ['auto', 'light', 'dark', 'ocean', 'forest', 'sunset', 'lavender'];
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

  function applyThemeAttributes(name) {
    const theme = THEMES.includes(name) ? name : 'auto';
    const palette = theme === 'auto' ? (systemDark.matches ? 'dark' : 'light') : theme;
    root.setAttribute('data-theme', DARK_THEMES.has(palette) ? 'dark' : 'light');
    root.setAttribute('data-palette', palette);
    return theme;
  }

  // Studio replaced the cutting mat as the default desk. Earlier versions saved the default as if it
  // had been picked, so move those people over once; the mat stays available in the menu.
  if (!localStorage.getItem('cg_design_v2')) {
    if (localStorage.getItem('cg_desk_bg') === 'cutting-mat') localStorage.removeItem('cg_desk_bg');
    localStorage.setItem('cg_design_v2', '1');
  }
  applyThemeAttributes(localStorage.getItem('cg_theme') || 'auto');
  root.setAttribute('data-desk', localStorage.getItem('cg_desk_bg') || 'studio');

  // ------------------------------------------------------------------ icons (24px grid, 1.75 stroke)
  const ICONS = {
    plus: 'M12 5v14M5 12h14',
    close: 'M6 6l12 12M18 6L6 18',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16.2 16.2L20.5 20.5',
    edit: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
    trash: 'M4 7h16M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5',
    grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
    expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
    shrink: 'M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6',
    up: 'M12 19V5M6 11l6-6 6 6',
    down: 'M12 5v14M6 13l6 6 6-6',
    left: 'M19 12H5M11 6l-6 6 6 6',
    right: 'M5 12h14M13 6l6 6-6 6',
    chevronLeft: 'M14.5 6l-6 6 6 6',
    chevronRight: 'M9.5 6l6 6-6 6',
    chevronDown: 'M6 9.5l6 6 6-6',
    chevronUp: 'M6 14.5l6-6 6 6',
    eyeOff: 'M4 4l16 16M10 5.3A9.7 9.7 0 0 1 12 5c5 0 8.5 4.2 9.5 7a12 12 0 0 1-2.6 3.9M6.6 7A12.4 12.4 0 0 0 2.5 12c1 2.8 4.500 7 9.500 7a9.500 9.500 0 0 0 4.400-1.100M10 10a2.800 2.800 0 0 0 4 4',
    eye: 'M2.500 12C3.500 9.200 7 5 12 5s8.500 4.200 9.500 7c-1 2.800-4.500 7-9.500 7s-8.500-4.200-9.500-7zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    note: 'M5 4h14v10l-5.500 6H5V4zM13.500 20v-6H19M8.500 8.500h7M8.500 12h3.500',
    todo: 'M4 6.500l1.500 1.500L8.500 5M4 16.500l1.500 1.500 3-3M12 7h8M12 17h8',
    doc: 'M6 3h8l4.500 4.500V21H6V3zM14 3v5h4.500M9 12.500h6.500M9 16.500h6.500',
    slides: 'M3.500 5h17v11h-17V5zM12 16v4M8.500 20h7',
    image: 'M4 5h16v14H4V5zM4 16l4.500-4.500 4 4 2.500-2.500 5 5M15.500 9.500h.01',
    video: 'M3.500 6.500h12v11h-12v-11zM15.500 10.500l5-3v9l-5-3',
    link: 'M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1',
    folder: 'M3.500 6h6l2 2.500h9V19h-17V6z',
    board: 'M3.500 4.500h17v12h-17v-12zM8 20l1.500-3.500M16 20l-1.500-3.500M7.500 12.500c2-4 3.500 2 5-1s2.500-1.500 4-1.500',
    flow: 'M4 4h6v5H4V4zM14 15h6v5h-6v-5zM7 9v4.500a4 4 0 0 0 4 4h3',
    chat: 'M4 5h16v11.500h-8.500L7 20v-3.500H4V5z',
    chart: 'M5 20V11M12 20V4M19 20v-6',
    book: 'M5 4.500A1.500 1.500 0 0 1 6.500 3H19v15H6.500A1.500 1.500 0 0 0 5 19.500v-15zM5 19.500A1.500 1.500 0 0 0 6.500 21H19v-3',
    calendar: 'M4 6h16v14H4V6zM4 10.500h16M8.500 3.500V7M15.500 3.500V7',
    users: 'M9 11.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20c.500-3.500 3-5.500 6.500-5.500s6 2 6.500 5.500M15.500 4.800a3.500 3.500 0 0 1 0 6.400M18 14.800c2 .800 3.200 2.600 3.500 5.200',
    userPlus: 'M10 11.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM3.500 20c.500-3.500 3-5.500 6.500-5.500s6 2 6.500 5.500M19 8v6M16 11h6',
    settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM9 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
    music: 'M9 18V5.500l11-2V16M9 18a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM20 16a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0z',
    moon: 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z',
    sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400',
    logout: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9.500',
    download: 'M12 4v11M7 10.500l5 5 5-5M5 20h14',
    upload: 'M12 16V5M7 9.500l5-5 5 5M5 20h14',
    pin: 'M9 4h6l-1 6 3 3.500H7L10 10 9 4zM12 13.500V20',
    flip: 'M4 12a8 8 0 0 1 14-5.300L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.300L4 15M4 20v-5h5',
    reply: 'M9 6l-5 5 5 5M4 11h9a7 7 0 0 1 7 7v1',
    attach: 'M19.500 11.500l-7.800 7.800a4.700 4.700 0 0 1-6.700-6.700l8.200-8.100a3.200 3.200 0 0 1 4.500 4.500l-8 8a1.600 1.600 0 0 1-2.300-2.300l7.200-7.200',
    send: 'M12 19V5M6 11l6-6 6 6',
    undo: 'M8.500 5L4 9.500 8.500 14M4 9.500h10a5.500 5.500 0 0 1 0 11h-3',
    redo: 'M15.500 5L20 9.500 15.500 14M20 9.500H10a5.500 5.500 0 0 0 0 11h3',
    pen: 'M4 20c3-1 4 0 6-2L20 8l-4-4L6 14c-2 2-1 3-2 6zM14 6l4 4',
    eraser: 'M8.500 19.500l-5-5 10-10 7 7-8 8h-4zM9 9l7 7M12.500 19.500H20',
    square: 'M4.500 6h15v12h-15V6z',
    circle: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
    diamond: 'M12 3.500l8.500 8.500-8.500 8.500L3.500 12 12 3.500z',
    line: 'M5 19L19 5',
    arrow: 'M5 19L19 5M10 5h9v9',
    text: 'M5 7V5h14v2M12 5v14M9 19h6',
    play: 'M8 5v14l11-7L8 5z',
    pause: 'M9 5v14M15 5v14',
    previous: 'M18 5v14L8 12l10-7zM6 5v14',
    next: 'M6 5v14l10-7L6 5zM18 5v14',
    alignLeft: 'M4 6h16M4 10h10M4 14h16M4 18h10',
    alignCenter: 'M4 6h16M7 10h10M4 14h16M7 18h10',
    alignRight: 'M4 6h16M10 10h10M4 14h16M10 18h10',
    listBullet: 'M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01',
    listNumber: 'M10 6h10M10 12h10M10 18h10M4 4.500l1.500-.500v4M4 14h2.500L4 17.500h2.500',
    table: 'M4 5h16v14H4V5zM4 10h16M4 14.500h16M10 5v14',
    rule: 'M4 12h16',
    copy: 'M8 8h12v12H8V8zM16 8V4H4v12h4',
    keyboard: 'M3 6.500h18v11H3v-11zM7 10h.01M11 10h.01M15 10h.01M8 14h8',
    swap: 'M7 4L3.500 7.500 7 11M3.500 7.500H20M17 13l3.500 3.500L17 20M20.500 16.500H4',
    mic: 'M12 14.500a3 3 0 0 0 3-3v-5a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3',
    screen: 'M3.500 5h17v11h-17V5zM9 20h6M12 13V8M9.500 10L12 7.500l2.500 2.500',
    bell: 'M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15L6 16.500zM10 20.500h4',
    repeat: 'M4.500 11V9.500a3 3 0 0 1 3-3H19M16 3.500l3 3-3 3M19.500 13v1.500a3 3 0 0 1-3 3H5M8 20.500l-3-3 3-3',
    alert: 'M12 4l9 16H3l9-16zM12 10v4.500M12 17.300h.01',
    sparkle: 'M12 4l1.800 5.200L19 11l-5.200 1.800L12 18l-1.800-5.200L5 11l5.200-1.800L12 4zM19 16.500v4M17 18.500h4',
  };
  const DOTTED = new Set(['more', 'grip']);

  function icon(name, size = 18) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const set = (k, v) => svg.setAttribute(k, v);
    set('viewBox', '0 0 24 24');
    set('width', size);
    set('height', size);
    set('fill', 'none');
    set('stroke', 'currentColor');
    set('stroke-width', DOTTED.has(name) ? '2.6' : '1.75');
    set('stroke-linecap', 'round');
    set('stroke-linejoin', 'round');
    set('aria-hidden', 'true');
    svg.classList.add('icon');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[name] || ICONS.circle);
    svg.appendChild(path);
    return svg;
  }

  // <button data-icon="plus">Label</button> gets its icon; icon-only buttons are named by their title.
  function hydrateIcons(scope = document) {
    scope.querySelectorAll('[data-icon]').forEach((node) => {
      if (node.querySelector(':scope > .icon')) return;
      node.prepend(icon(node.dataset.icon, Number(node.dataset.iconSize) || 18));
      if (!node.textContent.trim() && node.title && !node.getAttribute('aria-label')) node.setAttribute('aria-label', node.title);
    });
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ------------------------------------------------------------------ dialogs (replace confirm / prompt)
  function openDialog({ title, message = '', confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false, input = null }) {
    return new Promise((resolve) => {
      const dialog = make('dialog', 'modal sheet');
      const form = make('form', 'sheet-card');
      form.method = 'dialog';
      const heading = make('h2', 'sheet-title', title);
      heading.id = `sheet-${Math.random().toString(36).slice(2, 8)}`;
      dialog.setAttribute('aria-labelledby', heading.id);
      form.appendChild(heading);
      if (message) form.appendChild(make('p', 'sheet-message', message));
      let field = null;
      if (input) {
        field = make(input.multiline ? 'textarea' : 'input', 'sheet-input');
        if (input.multiline) field.rows = 4;
        else field.type = input.type || 'text';
        field.value = input.value || '';
        field.placeholder = input.placeholder || '';
        field.maxLength = input.maxLength || 500;
        field.setAttribute('aria-label', input.label || title);
        if (input.readOnly) field.readOnly = true;
        form.appendChild(field);
      }
      const row = make('div', 'sheet-actions');
      const cancel = make('button', 'btn btn-secondary', cancelLabel);
      cancel.type = 'button';
      const ok = make('button', `btn ${danger ? 'btn-destructive' : 'btn-accent'}`, confirmLabel);
      ok.type = 'submit';
      row.append(cancel, ok);
      form.appendChild(row);
      dialog.appendChild(form);
      document.body.appendChild(dialog);

      const previous = document.activeElement;
      let result = input ? null : false;
      cancel.addEventListener('click', () => dialog.close());
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        result = input ? field.value : true;
        dialog.close();
      });
      dialog.addEventListener('mousedown', (e) => { if (e.target === dialog) dialog.close(); });
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (previous?.isConnected) previous.focus({ preventScroll: true });
        resolve(result);
      });
      dialog.showModal();
      if (field) field.select();
      else (danger ? cancel : ok).focus();
    });
  }
  const confirmDialog = (options) => openDialog(options);
  // Resolves to the typed text, or null when cancelled (same contract as window.prompt)
  const promptDialog = ({ value, placeholder, maxLength, type, label, readOnly, multiline, ...rest }) =>
    openDialog({ confirmLabel: 'Save', ...rest, input: { value, placeholder, maxLength, type, label, readOnly, multiline } });

  /**
   * A form in a dialog. fields: { name, label, type, value, options, required, maxLength }, or an array of them for one row.
   * onSave gets the values; if it throws, the message is shown and nothing typed is lost.
   */
  function formDialog({ title, fields, confirmLabel = 'Save', onSave }) {
    const dialog = make('dialog', 'modal sheet');
    const form = make('form', 'sheet-card sheet-form');
    form.method = 'dialog';
    const heading = make('h2', 'sheet-title', title);
    heading.id = `sheet-${Math.random().toString(36).slice(2, 8)}`;
    dialog.setAttribute('aria-labelledby', heading.id);
    form.appendChild(heading);
    const inputs = {};
    const build = (f) => {
      const box = make('label', 'sheet-field');
      box.appendChild(make('span', '', f.label));
      const input = make(f.type === 'select' || f.type === 'textarea' ? f.type : 'input');
      if (f.type === 'select') {
        for (const [value, text] of f.options) {
          const option = make('option', '', text);
          option.value = value;
          input.appendChild(option);
        }
      } else if (f.type === 'textarea') input.rows = 2;
      else input.type = f.type || 'text';
      input.value = f.value || '';
      input.required = Boolean(f.required);
      if (f.maxLength) input.maxLength = f.maxLength;
      if (f.placeholder) input.placeholder = f.placeholder;
      inputs[f.name] = input;
      box.appendChild(input);
      return box;
    };
    for (const f of fields.filter(Boolean)) {
      if (!Array.isArray(f)) { form.appendChild(build(f)); continue; }
      const row = make('div', 'sheet-fields');
      row.append(...f.filter(Boolean).map(build));
      form.appendChild(row);
    }
    const error = make('p', 'sheet-error');
    error.setAttribute('role', 'alert');
    const row = make('div', 'sheet-actions');
    const cancel = make('button', 'btn btn-secondary', 'Cancel');
    cancel.type = 'button';
    const ok = make('button', 'btn btn-accent', confirmLabel);
    ok.type = 'submit';
    row.append(cancel, ok);
    form.append(error, row);
    dialog.appendChild(form);
    document.body.appendChild(dialog);
    const previous = document.activeElement;
    cancel.addEventListener('click', () => dialog.close());
    form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'TEXTAREA' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      ok.disabled = true;
      error.textContent = '';
      try {
        await onSave(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()])));
        dialog.close();
      } catch (err) {
        error.textContent = err.message;
      }
      ok.disabled = false;
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    });
    dialog.showModal();
    const first = Object.values(inputs)[0];
    first.focus();
    first.select?.();
    return inputs;
  }

  // ------------------------------------------------------------------ toasts
  function toast(message, { actionLabel, onAction, duration = 3600 } = {}) {
    const box = document.getElementById('toast-container');
    if (!box) return { dismiss() {} };
    while (box.childElementCount >= 3) box.firstElementChild.remove();
    const node = make('div', 'toast');
    node.appendChild(make('span', 'toast-text', message));
    let timer = null;
    const dismiss = () => {
      clearTimeout(timer);
      if (node.classList.contains('leaving')) return;
      node.classList.add('leaving');
      setTimeout(() => node.remove(), 200);
    };
    if (actionLabel) {
      const action = make('button', 'toast-action', actionLabel);
      action.type = 'button';
      action.addEventListener('click', () => { onAction?.(); dismiss(); });
      node.appendChild(action);
    }
    box.appendChild(node);
    timer = setTimeout(dismiss, duration);
    return { dismiss };
  }

  // ------------------------------------------------------------------ popup menus
  let closeOpenMenu = null;
  // items: { label, icon, onSelect, danger, checked, disabled, keepOpen } or 'separator'
  function menu(anchor, items, { label = 'Menu' } = {}) {
    const wasOwn = closeOpenMenu?.anchor === anchor;
    closeOpenMenu?.();
    if (wasOwn) return;
    const box = make('div', 'pop-menu');
    box.setAttribute('role', 'menu');
    box.setAttribute('aria-label', label);
    for (const item of items) {
      if (!item) continue;
      if (item === 'separator') {
        const sep = make('div', 'pop-menu-sep');
        sep.setAttribute('role', 'separator');
        box.appendChild(sep);
        continue;
      }
      const btn = make('button', `pop-menu-item ${item.danger ? 'danger' : ''}`);
      btn.type = 'button';
      btn.disabled = Boolean(item.disabled);
      const isToggle = typeof item.checked === 'boolean';
      btn.setAttribute('role', isToggle ? 'menuitemcheckbox' : 'menuitem');
      if (isToggle) btn.setAttribute('aria-checked', String(item.checked));
      btn.appendChild(item.icon ? icon(item.icon, 17) : make('span', 'icon'));
      const text = make('span', 'pop-menu-label', item.label);
      if (item.note) text.appendChild(make('span', 'pop-menu-note', item.note));
      if (item.unread) btn.classList.add('unread');
      btn.appendChild(text);
      if (isToggle) {
        const tick = icon('check', 16);
        tick.classList.add('pop-menu-tick');
        btn.appendChild(tick);
      }
      btn.addEventListener('click', () => {
        if (item.keepOpen) {
          btn.setAttribute('aria-checked', String(btn.getAttribute('aria-checked') !== 'true'));
        } else {
          close();
        }
        item.onSelect?.();
      });
      box.appendChild(btn);
    }
    document.body.appendChild(box);
    anchor.setAttribute('aria-expanded', 'true');

    const a = anchor.getBoundingClientRect();
    const m = box.getBoundingClientRect();
    const left = Math.min(Math.max(8, a.right - m.width), window.innerWidth - m.width - 8);
    const below = a.bottom + 6 + m.height <= window.innerHeight - 8;
    box.style.left = `${left}px`;
    box.style.top = `${below ? a.bottom + 6 : Math.max(8, a.top - m.height - 6)}px`;
    box.classList.toggle('above', !below);

    const buttons = () => Array.from(box.querySelectorAll('button:not(:disabled)'));
    buttons()[0]?.focus({ preventScroll: true });
    const onKey = (e) => {
      const list = buttons();
      const at = list.indexOf(document.activeElement);
      const go = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
      if (go !== undefined) {
        e.preventDefault();
        list[(go + list.length) % list.length]?.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        anchor.focus({ preventScroll: true });
      } else if (e.key === 'Tab') close();
    };
    const onOutside = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) close(); };
    const onMove = (e) => { if (!box.contains(e.target)) close(); };
    function close() {
      box.remove();
      anchor.setAttribute('aria-expanded', 'false');
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onOutside, true);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
      if (closeOpenMenu === close) closeOpenMenu = null;
    }
    close.anchor = anchor;
    closeOpenMenu = close;
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
  }

  // ------------------------------------------------------------------ empty states
  function emptyState({ icon: iconName, title, hint, actionLabel, onAction, tag = 'div' }) {
    const box = make(tag, 'empty-state');
    if (iconName) {
      const badge = make('span', 'empty-icon');
      badge.appendChild(icon(iconName, 22));
      box.appendChild(badge);
    }
    box.appendChild(make('strong', '', title));
    if (hint) box.appendChild(make('span', '', hint));
    if (actionLabel) {
      const btn = make('button', 'btn btn-secondary btn-sm', actionLabel);
      btn.type = 'button';
      btn.addEventListener('click', onAction);
      box.appendChild(btn);
    }
    return box;
  }

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  window.CGUI = { icon, hydrateIcons, confirm: confirmDialog, prompt: promptDialog, form: formDialog, toast, menu, emptyState, applyThemeAttributes, systemDark, isMac, THEMES };
  document.addEventListener('DOMContentLoaded', () => hydrateIcons());
})();
