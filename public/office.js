// Shared Docs (Word-style) & Slides (PowerPoint-style) editors, plus Cloud links.
(() => {
  const CG = window.CG;
  if (!CG) return;
  const { api, el, $, $$, showToast } = CG;

  const PROVIDER_ICON = {
    'google-drive': 'GD',
    'google-meet': 'GM',
    onedrive: 'OD',
    dropbox: 'DB',
    icloud: 'iC',
    box: 'BX',
    figma: 'FG',
    web: 'URL',
  };
  const PROVIDER_NAME = {
    'google-drive': 'Google Drive',
    'google-meet': 'Google Meet',
    onedrive: 'OneDrive',
    dropbox: 'Dropbox',
    icloud: 'iCloud',
    box: 'Box',
    figma: 'Figma',
    web: 'Web link',
  };

  // ------------------------------------------------------------------ file list widget
  function renderFileList() {
    const list = $('#office-file-list');
    if (!list) return;
    const files = (CG.state.files || []).filter((f) => f.projectId === CG.activeProjectId);
    $('#badge-files').textContent = String(files.length);
    list.innerHTML = '';
    if (!files.length) {
      list.appendChild(CGUI.emptyState({ tag: 'li', icon: 'doc', title: 'Write together', hint: 'Create a doc or deck and edit it with your team, live.' }));
      return;
    }
    for (const f of files) {
      const editors = Array.from(presence.values()).filter((p) => p.fileId === f.id && p.userId !== CG.activeUserId);
      list.appendChild(
        el('li', {
          class: `office-file kind-${f.kind}`,
          role: 'button',
          tabindex: '0',
          onclick: () => openFile(f.id),
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFile(f.id); } },
        }, [
          el('span', { class: 'office-file-icon', icon: f.kind === 'deck' ? 'slides' : 'doc' }),
          el('div', { class: 'office-file-meta' }, [
            el('strong', { text: f.title }),
            el('span', {
              class: 'muted-text',
              text: `${f.kind === 'deck' ? `${f.slideCount || 0} ${f.slideCount === 1 ? 'slide' : 'slides'}` : `${f.wordCount || 0} ${f.wordCount === 1 ? 'word' : 'words'}`} · edited by ${CG.getUser(f.updatedBy).name} ${CG.formatRelativeTime(f.updatedAt)}`,
            }),
          ]),
          editors.length
            ? el('span', { class: 'office-live', title: 'Editing now' }, editors.slice(0, 3).map((p) => avatar(p.userId, 'xs')))
            : null,
        ])
      );
    }
  }

  function avatar(userId, size = '') {
    const u = CG.getUser(userId);
    return el('span', { class: `mini-avatar ${size} ${u.isAgent ? 'is-agent' : ''}`, style: `background:${u.color}`, title: u.name, text: u.isAgent ? 'AI' : u.name.slice(0, 2).toUpperCase() });
  }

  async function createFile(kind) {
    try {
      const title = await CGUI.prompt({ title: kind === 'deck' ? 'New slide deck' : 'New document', value: kind === 'deck' ? 'Untitled deck' : 'Untitled document', label: 'Name', maxLength: 140, confirmLabel: 'Create' });
      if (title === null) return;
      const { file } = await api('/api/files', { method: 'POST', body: JSON.stringify({ kind, title, projectId: CG.activeProjectId }) });
      openFile(file.id);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function importOffice(file) {
    if (!file) return;
    if (!/\.(docx|pptx)$/i.test(file.name)) {
      showToast('Pick a .docx (Word) or .pptx (PowerPoint) file');
      return;
    }
    try {
      showToast(`Importing ${file.name}…`);
      const res = await CG.reach('/api/files/import', {
        method: 'POST',
        headers: CG.uploadHeaders({ 'X-File-Name': encodeURIComponent(file.name), 'X-Project-Id': CG.activeProjectId, 'Content-Type': 'application/octet-stream' }),
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Import failed');
      openFile(data.file.id);
    } catch (err) {
      showToast(err.message);
    }
  }

  // ------------------------------------------------------------------ editor shell
  let current = null; // full file being edited
  let saveTimer = null;
  let dirty = false;
  let saving = false;
  let pendingRemote = null;
  const presence = new Map(); // clientId -> { userId, fileId, slideId, ts }
  let presenceTimer = null;

  function setSaveState(text) {
    $('#editor-save-state').textContent = text;
  }

  async function openFile(fileId) {
    try {
      const { file } = await api(`/api/files/${fileId}`, { method: 'GET' });
      current = file;
      dirty = false;
      pendingRemote = null;
      $('#editor-overlay').classList.remove('hidden');
      document.body.classList.add('editor-open');
      $('#editor-conflict').classList.add('hidden');
      $('#editor-title').value = file.title;
      $('#editor-kind').textContent = file.kind === 'deck' ? 'SLIDES' : 'DOC';
      $('#editor-kind').className = `editor-kind kind-${file.kind}`;
      $('#editor-export-btn').href = `/api/files/${file.id}/export?workspaceId=${encodeURIComponent(CG.activeWorkspaceId)}`;
      $('#editor-export-btn').textContent = file.kind === 'deck' ? 'Download .pptx' : 'Download .docx';
      $('#editor-present-btn').classList.toggle('hidden', file.kind !== 'deck');
      $('#doc-editor').classList.toggle('hidden', file.kind !== 'doc');
      $('#deck-editor').classList.toggle('hidden', file.kind !== 'deck');
      renderAgentSelect();
      if (file.kind === 'doc') loadDoc();
      else {
        slideIndex = 0;
        renderDeck();
      }
      $('#editor-delete-btn').classList.toggle('hidden', !CG.canManage(file));
      setSaveState('Saved');
      sendPresence();
      clearInterval(presenceTimer);
      presenceTimer = setInterval(sendPresence, 8000);
      renderPeople();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function closeEditor() {
    if (!current) return;
    await flushSave();
    while (saving) await new Promise((r) => setTimeout(r, 50));
    if (dirty && !pendingRemote) await flushSave();
    if (!current) return;
    if (pendingRemote) {
      showToast('Choose which version to keep first');
      return;
    }
    if (dirty && !(await CGUI.confirm({ title: 'Close without saving?', message: 'Your latest changes couldn’t be saved and will be lost.', confirmLabel: 'Close anyway', cancelLabel: 'Keep editing', danger: true }))) return;
    dirty = false;
    dirtySlides.clear();
    clearTimeout(saveTimer);
    const fileId = current.id;
    current = null;
    clearInterval(presenceTimer);
    $('#editor-overlay').classList.add('hidden');
    document.body.classList.remove('editor-open');
    api('/api/files/presence', { method: 'POST', body: JSON.stringify({ fileId, clientId: CG.clientId, leaving: true }) }).catch(() => {});
  }

  function sendPresence() {
    if (!current) return;
    api('/api/files/presence', {
      method: 'POST',
      body: JSON.stringify({ fileId: current.id, clientId: CG.clientId, slideId: current.kind === 'deck' ? current.slides[slideIndex]?.id : '' }),
    }).catch(() => {});
  }

  function renderPeople() {
    const box = $('#editor-people');
    if (!box || !current) return;
    box.innerHTML = '';
    const seen = new Set();
    for (const p of presence.values()) {
      if (p.fileId !== current.id || seen.has(p.userId) || Date.now() - p.ts > 20000) continue;
      seen.add(p.userId);
      box.appendChild(avatar(p.userId, 'sm'));
    }
    if (!seen.has(CG.activeUserId)) box.prepend(avatar(CG.activeUserId, 'sm'));
    if (current.kind === 'deck') {
      const slideId = current.slides[slideIndex]?.id;
      const others = Array.from(presence.values()).filter((p) => p.fileId === current.id && p.slideId === slideId && p.userId !== CG.activeUserId && Date.now() - p.ts < 20000);
      $('#slide-editing-by').textContent = others.length ? `Also on this slide: ${[...new Set(others.map((o) => CG.getUser(o.userId).name))].join(', ')}` : '';
    }
  }

  function renderAgentSelect() {
    const sel = $('#editor-agent-select');
    const agents = CG.state.users.filter((u) => u.isAgent);
    sel.innerHTML = '';
    if (!agents.length) sel.appendChild(el('option', { value: '', text: 'No agents yet' }));
    for (const a of agents) sel.appendChild(el('option', { value: a.id, text: `${a.name} (${a.agent?.specialty || 'agent'})` }));
    $('#editor-agent-btn').disabled = !agents.length;
    for (const control of [sel, $('#editor-agent-btn')]) control.classList.toggle('hidden', !agents.length);
  }

  function scheduleSave(delay = 700) {
    dirty = true;
    setSaveState('Editing…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => flushSave(), delay);
  }

  let keepPrevious = false; // ask the server to keep their version in the history when I save over it

  function showConflict(file) {
    pendingRemote = file;
    const who = file.updatedBy === CG.activeUserId ? 'You changed this document in another window' : `${CG.getUser(file.updatedBy).name} changed this document`;
    $('#editor-conflict-text').textContent = `${who} while you were typing here. Yours isn’t saved yet.`;
    $('#editor-conflict').classList.remove('hidden');
    setSaveState('Not saved');
  }

  function hideConflict() {
    pendingRemote = null;
    $('#editor-conflict').classList.add('hidden');
  }

  async function flushSave() {
    clearTimeout(saveTimer);
    if (!current || !dirty || saving || pendingRemote) return; // with a clash open, wait for the person to choose
    saving = true;
    let lost = false;
    setSaveState('Saving…');
    try {
      if (current.kind === 'doc') {
        const html = $('#doc-page').innerHTML;
        const { file } = await api(`/api/files/${current.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ html, title: $('#editor-title').value, baseVersion: current.version, keepPrevious, clientId: CG.clientId }),
        });
        keepPrevious = false;
        if (current && current.id === file.id) {
          current.version = file.version;
          if ($('#doc-page').innerHTML === html) dirty = false;
          if (pendingRemote && pendingRemote.version <= current.version) hideConflict();
          else if (pendingRemote && !dirty) applyRemoteDoc(pendingRemote);
        }
      } else {
        await saveDirtySlides();
        dirty = dirtySlides.size > 0;
      }
      setSaveState(dirty ? 'Editing…' : 'Saved');
    } catch (err) {
      lost = Boolean(err.offline);
      setSaveState(lost ? 'Not saved yet. Keep this open: it saves when you’re back online' : 'Not saved');
      if (lost) return; // finally tries again
      if (err.data?.conflict) showConflict(err.data.file);
      else showToast(err.message);
    } finally {
      saving = false;
      if (lost) saveTimer = setTimeout(() => flushSave(), 4000);
      else if (dirty && !pendingRemote) scheduleSave(1200);
    }
  }

  // ------------------------------------------------------------------ live updates from others
  CG.on('sse:file_update', ({ file, updatedBy, clientId }) => {
    if (!current || file.id !== current.id) return;
    if (clientId && clientId === CG.clientId) return; // echo of my own save
    if (file.version <= (pendingRemote || current).version) return; // already have this one, or a newer one
    if (current.kind === 'doc') {
      if (dirty) {
        showConflict(file);
        return;
      }
      applyRemoteDoc(file);
    } else {
      applyRemoteDeck(file);
    }
    flash(`${CG.getUser(updatedBy).name} made a change`);
  });

  CG.on('sse:file_presence', (p) => {
    if (p.leaving) presence.delete(p.clientId);
    else if (p.clientId !== CG.clientId) presence.set(p.clientId, p);
    renderPeople();
    renderFileList();
  });

  function flash(text) {
    const st = $('#editor-save-state');
    st.textContent = text;
    st.classList.add('flash');
    setTimeout(() => {
      st.classList.remove('flash');
      if (!dirty) setSaveState('Saved');
    }, 1800);
  }

  // ------------------------------------------------------------------ document editor
  function loadDoc() {
    const page = $('#doc-page');
    page.innerHTML = current.html || '<p><br></p>';
    updateWordCount();
    page.focus();
  }

  function caretOffset(root) {
    const sel = window.getSelection();
    if (!sel.rangeCount || !root.contains(sel.anchorNode)) return -1;
    const range = sel.getRangeAt(0).cloneRange();
    range.selectNodeContents(root);
    range.setEnd(sel.anchorNode, sel.anchorOffset);
    return range.toString().length;
  }

  function restoreCaret(root, offset) {
    if (offset < 0) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let left = offset;
    let node;
    while ((node = walker.nextNode())) {
      if (left <= node.length) {
        const r = document.createRange();
        r.setStart(node, left);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        return;
      }
      left -= node.length;
    }
  }

  // ------------------------------------------------------------------ history
  let historyPick = null;

  function bindHistory() {
    const modal = $('#history-modal');
    const when = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

    const pick = async (version, row) => {
      try {
        const { version: full } = await api(`/api/files/${current.id}/versions/${version.id}`, { method: 'GET' });
        historyPick = full;
        $$('#history-list button').forEach((b) => b.setAttribute('aria-pressed', String(b === row)));
        const box = $('#history-preview');
        box.replaceChildren();
        if (full.html !== undefined) box.appendChild(Object.assign(el('div', { class: 'doc-page history-doc' }), { innerHTML: full.html }));
        else for (const s of full.slides) box.appendChild(el('div', { class: 'thumb-frame' }, [buildSlide(s)]));
        box.scrollTop = 0;
        $('#history-restore-btn').disabled = false;
      } catch (err) {
        showToast(err.message);
      }
    };

    $('#editor-history-btn').addEventListener('click', async () => {
      await flushSave();
      try {
        const { versions } = await api(`/api/files/${current.id}/versions`, { method: 'GET' });
        historyPick = null;
        $('#history-restore-btn').disabled = true;
        $('#history-restore-btn').classList.toggle('hidden', !versions.length);
        $('#history-preview').replaceChildren();
        $('#history-preview').classList.toggle('hidden', !versions.length);
        $('#history-list').replaceChildren(
          ...(versions.length
            ? versions.map((v) =>
                el('li', {}, [
                  el('button', { type: 'button', 'aria-pressed': 'false', onclick: (e) => pick(v, e.currentTarget) }, [
                    el('strong', { text: when(v.updatedAt) }),
                    el('span', { class: 'muted-text', text: CG.getUser(v.updatedBy).name }),
                  ]),
                ])
              )
            : [CGUI.emptyState({ icon: 'doc', title: 'No earlier versions yet', hint: 'They’re kept as you and your team make changes.', tag: 'li' })])
        );
        modal.showModal();
        $('#history-list button')?.click();
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#close-history-modal').addEventListener('click', () => modal.close());
    $('#history-restore-btn').addEventListener('click', async () => {
      if (!historyPick) return;
      if (dirty) {
        showToast('Save your latest changes first');
        return;
      }
      try {
        const { file } = await api(`/api/files/${current.id}/versions/${historyPick.id}/restore`, { method: 'POST' });
        modal.close();
        if (current.kind === 'doc') applyRemoteDoc(file);
        else applyRemoteDeck(file);
        showToast('Earlier version restored. The one it replaced is in History.');
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function applyRemoteDoc(file) {
    const page = $('#doc-page');
    const offset = caretOffset(page);
    current.html = file.html;
    current.version = file.version;
    current.title = file.title;
    if (document.activeElement !== $('#editor-title')) $('#editor-title').value = file.title;
    page.innerHTML = file.html;
    restoreCaret(page, offset);
    updateWordCount();
    hideConflict();
  }

  function updateWordCount() {
    const text = $('#doc-page').innerText || '';
    const words = text.split(/\s+/).filter(Boolean).length;
    $('#doc-status').textContent = `${words} words · ${text.length} characters`;
  }

  async function uploadImage(file) {
    const dataBase64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error('Could not read image'));
      r.readAsDataURL(file);
    });
    const { image } = await api('/api/images', {
      method: 'POST',
      body: JSON.stringify({ projectId: CG.activeProjectId, filename: file.name, mimeType: file.type, dataBase64, caption: file.name }),
    });
    return image.url;
  }

  function bindDocToolbar() {
    const page = $('#doc-page');
    const exec = (cmd, value = null) => {
      page.focus();
      document.execCommand(cmd, false, value);
      scheduleSave();
    };
    $$('#doc-toolbar [data-cmd]').forEach((ctrl) => {
      const cmd = ctrl.dataset.cmd;
      if (ctrl.tagName === 'SELECT') {
        ctrl.addEventListener('change', () => {
          exec('formatBlock', `<${ctrl.value}>`);
          ctrl.value = 'p';
        });
      } else if (ctrl.type === 'color') {
        ctrl.addEventListener('input', () => exec(cmd, ctrl.value));
      } else {
        ctrl.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text selection
        ctrl.addEventListener('click', async () => {
          if (cmd === 'createLink') {
            // The dialog takes focus, so remember what was selected in the document
            const selection = window.getSelection();
            const range = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
            const url = await CGUI.prompt({ title: 'Add a link', value: 'https://', label: 'Address', confirmLabel: 'Add link', maxLength: 2000 });
            if (!url || url === 'https://') return;
            if (!/^https?:\/\//i.test(url)) {
              showToast('Links need to start with https://');
              return;
            }
            if (range) {
              $('#doc-page').focus();
              selection.removeAllRanges();
              selection.addRange(range);
            }
            exec('createLink', url);
          } else if (cmd === 'insertImage') {
            $('#doc-image-input').click();
          } else if (cmd === 'insertTable') {
            exec('insertHTML', '<table><thead><tr><th>Heading</th><th>Heading</th><th>Heading</th></tr></thead><tbody><tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr><tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr></tbody></table><p><br></p>');
          } else {
            exec(cmd);
          }
        });
      }
    });
    $('#doc-image-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const url = await uploadImage(file);
        exec('insertImage', url);
      } catch (err) {
        showToast(err.message);
      }
    });
    page.addEventListener('input', () => {
      updateWordCount();
      scheduleSave();
    });
    page.addEventListener('drop', async (e) => {
      const img = Array.from(e.dataTransfer?.files || []).find((f) => /^image\//.test(f.type));
      if (!img) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        const url = await uploadImage(img);
        exec('insertImage', url);
      } catch (err) {
        showToast(err.message);
      }
    });
    page.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        flushSave();
      }
    });
  }

  // ------------------------------------------------------------------ slide deck editor
  let slideIndex = 0;
  const dirtySlides = new Map(); // slideId -> patch
  const slideTimers = new Map();

  function bulletsHtml(text) {
    const lines = String(text || '').split('\n').filter((l) => l.trim());
    return lines;
  }

  /** Builds a slide's visual. With `editable`, text areas become contenteditable and report edits. */
  function buildSlide(slide, { editable = false, onEdit } = {}) {
    const root = el('div', { class: `slide layout-${slide.layout}`, style: `background:${slide.bg};color:${slide.color};--accent:${slide.accent}` });
    const field = (name, cls, placeholder, multiline) => {
      const node = el('div', { class: `slide-field ${cls}`, 'data-field': name, 'data-placeholder': placeholder });
      if (multiline && slide.layout !== 'title' && slide.layout !== 'quote' && !editable) {
        const ul = el('ul');
        for (const line of bulletsHtml(slide[name])) ul.appendChild(el('li', { text: line.replace(/^[-*•]\s*/, '') }));
        node.appendChild(ul);
      } else {
        node.innerText = slide[name] || '';
      }
      if (editable) {
        node.contentEditable = 'true';
        node.spellcheck = true;
        node.addEventListener('input', () => onEdit(name, node.innerText.replace(/\n{3,}/g, '\n\n')));
        node.addEventListener('paste', (e) => {
          e.preventDefault();
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
        });
      }
      return node;
    };
    if (slide.layout === 'title') {
      root.append(field('title', 'title-big', 'Presentation title'), el('div', { class: 'slide-accent-bar' }), field('body', 'subtitle', 'Subtitle'));
      if (slide.imageUrl) root.appendChild(el('img', { class: 'slide-logo', src: slide.imageUrl, alt: '' }));
    } else if (slide.layout === 'quote') {
      root.append(field('body', 'quote-text', 'A memorable quote…'), field('title', 'quote-by', 'Who said it'));
    } else {
      root.append(field('title', 'slide-title', 'Slide title'), el('div', { class: 'slide-accent-bar small' }));
      const body = el('div', { class: 'slide-body' });
      body.appendChild(field('body', 'bullets', 'One point per line', true));
      if (slide.layout === 'two') body.appendChild(field('body2', 'bullets', 'Second column', true));
      if ((slide.layout === 'image' || slide.layout === 'content') && slide.imageUrl) {
        body.appendChild(el('div', { class: 'slide-image' }, [el('img', { src: slide.imageUrl, alt: '' })]));
      } else if (slide.layout === 'image') {
        body.appendChild(el('div', { class: 'slide-image empty', text: editable ? 'Add image' : '' }));
      }
      root.appendChild(body);
    }
    return root;
  }

  function currentSlide() {
    return current?.slides?.[slideIndex];
  }

  function renderDeck() {
    if (!current) return;
    slideIndex = Math.max(0, Math.min(slideIndex, current.slides.length - 1));
    const thumbs = $('#deck-thumbs');
    thumbs.innerHTML = '';
    current.slides.forEach((s, i) => {
      const editingHere = Array.from(presence.values()).some((p) => p.fileId === current.id && p.slideId === s.id && p.userId !== CG.activeUserId && Date.now() - p.ts < 20000);
      const li = el('li', { class: `deck-thumb ${i === slideIndex ? 'active' : ''} ${editingHere ? 'others-here' : ''}`, onclick: () => selectSlide(i) }, [
        el('span', { class: 'thumb-num', text: String(i + 1) }),
        el('div', { class: 'thumb-frame' }, [buildSlide(s)]),
      ]);
      thumbs.appendChild(li);
    });
    renderStage();
  }

  function renderStage() {
    const slide = currentSlide();
    if (!slide) return;
    const canvas = $('#slide-canvas');
    canvas.innerHTML = '';
    canvas.appendChild(buildSlide(slide, { editable: true, onEdit: (field, value) => editSlide({ [field]: value }, { rerenderStage: false }) }));
    $('#slide-layout').value = slide.layout;
    $('#slide-bg').value = slide.bg;
    $('#slide-color').value = slide.color;
    $('#slide-accent').value = slide.accent;
    if (document.activeElement !== $('#slide-notes')) $('#slide-notes').value = slide.notes || '';
    $('#slide-image-remove-btn').classList.toggle('hidden', !slide.imageUrl);
    renderPeople();
  }

  function selectSlide(i) {
    slideIndex = i;
    renderDeck();
    sendPresence();
  }

  function editSlide(patch, { rerenderStage = true } = {}) {
    const slide = currentSlide();
    if (!slide) return;
    Object.assign(slide, patch);
    dirtySlides.set(slide.id, { ...(dirtySlides.get(slide.id) || {}), ...patch });
    // refresh only this thumbnail
    const thumb = $$('#deck-thumbs .thumb-frame')[slideIndex];
    if (thumb) {
      thumb.innerHTML = '';
      thumb.appendChild(buildSlide(slide));
    }
    if (rerenderStage) renderStage();
    scheduleSave(600);
  }

  async function saveDirtySlides() {
    for (const [slideId, patch] of Array.from(dirtySlides.entries())) {
      dirtySlides.delete(slideId);
      try {
        const { file } = await api(`/api/files/${current.id}/slides/${slideId}`, { method: 'PUT', body: JSON.stringify(patch) });
        current.version = file.version;
      } catch (err) {
        dirtySlides.set(slideId, { ...patch, ...(dirtySlides.get(slideId) || {}) });
        throw err;
      }
    }
    if ($('#editor-title').value !== current.title) {
      const { file } = await api(`/api/files/${current.id}`, { method: 'PATCH', body: JSON.stringify({ title: $('#editor-title').value, clientId: CG.clientId }) });
      current.title = file.title;
      current.version = file.version;
    }
  }

  function applyRemoteDeck(file) {
    const activeId = currentSlide()?.id;
    // Keep my unsaved edits on top of their version
    current.slides = file.slides.map((s) => (dirtySlides.has(s.id) ? { ...s, ...dirtySlides.get(s.id) } : s));
    current.version = file.version;
    current.title = file.title;
    if (document.activeElement !== $('#editor-title')) $('#editor-title').value = file.title;
    const idx = current.slides.findIndex((s) => s.id === activeId);
    slideIndex = idx >= 0 ? idx : Math.min(slideIndex, current.slides.length - 1);
    const editingStage = $('#slide-canvas').contains(document.activeElement) || document.activeElement === $('#slide-notes');
    if (editingStage && idx >= 0) {
      // Don't yank the text I'm typing in; just refresh the thumbnails
      const stageSlide = slideIndex;
      const thumbs = $('#deck-thumbs');
      thumbs.innerHTML = '';
      current.slides.forEach((s, i) => {
        thumbs.appendChild(
          el('li', { class: `deck-thumb ${i === stageSlide ? 'active' : ''}`, onclick: () => selectSlide(i) }, [
            el('span', { class: 'thumb-num', text: String(i + 1) }),
            el('div', { class: 'thumb-frame' }, [buildSlide(s)]),
          ])
        );
      });
    } else {
      renderDeck();
    }
  }

  async function addSlide(data = {}) {
    await flushSave();
    const after = currentSlide();
    const base = { layout: 'content', title: '', body: '', bg: after?.bg === '#1f2937' ? '#ffffff' : after?.bg || '#ffffff', color: after?.bg === '#1f2937' ? '#1f2937' : after?.color || '#1f2937', accent: after?.accent || current.theme || '#f39c12' };
    try {
      const { file, slide } = await api(`/api/files/${current.id}/slides`, { method: 'POST', body: JSON.stringify({ ...base, ...data, afterId: after?.id }) });
      current.slides = file.slides;
      current.version = file.version;
      slideIndex = current.slides.findIndex((s) => s.id === slide.id);
      renderDeck();
      $('#slide-canvas .slide-field')?.focus();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function moveSlide(delta) {
    const to = slideIndex + delta;
    if (to < 0 || to >= current.slides.length) return;
    await flushSave();
    const order = current.slides.map((s) => s.id);
    [order[slideIndex], order[to]] = [order[to], order[slideIndex]];
    try {
      const { file } = await api(`/api/files/${current.id}/slides/reorder`, { method: 'POST', body: JSON.stringify({ order }) });
      current.slides = file.slides;
      slideIndex = to;
      renderDeck();
    } catch (err) {
      showToast(err.message);
    }
  }

  function bindDeckEditor() {
    $('#deck-add-slide-btn').addEventListener('click', () => addSlide());
    $('#slide-layout').addEventListener('change', (e) => editSlide({ layout: e.target.value }));
    $('#slide-bg').addEventListener('input', (e) => editSlide({ bg: e.target.value }));
    $('#slide-color').addEventListener('input', (e) => editSlide({ color: e.target.value }));
    $('#slide-accent').addEventListener('input', (e) => editSlide({ accent: e.target.value }));
    $('#slide-notes').addEventListener('input', (e) => editSlide({ notes: e.target.value }, { rerenderStage: false }));
    $('#slide-up-btn').addEventListener('click', () => moveSlide(-1));
    $('#slide-down-btn').addEventListener('click', () => moveSlide(1));
    $('#slide-dup-btn').addEventListener('click', () => {
      const { id, updatedAt, updatedBy, ...copy } = currentSlide();
      addSlide(copy);
    });
    $('#slide-delete-btn').addEventListener('click', async () => {
      if (current.slides.length <= 1) {
        showToast('A deck needs at least one slide');
        return;
      }
      if (!(await CGUI.confirm({ title: 'Delete this slide?', message: 'It’s removed for everyone.', confirmLabel: 'Delete slide', danger: true }))) return;
      try {
        const slideId = currentSlide().id;
        dirtySlides.delete(slideId);
        const { file } = await api(`/api/files/${current.id}/slides/${slideId}`, { method: 'DELETE' });
        current.slides = file.slides;
        slideIndex = Math.max(0, slideIndex - 1);
        renderDeck();
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#slide-image-btn').addEventListener('click', () => $('#slide-image-input').click());
    $('#slide-image-remove-btn').addEventListener('click', () => editSlide({ imageUrl: '' }));
    $('#slide-image-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const url = await uploadImage(file);
        const patch = { imageUrl: url };
        if (currentSlide().layout === 'content') patch.layout = 'image';
        editSlide(patch);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  // ------------------------------------------------------------------ present mode
  let presentIndex = 0;
  function renderPresent() {
    const box = $('#present-slide');
    box.innerHTML = '';
    const slide = current.slides[presentIndex];
    box.appendChild(buildSlide(slide));
    box.firstChild.classList.add('anim-slide-in');
    $('#present-count').textContent = `${presentIndex + 1} / ${current.slides.length}`;
  }
  function startPresent() {
    if (!current || current.kind !== 'deck') return;
    flushSave();
    presentIndex = slideIndex;
    $('#present-overlay').classList.remove('hidden');
    $('#present-overlay').focus();
    renderPresent();
    document.documentElement.requestFullscreen?.().catch(() => {});
  }
  function stopPresent() {
    $('#present-overlay').classList.add('hidden');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  function stepPresent(d) {
    presentIndex = Math.max(0, Math.min(current.slides.length - 1, presentIndex + d));
    renderPresent();
  }

  // ------------------------------------------------------------------ cloud links (Media pool tab)
  function renderLinks() {
    const list = $('#links-list');
    if (!list) return;
    const links = (CG.state.links || []).filter((l) => l.projectId === CG.activeProjectId);
    $('#badge-links').textContent = String(links.length);
    list.innerHTML = '';
    if (!links.length) {
      list.appendChild(CGUI.emptyState({ tag: 'li', icon: 'link', title: 'No links yet', hint: 'Share a Drive, OneDrive, Dropbox or web link.' }));
      return;
    }
    for (const link of links) {
      list.appendChild(
        el('li', { class: 'doc-row' }, [
          el('span', { class: `doc-badge provider-${link.provider}`, title: PROVIDER_NAME[link.provider], text: PROVIDER_ICON[link.provider] || 'URL' }),
          el('div', { class: 'doc-meta' }, [
            el('strong', { text: link.title }),
            el('span', { class: 'muted-text', text: `${PROVIDER_NAME[link.provider] || 'Link'} · ${CG.getUser(link.createdBy).name}` }),
          ]),
          link.embedUrl ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Preview', onclick: () => openEmbed(link) }) : null,
          el('a', { href: link.url, target: '_blank', rel: 'noopener noreferrer', class: 'btn btn-ghost btn-sm', text: 'Open' }),
          el('button', {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            icon: 'close',
            title: 'Delete',
            onclick: () => CG.deleteWithUndo(link.id, `/api/links/${link.id}`, 'Link deleted'),
          }),
        ])
      );
    }
  }

  function openEmbed(link) {
    let dlg = $('#embed-modal');
    if (!dlg) {
      dlg = el('dialog', { id: 'embed-modal', class: 'modal embed-modal' }, [
        el('div', { class: 'modal-card embed-card' }, [
          el('div', { class: 'card-header' }, [el('strong', { id: 'embed-title' }), el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '✕', onclick: () => dlg.close() })]),
          el('iframe', { id: 'embed-frame', title: 'Preview', referrerpolicy: 'no-referrer', sandbox: 'allow-scripts allow-same-origin allow-popups allow-forms' }),
          el('p', { class: 'muted-text', text: 'Preview unavailable if private; use Open.' }),
        ]),
      ]);
      document.body.appendChild(dlg);
      dlg.addEventListener('close', () => ($('#embed-frame').src = 'about:blank'));
    }
    $('#embed-title').textContent = link.title;
    $('#embed-frame').src = link.embedUrl;
    dlg.showModal();
  }

  // ------------------------------------------------------------------ wiring
  CG.on('ready', () => {
    $('#new-doc-btn').addEventListener('click', () => createFile('doc'));
    $('#new-deck-btn').addEventListener('click', () => createFile('deck'));
    $('#import-office-btn').addEventListener('click', () => $('#import-office-input').click());
    $('#import-office-input').addEventListener('change', (e) => {
      importOffice(e.target.files?.[0]);
      e.target.value = '';
    });
    $('#editor-close-btn').addEventListener('click', closeEditor);
    $('#editor-title').addEventListener('input', () => scheduleSave(900));
    $('#editor-present-btn').addEventListener('click', startPresent);
    $('#editor-delete-btn').addEventListener('click', async () => {
      if (!current || !(await CGUI.confirm({ title: `Delete “${current.title}”?`, message: 'It’s removed for everyone. This can’t be undone.', confirmLabel: 'Delete', danger: true }))) return;
      try {
        await api(`/api/files/${current.id}`, { method: 'DELETE' });
        dirty = false;
        hideConflict();
        dirtySlides.clear();
        await closeEditor();
      } catch (err) {
        showToast(err.message);
      }
    });
    $('#editor-export-btn').addEventListener('click', () => flushSave());
    $('#editor-agent-btn').addEventListener('click', async () => {
      const agentId = $('#editor-agent-select').value;
      if (!agentId || !current) return;
      await flushSave();
      try {
        const btn = $('#editor-agent-btn');
        btn.disabled = true;
        btn.textContent = 'Working…';
        const result = await api(`/api/agents/${agentId}/edit`, { method: 'POST', body: JSON.stringify({ fileId: current.id }) });
        if (current.kind === 'doc') applyRemoteDoc(result.file);
        else {
          current.slides = result.file.slides;
          current.version = result.file.version;
          slideIndex = current.slides.findIndex((s) => s.id === result.slide?.id);
          renderDeck();
        }
        showToast(`${CG.getUser(agentId).name} added to "${current.title}"`);
      } catch (err) {
        showToast(err.message);
      } finally {
        $('#editor-agent-btn').disabled = false;
        $('#editor-agent-btn').textContent = 'Ask agent';
      }
    });
    $('#editor-take-theirs').addEventListener('click', () => {
      if (pendingRemote) {
        dirty = false;
        clearTimeout(saveTimer);
        applyRemoteDoc(pendingRemote);
        setSaveState('Saved');
      }
    });
    $('#editor-keep-mine').addEventListener('click', () => {
      if (!pendingRemote) return;
      current.version = pendingRemote.version;
      keepPrevious = true;
      hideConflict();
      scheduleSave(50);
      showToast('Using yours. Theirs is kept in History.');
    });
    $('#editor-keep-both').addEventListener('click', async () => {
      if (!pendingRemote) return;
      const btn = $('#editor-keep-both');
      btn.disabled = true;
      try {
        const title = `${$('#editor-title').value.slice(0, 125)} (my copy)`;
        await api('/api/files', { method: 'POST', body: JSON.stringify({ kind: 'doc', title, html: $('#doc-page').innerHTML, projectId: current.projectId }) });
        dirty = false;
        clearTimeout(saveTimer);
        applyRemoteDoc(pendingRemote);
        setSaveState('Saved');
        showToast(`Yours is saved as “${title}”`);
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
    bindHistory();
    bindDocToolbar();
    bindDeckEditor();
    $('#present-prev').addEventListener('click', () => stepPresent(-1));
    $('#present-next').addEventListener('click', () => stepPresent(1));
    $('#present-exit').addEventListener('click', stopPresent);
    $('#present-slide').addEventListener('click', () => stepPresent(1));
    $('#present-overlay').addEventListener('keydown', (e) => {
      if (['ArrowRight', 'PageDown', ' ', 'Enter'].includes(e.key)) stepPresent(1);
      else if (['ArrowLeft', 'PageUp', 'Backspace'].includes(e.key)) stepPresent(-1);
      else if (e.key === 'Escape') stopPresent();
    });
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && !$('#present-overlay').classList.contains('hidden')) stopPresent();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && current && $('#present-overlay').classList.contains('hidden') && !document.querySelector('dialog[open]')) closeEditor();
    });
    window.addEventListener('beforeunload', (e) => {
      if (!current || !dirty) return;
      flushSave();
      e.preventDefault(); // the browser asks before throwing away unsaved text
    });
    $('#link-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/links', {
          method: 'POST',
          body: JSON.stringify({ url: $('#link-url').value.trim(), title: $('#link-title').value.trim(), projectId: CG.activeProjectId }),
        });
        $('#link-url').value = '';
        $('#link-title').value = '';
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  CG.on('render', () => {
    renderFileList();
    renderLinks();
    if (current) {
      const meta = (CG.state.files || []).find((f) => f.id === current.id);
      if (!meta) {
        showToast('This file was deleted');
        dirty = false;
        dirtySlides.clear();
        closeEditor();
      } else renderAgentSelect();
    }
  });
  CG.on('open-file', (id) => openFile(id));
  CG.on('import-office', (file) => importOffice(file));
})();
