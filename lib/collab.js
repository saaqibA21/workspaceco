// Phase 3 data: editable docs & slide decks, cloud links, work submissions,
// meeting history and AI agent members. Added onto WorkspaceStore.prototype.
const crypto = require('node:crypto');
const { sanitizeDocHtml, stripTags } = require('./sanitize');

function nowIso() {
  return new Date().toISOString();
}
function makeId(prefix) {
  return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
}
function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}
const HEX = /^#[0-9a-fA-F]{6}$/;
const MAX_DOC_HTML = 600 * 1024;
const MAX_SLIDES = 120;
const MAX_VERSIONS = 40;
const MAX_VERSION_BYTES = 1536 * 1024; // older versions are dropped first once a file's history passes this
const VERSION_GAP_MS = 10 * 60 * 1000;
const VERSION_GAP_NEW_AUTHOR_MS = 60 * 1000;
const SLIDE_LAYOUTS = ['title', 'content', 'two', 'image', 'quote'];

/** Shared docs are rendered for every member, so only a safe subset of HTML is kept. */
function cleanDocHtml(html) {
  return sanitizeDocHtml(html, MAX_DOC_HTML);
}

function cleanText(value, max) {
  return String(value ?? '').replace(/\r\n/g, '\n').slice(0, max);
}

function cleanImageUrl(url) {
  const u = String(url || '').trim();
  if (u.startsWith('/uploads/') && !u.includes('..')) return u.slice(0, 300);
  if (/^https:\/\/[^\s"'<>]+$/i.test(u)) return u.slice(0, 600);
  return '';
}

function normalizeSlide(input = {}, existing = {}) {
  const pick = (key, fn) => (input[key] !== undefined ? fn(input[key]) : existing[key]);
  return {
    id: existing.id || makeId('sld'),
    layout: pick('layout', (v) => (SLIDE_LAYOUTS.includes(v) ? v : 'content')) || 'content',
    title: pick('title', (v) => cleanText(v, 200)) ?? '',
    body: pick('body', (v) => cleanText(v, 4000)) ?? '',
    body2: pick('body2', (v) => cleanText(v, 4000)) ?? '',
    notes: pick('notes', (v) => cleanText(v, 4000)) ?? '',
    bg: pick('bg', (v) => (HEX.test(String(v)) ? v : '#ffffff')) || '#ffffff',
    color: pick('color', (v) => (HEX.test(String(v)) ? v : '#1f2937')) || '#1f2937',
    accent: pick('accent', (v) => (HEX.test(String(v)) ? v : '#f39c12')) || '#f39c12',
    imageUrl: pick('imageUrl', cleanImageUrl) ?? '',
    updatedBy: existing.updatedBy || '',
    updatedAt: existing.updatedAt || nowIso(),
  };
}

function detectProvider(url) {
  const host = (() => {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  if (host === 'meet.google.com') return 'google-meet';
  if (host === 'drive.google.com' || host === 'docs.google.com') return 'google-drive';
  if (host.endsWith('onedrive.live.com') || host.endsWith('sharepoint.com') || host === '1drv.ms') return 'onedrive';
  if (host.endsWith('dropbox.com')) return 'dropbox';
  if (host.endsWith('icloud.com')) return 'icloud';
  if (host.endsWith('box.com')) return 'box';
  if (host.endsWith('figma.com')) return 'figma';
  return 'web';
}

/** URL that can be shown inside an iframe, when the provider allows it. */
function embedUrlFor(url, provider) {
  try {
    const u = new URL(url);
    if (provider === 'google-drive') {
      const m = u.pathname.match(/\/(file|document|presentation|spreadsheets|forms)\/d\/([A-Za-z0-9_-]+)/);
      if (m) {
        const base = m[1] === 'file' ? 'https://drive.google.com/file/d/' : `https://docs.google.com/${m[1]}/d/`;
        return `${base}${m[2]}/preview`;
      }
      const folder = u.pathname.match(/\/drive\/folders\/([A-Za-z0-9_-]+)/);
      if (folder) return `https://drive.google.com/embeddedfolderview?id=${folder[1]}#grid`;
    }
    if (provider === 'figma') return `https://www.figma.com/embed?embed_host=commonground&url=${encodeURIComponent(url)}`;
  } catch {}
  return '';
}

function blankDeck(title) {
  return [
    normalizeSlide({ layout: 'title', title: title || 'Untitled deck', body: 'Click to add a subtitle', bg: '#1f2937', color: '#ffffff', accent: '#f39c12' }),
  ];
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DEFAULT_DOC_HTML = (title) => `<h1>${escapeHtml(stripTags(title || 'Untitled document'))}</h1><p><br></p>`;

function fileMeta(file) {
  const { html, slides, versions, ...meta } = file;
  return {
    ...meta,
    slideCount: Array.isArray(slides) ? slides.length : undefined,
    wordCount: typeof html === 'string' ? html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length : undefined,
  };
}

/** A file as sent to the browser: its history is fetched separately. */
function publicFile(file) {
  const { versions, ...rest } = file;
  return structuredClone(rest);
}

/** Keep the current contents before they change. Not on every keystroke: see the gaps above. */
function keepVersion(file, userId, { force = false } = {}) {
  if (!Array.isArray(file.versions)) file.versions = [];
  const content = file.kind === 'doc' ? { html: file.html } : { slides: structuredClone(file.slides), theme: file.theme };
  const last = file.versions[0];
  if (last && JSON.stringify([last.html, last.slides]) === JSON.stringify([content.html, content.slides])) return;
  const age = last ? Date.now() - Date.parse(last.savedAt) : Infinity;
  const gap = file.updatedBy !== userId ? VERSION_GAP_NEW_AUTHOR_MS : VERSION_GAP_MS;
  if (!force && age < gap) return;
  file.versions.unshift({ id: makeId('ver'), title: file.title, ...content, updatedBy: file.updatedBy, updatedAt: file.updatedAt, savedAt: nowIso() });
  let bytes = 0;
  file.versions = file.versions.slice(0, MAX_VERSIONS).filter((v, i) => {
    bytes += JSON.stringify(v).length;
    return i === 0 || bytes <= MAX_VERSION_BYTES;
  });
}

function install(WorkspaceStore) {
  const P = WorkspaceStore.prototype;

  /** Snapshot for the browser: editable file contents are fetched on demand, not pushed on every sync. */
  P.getPublicSnapshot = function getPublicSnapshot() {
    return structuredClone({
      ...this.state,
      alerts: undefined, // private to each person, see alertsFor
      files: (this.state.files || []).map(fileMeta),
      deletedProjects: (this.state.deletedProjects || []).map((t) => ({
        id: t.id,
        name: t.project.name,
        color: t.project.color,
        createdBy: t.project.createdBy,
        deletedBy: t.deletedBy,
        deletedAt: t.deletedAt,
      })),
    });
  };

  P._normalizePhase3 = function _normalizePhase3() {
    const s = this.state;
    if (!Array.isArray(s.files)) s.files = [];
    if (!Array.isArray(s.links)) s.links = [];
    if (!Array.isArray(s.meetings)) s.meetings = [];
  };

  // ---------------- Editable files (docs & decks) ----------------
  P._getFile = function _getFile(id) {
    this._normalizePhase3();
    const file = this.state.files.find((f) => f.id === id);
    if (!file) throw httpError(404, 'File not found');
    return file;
  };

  P.getFile = function getFile(id) {
    return publicFile(this._getFile(id));
  };

  P.createFile = async function createFile(payload = {}, actorId) {
    return this._enqueueWrite(async () => {
      this._normalizePhase3();
      const userId = this._resolveUserId(actorId);
      const kind = payload.kind === 'deck' ? 'deck' : 'doc';
      const title = cleanText(payload.title, 140).trim() || (kind === 'deck' ? 'Untitled deck' : 'Untitled document');
      const ts = nowIso();
      const file = {
        id: makeId('file'),
        kind,
        title,
        projectId: this._resolveProjectId(payload.projectId),
        version: 1,
        createdBy: userId,
        updatedBy: userId,
        createdAt: ts,
        updatedAt: ts,
        source: cleanText(payload.source, 200),
      };
      if (kind === 'doc') file.html = payload.html !== undefined ? cleanDocHtml(payload.html) : DEFAULT_DOC_HTML(title);
      else {
        const slides = Array.isArray(payload.slides) && payload.slides.length ? payload.slides.slice(0, MAX_SLIDES).map((sl) => normalizeSlide(sl)) : blankDeck(title);
        file.slides = slides;
        file.theme = HEX.test(String(payload.theme || '')) ? payload.theme : '#f39c12';
      }
      this.state.files.unshift(file);
      this._recordActivity(userId, 'created', kind, `Created ${kind === 'deck' ? 'slide deck' : 'document'} "${title}"`);
      await this._persist();
      return publicFile(file);
    });
  };

  P.updateFile = async function updateFile(id, patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const file = this._getFile(id);
      const userId = this._resolveUserId(actorId);
      if (file.kind === 'doc' && typeof patch.html === 'string') {
        const html = cleanDocHtml(patch.html);
        if (html !== file.html) {
          // Written on top of an older version: refuse, so the other person's text is never lost silently
          if (Number(patch.baseVersion) > 0 && Number(patch.baseVersion) < file.version) {
            return { file: publicFile(file), conflict: true };
          }
          keepVersion(file, userId, { force: patch.keepPrevious === true });
          file.html = html;
        }
      }
      if (typeof patch.title === 'string' && patch.title.trim()) file.title = patch.title.trim().slice(0, 140);
      if (file.kind === 'deck' && patch.theme && HEX.test(patch.theme)) file.theme = patch.theme;
      if (patch.projectId) file.projectId = this._resolveProjectId(patch.projectId);
      file.version += 1;
      file.updatedBy = userId;
      file.updatedAt = nowIso();
      await this._persist();
      return { file: publicFile(file), conflict: false };
    });
  };

  P.listFileVersions = function listFileVersions(id) {
    return (this._getFile(id).versions || []).map(({ html, slides, theme, ...meta }) => ({ ...meta, slideCount: slides?.length }));
  };

  P.getFileVersion = function getFileVersion(id, versionId) {
    const version = (this._getFile(id).versions || []).find((v) => v.id === versionId);
    if (!version) throw httpError(404, 'That version is no longer kept');
    return structuredClone(version);
  };

  P.restoreFileVersion = async function restoreFileVersion(id, versionId, actorId) {
    return this._enqueueWrite(async () => {
      const file = this._getFile(id);
      const version = this.getFileVersion(id, versionId);
      const userId = this._resolveUserId(actorId);
      keepVersion(file, userId, { force: true }); // so a restore can itself be undone
      if (file.kind === 'doc') file.html = version.html;
      else {
        file.slides = version.slides;
        if (version.theme) file.theme = version.theme;
      }
      file.version += 1;
      file.updatedBy = userId;
      file.updatedAt = nowIso();
      this._recordActivity(userId, 'restored', file.kind, `Restored an earlier version of "${file.title}"`);
      await this._persist();
      return publicFile(file);
    });
  };

  P.deleteFile = async function deleteFile(id, actorId) {
    return this._enqueueWrite(async () => {
      this._normalizePhase3();
      const idx = this.state.files.findIndex((f) => f.id === id);
      if (idx === -1) throw httpError(404, 'File not found');
      const [removed] = this.state.files.splice(idx, 1);
      this._recordActivity(this._resolveUserId(actorId), 'deleted', removed.kind, `Deleted "${removed.title}"`);
      await this._persist();
      return { id: removed.id };
    });
  };

  // Slides are edited one at a time so two people on different slides never overwrite each other.
  P.upsertSlide = async function upsertSlide(fileId, slideId, data = {}, actorId, { afterId } = {}) {
    return this._enqueueWrite(async () => {
      const file = this._getFile(fileId);
      if (file.kind !== 'deck') throw httpError(400, 'Not a slide deck');
      const userId = this._resolveUserId(actorId);
      keepVersion(file, userId);
      let slide;
      const idx = slideId ? file.slides.findIndex((s) => s.id === slideId) : -1;
      if (idx >= 0) {
        slide = normalizeSlide(data, file.slides[idx]);
        file.slides[idx] = slide;
      } else {
        if (file.slides.length >= MAX_SLIDES) throw httpError(400, `A deck can have at most ${MAX_SLIDES} slides`);
        slide = normalizeSlide(data);
        const at = afterId ? file.slides.findIndex((s) => s.id === afterId) : -1;
        if (at >= 0) file.slides.splice(at + 1, 0, slide);
        else file.slides.push(slide);
      }
      slide.updatedBy = userId;
      slide.updatedAt = nowIso();
      file.version += 1;
      file.updatedBy = userId;
      file.updatedAt = slide.updatedAt;
      await this._persist();
      return { file: publicFile(file), slide: structuredClone(slide) };
    });
  };

  P.deleteSlide = async function deleteSlide(fileId, slideId, actorId) {
    return this._enqueueWrite(async () => {
      const file = this._getFile(fileId);
      if (file.kind !== 'deck') throw httpError(400, 'Not a slide deck');
      if (file.slides.length <= 1) throw httpError(400, 'A deck needs at least one slide');
      if (!file.slides.some((s) => s.id === slideId)) throw httpError(404, 'Slide not found');
      keepVersion(file, this._resolveUserId(actorId), { force: true });
      file.slides = file.slides.filter((s) => s.id !== slideId);
      file.version += 1;
      file.updatedBy = this._resolveUserId(actorId);
      file.updatedAt = nowIso();
      await this._persist();
      return { file: publicFile(file) };
    });
  };

  P.reorderSlides = async function reorderSlides(fileId, order = [], actorId) {
    return this._enqueueWrite(async () => {
      const file = this._getFile(fileId);
      if (file.kind !== 'deck') throw httpError(400, 'Not a slide deck');
      const byId = new Map(file.slides.map((s) => [s.id, s]));
      const next = order.map((id) => byId.get(id)).filter(Boolean);
      for (const s of file.slides) if (!next.includes(s)) next.push(s);
      file.slides = next;
      file.version += 1;
      file.updatedBy = this._resolveUserId(actorId);
      file.updatedAt = nowIso();
      await this._persist();
      return { file: publicFile(file) };
    });
  };

  // ---------------- Cloud links ----------------
  P.createLink = async function createLink(payload = {}, actorId) {
    const url = String(payload.url || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 1000) throw httpError(400, 'Enter a valid http(s) link');
    return this._enqueueWrite(async () => {
      this._normalizePhase3();
      const userId = this._resolveUserId(actorId);
      const provider = detectProvider(url);
      const link = {
        id: makeId('lnk'),
        projectId: this._resolveProjectId(payload.projectId),
        url,
        title: cleanText(payload.title, 140).trim() || url.replace(/^https?:\/\//, '').slice(0, 80),
        provider,
        embedUrl: embedUrlFor(url, provider),
        createdBy: userId,
        createdAt: nowIso(),
      };
      this.state.links.unshift(link);
      this._recordActivity(userId, 'added', 'link', `Shared link "${link.title}"`);
      await this._persist();
      return structuredClone(link);
    });
  };

  P.deleteLink = async function deleteLink(id, actorId) {
    return this._enqueueWrite(async () => {
      this._normalizePhase3();
      const idx = this.state.links.findIndex((l) => l.id === id);
      if (idx === -1) throw httpError(404, 'Link not found');
      const [removed] = this.state.links.splice(idx, 1);
      this._recordActivity(this._resolveUserId(actorId), 'deleted', 'link', `Removed link "${removed.title}"`);
      await this._persist();
      return { id: removed.id };
    });
  };

  // ---------------- Work submissions on to-dos ----------------
  P.submitTodo = async function submitTodo(todoId, payload = {}, actorId) {
    return this._enqueueWrite(async () => {
      this._normalizePhase3();
      const todo = this.state.todos.find((t) => t.id === todoId);
      if (!todo) throw httpError(404, 'To-do not found');
      const userId = this._resolveUserId(actorId);
      const fileId = payload.fileId && this.state.files.some((f) => f.id === payload.fileId) ? payload.fileId : '';
      const documentId = payload.documentId && this.state.documents.some((d) => d.id === payload.documentId) ? payload.documentId : '';
      const linkUrl = /^https?:\/\/\S+$/i.test(String(payload.linkUrl || '')) ? String(payload.linkUrl).slice(0, 1000) : '';
      const note = cleanText(payload.note, 2000).trim();
      if (!note && !fileId && !documentId && !linkUrl) throw httpError(400, 'Add a note, a file or a link to submit');
      todo.submission = {
        id: makeId('sub'),
        by: userId,
        note,
        fileId,
        documentId,
        linkUrl,
        status: 'submitted',
        submittedAt: nowIso(),
        reviewedBy: '',
        reviewComment: '',
        reviewedAt: '',
      };
      this._alert(todo.createdBy, userId, { kind: 'submitted', text: todo.title, projectId: todo.projectId, panel: 'todos' });
      todo.updatedBy = userId;
      todo.updatedAt = nowIso();
      this._recordActivity(userId, 'submitted', 'todo', `Submitted work for "${todo.title}"`);
      await this._persist();
      return structuredClone(todo);
    });
  };

  P.reviewTodo = async function reviewTodo(todoId, payload = {}, actorId, { isOwner = false } = {}) {
    return this._enqueueWrite(async () => {
      const todo = this.state.todos.find((t) => t.id === todoId);
      if (!todo) throw httpError(404, 'To-do not found');
      if (!todo.submission) throw httpError(400, 'Nothing has been submitted yet');
      const userId = this._resolveUserId(actorId);
      const canReview = isOwner || (todo.createdBy === userId && todo.submission.by !== userId);
      if (!canReview) throw httpError(403, 'Only the task creator or the workspace owner can review this');
      const wasDone = todo.done;
      const decision = payload.decision === 'approved' ? 'approved' : 'changes';
      todo.submission.status = decision;
      todo.submission.reviewedBy = userId;
      todo.submission.reviewComment = cleanText(payload.comment, 1000).trim();
      todo.submission.reviewedAt = nowIso();
      todo.done = decision === 'approved';
      this._afterDone(todo, wasDone);
      this._alert(todo.submission.by, userId, { kind: decision, text: todo.title, projectId: todo.projectId, panel: 'todos' });
      todo.updatedBy = userId;
      todo.updatedAt = nowIso();
      this._recordActivity(userId, decision, 'todo', `${decision === 'approved' ? 'Approved' : 'Asked for changes on'} "${todo.title}"`);
      await this._persist();
      return structuredClone(todo);
    });
  };

  // ---------------- Meetings (history only; live calls are held in server memory) ----------------
  P.recordMeeting = async function recordMeeting(meeting) {
    return this._enqueueWrite(async () => {
      this._normalizePhase3();
      this.state.meetings.unshift({
        id: meeting.id,
        title: cleanText(meeting.title, 140),
        organizerId: meeting.organizerId,
        meetLink: meeting.meetLink || '',
        startedAt: meeting.startedAt,
        endedAt: nowIso(),
        attendeeIds: Array.from(new Set(meeting.attendeeIds || [])),
      });
      this.state.meetings = this.state.meetings.slice(0, 50);
      this._recordActivity(meeting.organizerId, 'ended', 'meeting', `Meeting "${meeting.title}" ended`);
      await this._persist();
    });
  };

  // ---------------- AI agent members ----------------
  P.createAgent = async function createAgent(payload = {}, actorId) {
    const name = cleanText(payload.name, 36).trim();
    if (!name) throw httpError(400, 'Give the agent a name');
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      if (this.state.users.some((u) => u.name.toLowerCase() === name.toLowerCase())) {
        throw httpError(409, 'A member with that name already exists');
      }
      const agentsOfUser = this.state.users.filter((u) => u.isAgent && u.agent?.addedBy === userId).length;
      if (agentsOfUser >= 5) throw httpError(400, 'Each member can add up to 5 agents');
      const user = {
        id: makeId('agt'),
        name,
        role: cleanText(payload.role, 40).trim() || 'AI Assistant',
        color: HEX.test(String(payload.color || '')) ? payload.color : '#7c3aed',
        isAgent: true,
        agent: {
          specialty: ['writer', 'designer', 'analyst', 'planner', 'researcher'].includes(payload.specialty) ? payload.specialty : 'planner',
          addedBy: userId,
          status: 'idle',
          completed: 0,
          lastReportAt: '',
          simulated: true,
        },
        createdAt: nowIso(),
      };
      this.state.users.push(user);
      this._recordActivity(userId, 'added', 'agent', `Added AI agent ${name}`);
      await this._persist();
      return structuredClone(user);
    });
  };

  P.updateAgent = async function updateAgent(agentId, patch = {}) {
    return this._enqueueWrite(async () => {
      const agent = this.state.users.find((u) => u.id === agentId && u.isAgent);
      if (!agent) throw httpError(404, 'Agent not found');
      Object.assign(agent.agent, patch);
      await this._persist();
      return structuredClone(agent);
    });
  };

  P.removeAgent = async function removeAgent(agentId, actorId, { isOwner = false } = {}) {
    return this._enqueueWrite(async () => {
      const idx = this.state.users.findIndex((u) => u.id === agentId && u.isAgent);
      if (idx === -1) throw httpError(404, 'Agent not found');
      const agent = this.state.users[idx];
      const userId = this._resolveUserId(actorId);
      if (!isOwner && agent.agent.addedBy !== userId) throw httpError(403, 'Only the person who added this agent or the owner can remove it');
      this.state.users.splice(idx, 1);
      for (const t of this.state.todos) if (t.assigneeId === agentId) t.assigneeId = '';
      this._recordActivity(userId, 'removed', 'agent', `Removed AI agent ${agent.name}`);
      await this._persist();
      return { id: agentId };
    });
  };
}

module.exports = { install, cleanDocHtml, normalizeSlide, detectProvider, embedUrlFor, fileMeta };
