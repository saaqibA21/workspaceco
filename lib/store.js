const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { REPEATS, occurrences, nextDue, mentions, iso, addDays, fromIso } = require('../public/smart'); // date rules shared with the browser

const USER_COLORS = [
  '#2563eb',
  '#059669',
  '#d97706',
  '#dc2626',
  '#7c3aed',
  '#0891b2',
  '#db2777',
  '#4f46e5',
];

// What belongs to a project and is put away with it when it is deleted
const PROJECT_LISTS = ['discussions', 'notes', 'todos', 'images', 'documents', 'files', 'links', 'reels', 'schedule'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const cleanRepeat = (value) => (Object.hasOwn(REPEATS, String(value || '')) ? value : '');
const cleanEnd = (end, start) => (TIME.test(String(end || '')) && end > start ? end : '');
const today = () => iso(new Date());
const ALERTS_PER_PERSON = 60;
const PROJECT_MAPS = ['whiteboard', 'workflows', 'reelStates'];
const PROJECT_COLORS = [
  '#1f5eff',
  '#0f766e',
  '#b45309',
  '#7c3aed',
  '#be123c',
  '#0369a1',
];

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix = 'id') {
  return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
}

function createInitialData() {
  const ts = nowIso();
  return {
    workspace: {
      name: 'Common Ground',
      currency: 'USD',
      updatedAt: ts,
    },
    users: [
      {
        id: 'usr_owner',
        name: 'Alex',
        role: 'Coordinator',
        color: '#2563eb',
        createdAt: ts,
      },
      {
        id: 'usr_partner',
        name: 'Sam',
        role: 'Collaborator',
        color: '#059669',
        createdAt: ts,
      },
    ],
    projects: [
      {
        id: 'proj_general',
        name: 'General Studio',
        description: 'Everyday brainstorming, shared ideas, and studio operations.',
        color: '#1f5eff',
        createdBy: 'usr_owner',
        createdAt: ts,
      },
      {
        id: 'proj_launch',
        name: 'Launch Sprint',
        description: 'Focused discussion room for deliverables, visuals, and launch budget.',
        color: '#0f766e',
        createdBy: 'usr_partner',
        createdAt: ts,
      },
    ],
    discussions: [
      {
        id: 'disc_1',
        projectId: 'proj_general',
        userId: 'usr_owner',
        text: 'Welcome to the General Studio discussion! Use the center board to talk through ideas, drop images, or convert messages into sticky notes.',
        imageId: '',
        replyToId: '',
        pinned: true,
        createdAt: ts,
      },
      {
        id: 'disc_2',
        projectId: 'proj_launch',
        userId: 'usr_partner',
        text: 'This is the Launch Sprint discussion space — each project keeps its own center conversation.',
        imageId: '',
        replyToId: '',
        pinned: true,
        createdAt: ts,
      },
    ],
    notes: [
      {
        id: 'note_welcome',
        projectId: 'proj_general',
        title: 'Quick Sticky Points',
        points: [
          { id: 'pt_1', text: 'Pin key reminders here on the corner board.', highlighted: true },
          { id: 'pt_2', text: 'Switch projects above to open each project discussion.', highlighted: false },
        ],
        tags: ['studio'],
        color: 'amber',
        pinned: true,
        createdBy: 'usr_owner',
        updatedBy: 'usr_owner',
        createdAt: ts,
        updatedAt: ts,
      },
      {
        id: 'note_launch',
        projectId: 'proj_launch',
        title: 'Sprint Priorities',
        points: [
          { id: 'pt_3', text: 'Finalize banner & social media visuals', highlighted: true },
          { id: 'pt_4', text: 'Log print & ad expenses in the account book', highlighted: false },
        ],
        tags: ['launch'],
        color: 'mint',
        pinned: true,
        createdBy: 'usr_partner',
        updatedBy: 'usr_partner',
        createdAt: ts,
        updatedAt: ts,
      },
    ],
    todos: [
      {
        id: 'todo_sample_1',
        projectId: 'proj_general',
        title: 'Invite team members from the top bar',
        done: false,
        priority: 'medium',
        assigneeId: 'usr_owner',
        dueDate: '',
        createdBy: 'usr_owner',
        updatedBy: 'usr_owner',
        createdAt: ts,
        updatedAt: ts,
      },
      {
        id: 'todo_sample_2',
        projectId: 'proj_launch',
        title: 'Upload hero mockup to the whiteboard',
        done: false,
        priority: 'high',
        assigneeId: 'usr_partner',
        dueDate: '',
        createdBy: 'usr_partner',
        updatedBy: 'usr_partner',
        createdAt: ts,
        updatedAt: ts,
      },
    ],
    images: [],
    documents: [],
    books: [
      {
        id: 'book_main',
        name: 'Main Ledger',
        color: '#3e2e24',
        icon: 'ML',
        createdBy: 'usr_owner',
        createdAt: ts,
      },
      {
        id: 'book_petty',
        name: 'Petty Cash',
        color: '#0f766e',
        icon: 'PC',
        createdBy: 'usr_partner',
        createdAt: ts,
      },
    ],
    accounts: [],
    whiteboard: {},
    workflows: {},
    reels: [],
    reelStates: {},
    schedule: [
      {
        id: 'sch_1',
        projectId: 'proj_general',
        date: ts.slice(0, 10),
        time: '10:20',
        title: 'Team Sync & Review',
        subtitle: 'Walk through sticky points, pending tasks, and recent uploads.',
        createdBy: 'usr_owner',
        createdAt: ts,
      },
      {
        id: 'sch_2',
        projectId: 'proj_launch',
        date: ts.slice(0, 10),
        time: '14:00',
        title: 'Budget & Deliverables Check',
        subtitle: 'Verify account ledger entries and final launch assets.',
        createdBy: 'usr_partner',
        createdAt: ts,
      },
    ],
    activity: [
      {
        id: 'act_init',
        userId: 'usr_owner',
        action: 'initialized',
        entityType: 'workspace',
        summary: 'Whiteboard workspace initialized',
        createdAt: ts,
      },
    ],
  };
}

/** Empty workspace for a newly created team: just the creator, one project and one book. */
function createBlankWorkspaceData({ name, owner, currency } = {}) {
  const base = createInitialData();
  const ts = nowIso();
  const ownerUser = {
    id: makeId('usr'),
    name: String(owner?.name || 'Owner').slice(0, 40),
    role: 'Owner',
    color: owner?.color || USER_COLORS[0],
    accountId: owner?.accountId || '',
    createdAt: ts,
  };
  const project = { ...base.projects[0], name: 'General', description: 'Main project for this workspace.', createdBy: ownerUser.id, createdAt: ts };
  const book = { ...base.books[0], createdBy: ownerUser.id, createdAt: ts };
  return {
    ...base,
    workspace: { ...base.workspace, name: String(name || 'Workspace').slice(0, 80), currency: /^[A-Z]{3}$/.test(currency || '') ? currency : base.workspace.currency, updatedAt: ts },
    users: [ownerUser],
    projects: [project],
    discussions: [],
    notes: [],
    todos: [],
    images: [],
    documents: [],
    books: [book],
    accounts: [],
    whiteboard: {},
    workflows: {},
    reels: [],
    reelStates: {},
    schedule: [],
    activity: [
      { id: makeId('act'), userId: ownerUser.id, action: 'created', entityType: 'workspace', summary: `${ownerUser.name} created the workspace`, createdAt: ts },
    ],
  };
}

class WorkspaceStore {
  constructor(dataDir, options = {}) {
    this.dataDir = dataDir;
    this.storeFile = path.join(dataDir, 'store.json');
    this.uploadsDir = options.uploadsDir || path.join(dataDir, 'uploads');
    this.blobPath = options.blobPath || 'common-ground/store.json';
    this.makeInitialData = options.initialData || createInitialData;
    this.blobETag = null;
    this.state = null;
    this._writeQueue = Promise.resolve();
  }

  async init() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    await fsp.mkdir(this.uploadsDir, { recursive: true });
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const { get, put } = require('@vercel/blob');
      let blob = await get(this.blobPath, { access: 'private' });
      let raw;
      if (blob) {
        raw = await new Response(blob.stream).text();
        this.blobETag = blob.blob.etag;
      } else {
        raw = await fsp.readFile(this.storeFile, 'utf8').catch((err) => {
          if (err.code === 'ENOENT') return JSON.stringify(this.makeInitialData());
          throw err;
        });
        try {
          const created = await put(this.blobPath, raw, {
            access: 'private',
            contentType: 'application/json; charset=utf-8',
          });
          this.blobETag = created.etag;
        } catch (err) {
          blob = await get(this.blobPath, { access: 'private' });
          if (!blob) throw err;
          raw = await new Response(blob.stream).text();
          this.blobETag = blob.blob.etag;
        }
      }
      this.state = this._normalizeState(JSON.parse(raw));
      return this.getSnapshot();
    }

    try {
      const raw = await fsp.readFile(this.storeFile, 'utf8');
      const parsed = JSON.parse(raw);
      this.state = this._normalizeState(parsed);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
      this.state = this._normalizeState(this.makeInitialData());
      await this._persist();
    }
    return this.getSnapshot();
  }

  _normalizeState(parsed) {
    const base = createInitialData();
    const projects = Array.isArray(parsed.projects) && parsed.projects.length > 0
      ? parsed.projects
      : base.projects;
    const defaultProjId = projects[0].id;
    const books = Array.isArray(parsed.books) && parsed.books.length > 0
      ? parsed.books
      : base.books;
    const defaultBookId = books[0].id;
    const ensureProj = (items) =>
      (Array.isArray(items) ? items : []).map((item) => ({
        ...item,
        projectId: item.projectId || defaultProjId,
      }));
    const ensureAccounts = (items) =>
      ensureProj(items).map((item) => ({
        ...item,
        bookId: item.bookId || defaultBookId,
      }));

    return {
      workspace: { ...base.workspace, ...(parsed.workspace || {}) },
      users: Array.isArray(parsed.users) && parsed.users.length > 0 ? parsed.users : base.users,
      projects,
      discussions: Array.isArray(parsed.discussions) ? parsed.discussions : base.discussions,
      notes: ensureProj(parsed.notes),
      todos: ensureProj(parsed.todos),
      images: ensureProj(parsed.images),
      documents: ensureProj(parsed.documents),
      books,
      accounts: ensureAccounts(parsed.accounts),
      whiteboard: parsed.whiteboard && typeof parsed.whiteboard === 'object' ? parsed.whiteboard : {},
      workflows: parsed.workflows && typeof parsed.workflows === 'object' ? parsed.workflows : {},
      files: Array.isArray(parsed.files) ? parsed.files : [],
      links: Array.isArray(parsed.links) ? parsed.links : [],
      meetings: Array.isArray(parsed.meetings) ? parsed.meetings : [],
      reels: ensureProj(parsed.reels),
      reelStates: parsed.reelStates && typeof parsed.reelStates === 'object' ? parsed.reelStates : {},
      schedule: Array.isArray(parsed.schedule) ? ensureProj(parsed.schedule) : base.schedule,
      activity: Array.isArray(parsed.activity) ? parsed.activity : [],
      alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
      deletedProjects: Array.isArray(parsed.deletedProjects) ? parsed.deletedProjects : [],
    };
  }

  /** Resolves once every queued save has been written. */
  flush() {
    return this._writeQueue;
  }

  _enqueueWrite(fn) {
    const run = this._writeQueue.then(fn, fn);
    this._writeQueue = run.catch(() => {});
    return run;
  }

  async _persist() {
    const payload = JSON.stringify(this.state, null, 2);
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const { put } = require('@vercel/blob');
      const blob = await put(this.blobPath, payload, {
        access: 'private',
        allowOverwrite: true,
        ifMatch: this.blobETag,
        contentType: 'application/json; charset=utf-8',
      });
      this.blobETag = blob.etag;
      return;
    }

    const tmpFile = `${this.storeFile}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmpFile, payload, 'utf8');
    await fsp.rename(tmpFile, this.storeFile);
  }

  getSnapshot() {
    return structuredClone(this.state);
  }

  _recordActivity(userId, action, entityType, summary) {
    this.state.activity.unshift({
      id: makeId('act'),
      userId: userId || 'system',
      action,
      entityType,
      summary,
      createdAt: nowIso(),
    });
    if (this.state.activity.length > 120) {
      this.state.activity = this.state.activity.slice(0, 120);
    }
  }

  // ---------- Alerts: things one person should know about ----------
  _alert(toUserId, fromUserId, { kind, text, projectId, panel, itemId = '' }) {
    const user = this.state.users.find((u) => u.id === toUserId);
    if (!user?.accountId || toUserId === fromUserId) return;
    const alert = { id: makeId('alr'), userId: toUserId, from: fromUserId, kind, text: String(text).slice(0, 160), projectId, panel, itemId, createdAt: nowIso(), read: false };
    this.state.alerts.unshift(alert);
    let kept = 0;
    this.state.alerts = this.state.alerts.filter((a) => a.userId !== toUserId || (kept += 1) <= ALERTS_PER_PERSON);
    this._newAlerts = [...(this._newAlerts || []), alert];
  }

  /** Alerts made since the last call, for sending to the people who are online. */
  takeNewAlerts() {
    const alerts = this._newAlerts || [];
    this._newAlerts = [];
    return structuredClone(alerts);
  }

  alertsFor(userId) {
    return structuredClone(this.state.alerts.filter((a) => a.userId === userId));
  }

  async readAlerts(userId, ids) {
    return this._enqueueWrite(async () => {
      const wanted = Array.isArray(ids) ? new Set(ids) : null;
      for (const a of this.state.alerts) if (a.userId === userId && (!wanted || wanted.has(a.id))) a.read = true;
      await this._persist();
      return this.alertsFor(userId);
    });
  }

  _alertMentions(msg, before = '') {
    const people = this.state.users.filter((u) => u.accountId);
    const named = (text) => new Set(mentions(text, people).flatMap((p) => p.ids || []));
    const already = named(before);
    const told = new Set();
    for (const id of named(msg.text)) {
      if (already.has(id)) continue;
      told.add(id);
      this._alert(id, msg.userId, { kind: 'mention', text: msg.text, projectId: msg.projectId, panel: 'discussion', itemId: msg.id });
    }
    const parent = !before && msg.replyToId && this.state.discussions.find((d) => d.id === msg.replyToId);
    if (parent && !told.has(parent.userId)) this._alert(parent.userId, msg.userId, { kind: 'reply', text: msg.text || 'Sent a photo', projectId: msg.projectId, panel: 'discussion', itemId: msg.id });
  }

  _resolveUserId(userId) {
    if (userId && this.state.users.some((u) => u.id === userId)) {
      return userId;
    }
    return this.state.users[0]?.id || 'system';
  }

  _resolveProjectId(projectId) {
    if (projectId && this.state.projects.some((p) => p.id === projectId)) {
      return projectId;
    }
    return this.state.projects[0]?.id || 'proj_general';
  }

  async updateWorkspaceSettings(patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      if (typeof patch.name === 'string' && patch.name.trim()) {
        this.state.workspace.name = patch.name.trim().slice(0, 80);
      }
      if (typeof patch.currency === 'string' && patch.currency.trim()) {
        this.state.workspace.currency = patch.currency.trim().toUpperCase().slice(0, 8);
      }
      this.state.workspace.updatedAt = nowIso();
      this._recordActivity(userId, 'updated', 'workspace', `Updated workspace settings (${this.state.workspace.name}, ${this.state.workspace.currency})`);
      await this._persist();
      return structuredClone(this.state.workspace);
    });
  }

  /** You can change or delete what you (or an agent you added) made. The owner can do it to anything. */
  assertCanManage(list, id, actorId, isOwner) {
    const item = (this.state[list] || []).find((x) => x.id === id);
    if (!item || isOwner) return; // a missing item gets its usual "not found" answer
    const madeBy = item.createdBy || item.userId || '';
    if (madeBy === actorId) return;
    const maker = this.state.users.find((u) => u.id === madeBy);
    if (maker?.isAgent && maker.agent?.addedBy === actorId) return;
    throw Object.assign(new Error('Only the person who added this or the workspace owner can do that'), { statusCode: 403 });
  }

  // Projects
  async createProject(payload = {}, actorId) {
    const cleanName = String(payload.name || '').trim().slice(0, 60);
    if (!cleanName) {
      throw Object.assign(new Error('Project name is required'), { statusCode: 400 });
    }
    return this._enqueueWrite(async () => {
      const dup = this.state.projects.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());
      if (dup) {
        throw Object.assign(new Error('A project with that name already exists'), { statusCode: 409 });
      }
      const userId = this._resolveUserId(actorId);
      const project = {
        id: makeId('proj'),
        name: cleanName,
        description: String(payload.description || '').trim().slice(0, 200),
        color: /^#[0-9a-fA-F]{6}$/.test(String(payload.color || ''))
          ? payload.color
          : PROJECT_COLORS[this.state.projects.length % PROJECT_COLORS.length],
        createdBy: userId,
        createdAt: nowIso(),
      };
      this.state.projects.push(project);
      this._recordActivity(userId, 'created', 'project', `Created project "${project.name}"`);
      await this._persist();
      return structuredClone(project);
    });
  }

  async updateProject(id, patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const project = this.state.projects.find((p) => p.id === id);
      if (!project) {
        throw Object.assign(new Error('Project not found'), { statusCode: 404 });
      }
      if (typeof patch.name === 'string' && patch.name.trim()) {
        const cleanName = patch.name.trim().slice(0, 60);
        const dup = this.state.projects.find(
          (p) => p.id !== id && p.name.toLowerCase() === cleanName.toLowerCase()
        );
        if (dup) {
          throw Object.assign(new Error('A project with that name already exists'), { statusCode: 409 });
        }
        project.name = cleanName;
      }
      if (typeof patch.description === 'string') {
        project.description = patch.description.trim().slice(0, 200);
      }
      if (typeof patch.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.color)) {
        project.color = patch.color;
      }
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'updated', 'project', `Updated project "${project.name}"`);
      await this._persist();
      return structuredClone(project);
    });
  }

  async deleteProject(id, actorId) {
    return this._enqueueWrite(async () => {
      if (this.state.projects.length <= 1) {
        throw Object.assign(new Error('Cannot delete the last remaining project'), { statusCode: 400 });
      }
      const idx = this.state.projects.findIndex((p) => p.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Project not found'), { statusCode: 404 });
      }
      const [removed] = this.state.projects.splice(idx, 1);
      const userId = this._resolveUserId(actorId);
      const movedTo = this.state.projects[0].id;
      const trash = { id, project: removed, deletedBy: userId, deletedAt: nowIso(), items: {}, maps: {}, movedTo, accountIds: [] };
      // Everything in the project is put away with it, so restoring brings all of it back
      for (const key of PROJECT_LISTS) {
        const list = this.state[key] || [];
        trash.items[key] = list.filter((item) => item.projectId === id);
        this.state[key] = list.filter((item) => item.projectId !== id);
      }
      for (const key of PROJECT_MAPS) {
        if (this.state[key]?.[id]) {
          trash.maps[key] = this.state[key][id];
          delete this.state[key][id];
        }
      }
      // Money stays in its book: deleting a project must never change a balance
      for (const entry of this.state.accounts) {
        if (entry.projectId !== id) continue;
        entry.projectId = movedTo;
        trash.accountIds.push(entry.id);
      }
      this.state.deletedProjects.unshift(trash);
      this._recordActivity(userId, 'deleted', 'project', `Deleted project "${removed.name}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  async restoreProject(id, actorId, { isOwner = false } = {}) {
    return this._enqueueWrite(async () => {
      const idx = this.state.deletedProjects.findIndex((t) => t.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Deleted project not found'), { statusCode: 404 });
      }
      const trash = this.state.deletedProjects[idx];
      const userId = this._resolveUserId(actorId);
      if (!isOwner && trash.deletedBy !== userId && trash.project.createdBy !== userId) {
        throw Object.assign(new Error('Only the workspace owner or the person who deleted it can restore this project'), { statusCode: 403 });
      }
      this.state.deletedProjects.splice(idx, 1);
      const project = trash.project;
      const taken = (name) => this.state.projects.some((p) => p.name.toLowerCase() === name.toLowerCase());
      if (taken(project.name)) {
        const base = project.name.slice(0, 44);
        let name = `${base} (restored)`;
        for (let i = 2; taken(name); i += 1) name = `${base} (restored ${i})`;
        project.name = name;
      }
      this.state.projects.push(project);
      for (const [key, items] of Object.entries(trash.items)) this.state[key] = [...(this.state[key] || []), ...items];
      for (const [key, value] of Object.entries(trash.maps)) this.state[key][id] = value;
      const accountIds = new Set(trash.accountIds);
      for (const entry of this.state.accounts) {
        // Entries someone has since filed under another live project stay there
        const untouched = entry.projectId === trash.movedTo || !this.state.projects.some((p) => p.id === entry.projectId);
        if (accountIds.has(entry.id) && untouched) entry.projectId = id;
      }
      this._recordActivity(userId, 'restored', 'project', `Restored project "${project.name}"`);
      await this._persist();
      return structuredClone(project);
    });
  }

  // Discussions (per-project center space)
  async createDiscussionMessage(payload = {}, actorId) {
    const text = String(payload.text || '').trim().slice(0, 2000);
    const imageId = typeof payload.imageId === 'string' ? payload.imageId : '';
    if (!text && !imageId) {
      throw Object.assign(new Error('Discussion message or image is required'), { statusCode: 400 });
    }
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId || payload.userId);
      const projectId = this._resolveProjectId(payload.projectId);
      const msg = {
        id: makeId('disc'),
        projectId,
        userId,
        text,
        imageId: imageId && this.state.images.some((i) => i.id === imageId) ? imageId : '',
        replyToId:
          typeof payload.replyToId === 'string' && this.state.discussions.some((d) => d.id === payload.replyToId)
            ? payload.replyToId
            : '',
        pinned: Boolean(payload.pinned),
        createdAt: nowIso(),
      };
      this.state.discussions.push(msg);
      this._alertMentions(msg);
      const proj = this.state.projects.find((p) => p.id === projectId);
      this._recordActivity(
        userId,
        'discussed',
        'discussion',
        `Posted in ${proj ? proj.name : 'project'}: "${(text || '[Image]').slice(0, 50)}"`
      );
      await this._persist();
      return structuredClone(msg);
    });
  }

  async updateDiscussionMessage(id, patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const msg = this.state.discussions.find((d) => d.id === id);
      if (!msg) {
        throw Object.assign(new Error('Discussion message not found'), { statusCode: 404 });
      }
      const userId = this._resolveUserId(actorId);
      const text = typeof patch.text === 'string' ? patch.text.trim().slice(0, 2000) : '';
      if (text && text !== msg.text) {
        // Nobody, not even the owner, can put words in someone else's mouth
        if (msg.userId !== userId) {
          throw Object.assign(new Error('You can only edit your own messages'), { statusCode: 403 });
        }
        const before = msg.text;
        msg.text = text;
        this._alertMentions(msg, before || ' ');
        msg.editedAt = nowIso();
      }
      if (typeof patch.pinned === 'boolean') {
        msg.pinned = patch.pinned;
      }
      this._recordActivity(userId, 'updated', 'discussion', `Updated discussion note`);
      await this._persist();
      return structuredClone(msg);
    });
  }

  async deleteDiscussionMessage(id, actorId) {
    return this._enqueueWrite(async () => {
      const idx = this.state.discussions.findIndex((d) => d.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Discussion message not found'), { statusCode: 404 });
      }
      const [removed] = this.state.discussions.splice(idx, 1);
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'discussion', `Removed discussion message`);
      await this._persist();
      return { id: removed.id };
    });
  }

  // Users
  async createUser({ name, role, color }) {
    const cleanName = String(name || '').trim().slice(0, 40);
    if (!cleanName) {
      throw Object.assign(new Error('User name is required'), { statusCode: 400 });
    }
    return this._enqueueWrite(async () => {
      const existing = this.state.users.find(
        (u) => u.name.toLowerCase() === cleanName.toLowerCase()
      );
      if (existing) {
        throw Object.assign(new Error('A user with that name already exists'), { statusCode: 409 });
      }
      const user = {
        id: makeId('usr'),
        name: cleanName,
        role: String(role || 'Collaborator').trim().slice(0, 40) || 'Collaborator',
        color: /^#[0-9a-fA-F]{6}$/.test(String(color || ''))
          ? color
          : USER_COLORS[this.state.users.length % USER_COLORS.length],
        createdAt: nowIso(),
      };
      this.state.users.push(user);
      this._recordActivity(user.id, 'joined', 'user', `${user.name} joined Common Ground`);
      await this._persist();
      return structuredClone(user);
    });
  }

  /** Add (or find) the workspace member linked to a login account. */
  async addAccountMember({ accountId, name, color, role }) {
    return this._enqueueWrite(async () => {
      const existing = this.state.users.find((u) => u.accountId && u.accountId === accountId);
      if (existing) return structuredClone(existing);
      let cleanName = String(name || 'Member').trim().slice(0, 36) || 'Member';
      const taken = (n) => this.state.users.some((u) => u.name.toLowerCase() === n.toLowerCase());
      if (taken(cleanName)) {
        let i = 2;
        while (taken(`${cleanName} ${i}`)) i += 1;
        cleanName = `${cleanName} ${i}`;
      }
      const user = {
        id: makeId('usr'),
        name: cleanName,
        role: String(role || 'Member').slice(0, 40),
        color: /^#[0-9a-fA-F]{6}$/.test(String(color || '')) ? color : USER_COLORS[this.state.users.length % USER_COLORS.length],
        accountId,
        createdAt: nowIso(),
      };
      this.state.users.push(user);
      this._recordActivity(user.id, 'joined', 'user', `${user.name} joined the workspace`);
      await this._persist();
      return structuredClone(user);
    });
  }

  async updateUser(id, patch = {}) {
    return this._enqueueWrite(async () => {
      const user = this.state.users.find((u) => u.id === id);
      if (!user) {
        throw Object.assign(new Error('User not found'), { statusCode: 404 });
      }
      if (typeof patch.name === 'string' && patch.name.trim()) {
        const cleanName = patch.name.trim().slice(0, 40);
        const dup = this.state.users.find(
          (u) => u.id !== id && u.name.toLowerCase() === cleanName.toLowerCase()
        );
        if (dup) {
          throw Object.assign(new Error('A user with that name already exists'), { statusCode: 409 });
        }
        user.name = cleanName;
      }
      if (typeof patch.role === 'string') {
        user.role = patch.role.trim().slice(0, 40) || 'Collaborator';
      }
      if (typeof patch.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.color)) {
        user.color = patch.color;
      }
      await this._persist();
      return structuredClone(user);
    });
  }

  _normalizePoints(points) {
    if (!Array.isArray(points)) return [];
    return points
      .map((p) => {
        if (typeof p === 'string') {
          return { id: makeId('pt'), text: p.trim().slice(0, 1000), highlighted: false };
        }
        return {
          id: p && typeof p.id === 'string' && p.id ? p.id : makeId('pt'),
          text: String(p?.text || '').trim().slice(0, 1000),
          highlighted: Boolean(p?.highlighted),
        };
      })
      .filter((p) => p.text.length > 0);
  }

  _normalizeTags(tags) {
    if (!Array.isArray(tags)) return [];
    const seen = new Set();
    const out = [];
    for (const t of tags) {
      const clean = String(t || '').trim().toLowerCase().slice(0, 24);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out.slice(0, 8);
  }

  // Sticky Notes (Jot Points)
  async createNote(payload = {}, actorId) {
    const title = String(payload.title || '').trim().slice(0, 140);
    const points = this._normalizePoints(payload.points);
    if (!title && points.length === 0) {
      throw Object.assign(new Error('Sticky note requires a title or at least one point'), { statusCode: 400 });
    }
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId || payload.userId);
      const projectId = this._resolveProjectId(payload.projectId);
      const ts = nowIso();
      const note = {
        id: makeId('note'),
        projectId,
        title: title || 'Sticky Note',
        points,
        tags: this._normalizeTags(payload.tags),
        color: ['default', 'amber', 'mint', 'sky', 'rose'].includes(payload.color) ? payload.color : 'amber',
        pinned: Boolean(payload.pinned),
        createdBy: userId,
        updatedBy: userId,
        createdAt: ts,
        updatedAt: ts,
      };
      this.state.notes.unshift(note);
      this._recordActivity(userId, 'created', 'note', `Pinned sticky "${note.title}" (${note.points.length} points)`);
      await this._persist();
      return structuredClone(note);
    });
  }

  async updateNote(id, patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const note = this.state.notes.find((n) => n.id === id);
      if (!note) {
        throw Object.assign(new Error('Note not found'), { statusCode: 404 });
      }
      const userId = this._resolveUserId(actorId || patch.userId);
      if (typeof patch.title === 'string') {
        note.title = patch.title.trim().slice(0, 140) || 'Sticky Note';
      }
      if (patch.points !== undefined) {
        note.points = this._normalizePoints(patch.points);
      }
      if (patch.tags !== undefined) {
        note.tags = this._normalizeTags(patch.tags);
      }
      if (['default', 'amber', 'mint', 'sky', 'rose'].includes(patch.color)) {
        note.color = patch.color;
      }
      if (typeof patch.pinned === 'boolean') {
        note.pinned = patch.pinned;
      }
      if (patch.projectId) {
        note.projectId = this._resolveProjectId(patch.projectId);
      }
      note.updatedBy = userId;
      note.updatedAt = nowIso();
      this._recordActivity(userId, 'updated', 'note', `Updated sticky "${note.title}"`);
      await this._persist();
      return structuredClone(note);
    });
  }

  async deleteNote(id, actorId) {
    return this._enqueueWrite(async () => {
      const idx = this.state.notes.findIndex((n) => n.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Note not found'), { statusCode: 404 });
      }
      const [removed] = this.state.notes.splice(idx, 1);
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'note', `Removed sticky "${removed.title}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  // To-Dos
  async createTodo(payload = {}, actorId) {
    const title = String(payload.title || '').trim().slice(0, 240);
    if (!title) {
      throw Object.assign(new Error('To-do title is required'), { statusCode: 400 });
    }
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId || payload.userId);
      const projectId = this._resolveProjectId(payload.projectId);
      const ts = nowIso();
      const assigneeId = payload.assigneeId && this.state.users.some((u) => u.id === payload.assigneeId)
        ? payload.assigneeId
        : '';
      const todo = {
        id: makeId('todo'),
        projectId,
        title,
        done: Boolean(payload.done),
        priority: ['low', 'medium', 'high'].includes(payload.priority) ? payload.priority : 'medium',
        assigneeId,
        dueDate: typeof payload.dueDate === 'string' ? payload.dueDate.slice(0, 20) : '',
        repeat: cleanRepeat(payload.repeat),
        createdBy: userId,
        updatedBy: userId,
        createdAt: ts,
        updatedAt: ts,
      };
      this._setRepeat(todo);
      this.state.todos.unshift(todo);
      this._alert(assigneeId, userId, { kind: 'assigned', text: todo.title, projectId, panel: 'todos' });
      this._recordActivity(userId, 'created', 'todo', `Added task "${todo.title}"`);
      await this._persist();
      return structuredClone(todo);
    });
  }

  // A repeating to-do always has a date, and remembers which day of the month it belongs to
  _setRepeat(todo) {
    if (!todo.repeat) {
      delete todo.repeatDay;
      return;
    }
    if (!DATE.test(todo.dueDate)) todo.dueDate = today();
    todo.repeatDay = Number(todo.dueDate.slice(8));
  }

  /** Finishing a repeating to-do puts the next one on the list; reopening it takes that back. */
  _afterDone(todo, wasDone, day) {
    if (todo.done && !wasDone && todo.repeat) {
      const ts = nowIso();
      const { submission, next, ...copy } = todo;
      const following = { ...copy, id: makeId('todo'), done: false, dueDate: nextDue(todo.dueDate, todo.repeat, todo.repeatDay, DATE.test(day || '') ? day : today()), createdAt: ts, updatedAt: ts };
      this.state.todos.unshift(following);
      todo.next = { id: following.id, repeat: todo.repeat, dueDate: following.dueDate };
      todo.repeat = '';
    } else if (!todo.done && wasDone && todo.next) {
      const idx = this.state.todos.findIndex((t) => t.id === todo.next.id);
      const following = this.state.todos[idx];
      if (following && !following.done && following.updatedAt === following.createdAt) {
        this.state.todos.splice(idx, 1);
        todo.repeat = todo.next.repeat;
      }
      delete todo.next;
    }
  }

  async updateTodo(id, patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const todo = this.state.todos.find((t) => t.id === id);
      if (!todo) {
        throw Object.assign(new Error('To-do not found'), { statusCode: 404 });
      }
      const userId = this._resolveUserId(actorId || patch.userId);
      if (typeof patch.title === 'string' && patch.title.trim()) {
        todo.title = patch.title.trim().slice(0, 240);
      }
      const wasDone = todo.done;
      const assignedBefore = todo.assigneeId;
      if (typeof patch.done === 'boolean') {
        todo.done = patch.done;
      }
      if (patch.projectId) {
        todo.projectId = this._resolveProjectId(patch.projectId);
      }
      if (['low', 'medium', 'high'].includes(patch.priority)) {
        todo.priority = patch.priority;
      }
      if (patch.assigneeId !== undefined) {
        todo.assigneeId =
          patch.assigneeId && this.state.users.some((u) => u.id === patch.assigneeId)
            ? patch.assigneeId
            : '';
      }
      if (typeof patch.dueDate === 'string') {
        todo.dueDate = patch.dueDate.slice(0, 20);
        if (!todo.dueDate) todo.repeat = ''; // no date, nothing to repeat from
      }
      if (patch.repeat !== undefined) todo.repeat = cleanRepeat(patch.repeat);
      if (patch.repeat !== undefined || typeof patch.dueDate === 'string') this._setRepeat(todo);
      this._afterDone(todo, wasDone, patch.today);
      if (todo.assigneeId !== assignedBefore) this._alert(todo.assigneeId, userId, { kind: 'assigned', text: todo.title, projectId: todo.projectId, panel: 'todos' });
      todo.updatedBy = userId;
      todo.updatedAt = nowIso();
      const verb = typeof patch.done === 'boolean' ? (todo.done ? 'completed' : 'reopened') : 'updated';
      this._recordActivity(userId, verb, 'todo', `${verb === 'completed' ? 'Completed' : verb === 'reopened' ? 'Reopened' : 'Updated'} task "${todo.title}"`);
      await this._persist();
      return structuredClone(todo);
    });
  }

  async deleteTodo(id, actorId) {
    return this._enqueueWrite(async () => {
      const idx = this.state.todos.findIndex((t) => t.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('To-do not found'), { statusCode: 404 });
      }
      const [removed] = this.state.todos.splice(idx, 1);
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'todo', `Deleted task "${removed.title}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  // Images
  async createImage({ filename, mimeType, buffer, caption, tags, projectId }, actorId) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw Object.assign(new Error('Image data is required'), { statusCode: 400 });
    }
    const allowedMime = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/jpg': '.jpg',
      'image/gif': '.gif',
      'image/webp': '.webp',
      'image/svg+xml': '.svg',
    };
    const ext = allowedMime[String(mimeType || '').toLowerCase()];
    if (!ext) {
      throw Object.assign(new Error('Unsupported image format. Use PNG, JPG, GIF, WebP, or SVG.'), { statusCode: 400 });
    }
    if (buffer.length > 10 * 1024 * 1024) {
      throw Object.assign(new Error('Image exceeds 10 MB limit'), { statusCode: 413 });
    }
    const id = makeId('img');
    const safeBase = path
      .basename(String(filename || 'image'), path.extname(String(filename || '')))
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40) || 'image';
    const storedName = `${id}_${safeBase}${ext}`;
    const filePath = path.join(this.uploadsDir, storedName);
    await fsp.writeFile(filePath, buffer);

    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      const resolvedProjId = this._resolveProjectId(projectId);
      const ts = nowIso();
      const image = {
        id,
        projectId: resolvedProjId,
        storedName,
        originalName: String(filename || storedName).slice(0, 120),
        mimeType: String(mimeType).toLowerCase(),
        size: buffer.length,
        url: `/uploads/${storedName}`,
        caption: String(caption || '').trim().slice(0, 240),
        tags: this._normalizeTags(tags),
        createdBy: userId,
        createdAt: ts,
      };
      this.state.images.unshift(image);
      this._recordActivity(userId, 'uploaded', 'image', `Pinned image "${image.caption || image.originalName}"`);
      await this._persist();
      return structuredClone(image);
    });
  }

  async updateImage(id, patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const image = this.state.images.find((img) => img.id === id);
      if (!image) {
        throw Object.assign(new Error('Image not found'), { statusCode: 404 });
      }
      const userId = this._resolveUserId(actorId);
      if (typeof patch.caption === 'string') {
        image.caption = patch.caption.trim().slice(0, 240);
      }
      if (patch.tags !== undefined) {
        image.tags = this._normalizeTags(patch.tags);
      }
      this._recordActivity(userId, 'updated', 'image', `Updated image "${image.caption || image.originalName}"`);
      await this._persist();
      return structuredClone(image);
    });
  }

  async deleteImage(id, actorId) {
    return this._enqueueWrite(async () => {
      const idx = this.state.images.findIndex((img) => img.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Image not found'), { statusCode: 404 });
      }
      const [removed] = this.state.images.splice(idx, 1);
      const filePath = path.join(this.uploadsDir, path.basename(removed.storedName));
      await fsp.unlink(filePath).catch(() => {});
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'image', `Removed image "${removed.caption || removed.originalName}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  // Accounts Ledger
  _resolveBookId(bookId) {
    if (bookId && this.state.books.some((b) => b.id === bookId)) {
      return bookId;
    }
    return this.state.books[0]?.id || 'book_main';
  }

  async createBook(payload = {}, actorId) {
    const cleanName = String(payload.name || '').trim().slice(0, 50);
    if (!cleanName) {
      throw Object.assign(new Error('Book name is required'), { statusCode: 400 });
    }
    return this._enqueueWrite(async () => {
      const dup = this.state.books.find((b) => b.name.toLowerCase() === cleanName.toLowerCase());
      if (dup) {
        throw Object.assign(new Error('A book with that name already exists'), { statusCode: 409 });
      }
      const userId = this._resolveUserId(actorId);
      const words = cleanName.split(/\s+/).filter(Boolean);
      const defaultIcon = words.length >= 2
        ? (words[0][0] + words[1][0]).toUpperCase()
        : cleanName.slice(0, 2).toUpperCase();
      const book = {
        id: makeId('book'),
        name: cleanName,
        color: /^#[0-9a-fA-F]{6}$/.test(String(payload.color || ''))
          ? payload.color
          : PROJECT_COLORS[this.state.books.length % PROJECT_COLORS.length],
        icon: String(payload.icon || defaultIcon).trim().slice(0, 3).toUpperCase() || defaultIcon,
        createdBy: userId,
        createdAt: nowIso(),
      };
      this.state.books.push(book);
      this._recordActivity(userId, 'created', 'book', `Added account book "${book.name}"`);
      await this._persist();
      return structuredClone(book);
    });
  }

  async deleteBook(id, actorId) {
    return this._enqueueWrite(async () => {
      if (this.state.books.length <= 1) {
        throw Object.assign(new Error('Cannot delete the last remaining book'), { statusCode: 400 });
      }
      const idx = this.state.books.findIndex((b) => b.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Book not found'), { statusCode: 404 });
      }
      const [removed] = this.state.books.splice(idx, 1);
      const fallbackBookId = this.state.books[0].id;
      for (const entry of this.state.accounts) {
        if (entry.bookId === id) entry.bookId = fallbackBookId;
      }
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'book', `Deleted account book "${removed.name}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  async createAccountEntry(payload = {}, actorId) {
    const debitAccount = String(payload.debitAccount || '').trim().slice(0, 60);
    const creditAccount = String(payload.creditAccount || '').trim().slice(0, 60);
    const lf = String(payload.lf || '').trim().slice(0, 20);
    const rawTitle = String(payload.title || '').trim().slice(0, 160);
    const hasDoubleEntry = Boolean(debitAccount && creditAccount);
    const title = rawTitle || (hasDoubleEntry ? `${debitAccount} to ${creditAccount}` : '');
    const type = ['income', 'expense', 'journal'].includes(payload.type)
      ? payload.type
      : (hasDoubleEntry ? 'journal' : '');
    const amount = Number(payload.amount);
    if (!title) {
      throw Object.assign(new Error('Account description is required'), { statusCode: 400 });
    }
    if (!type) {
      throw Object.assign(new Error('Entry type must be "income" or "expense"'), { statusCode: 400 });
    }
    if (type === 'journal' && !hasDoubleEntry) {
      throw Object.assign(new Error('Debit and credit accounts are required for journal entries'), { statusCode: 400 });
    }
    if (hasDoubleEntry && debitAccount.toLowerCase() === creditAccount.toLowerCase()) {
      throw Object.assign(new Error('Debit and credit accounts must be different'), { statusCode: 400 });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw Object.assign(new Error('Amount must be a positive number'), { statusCode: 400 });
    }

    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId || payload.userId);
      const projectId = this._resolveProjectId(payload.projectId);
      const bookId = this._resolveBookId(payload.bookId);
      const memberId = payload.memberId && this.state.users.some((u) => u.id === payload.memberId)
        ? payload.memberId
        : userId;
      const ts = nowIso();
      const entry = {
        id: makeId('acc'),
        projectId,
        bookId,
        type,
        debitAccount,
        creditAccount,
        lf,
        title,
        amount: Math.round(amount * 100) / 100,
        category: String(payload.category || 'General').trim().slice(0, 40) || 'General',
        memberId,
        date: typeof payload.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.date)
          ? payload.date
          : ts.slice(0, 10),
        notes: String(payload.notes || '').trim().slice(0, 500),
        createdBy: userId,
        updatedBy: userId,
        createdAt: ts,
        updatedAt: ts,
      };
      this.state.accounts.unshift(entry);
      this._recordActivity(
        userId,
        'recorded',
        'account',
        `Wrote ${entry.type === 'journal' ? `${entry.debitAccount} Dr / ${entry.creditAccount} Cr` : entry.type} "${entry.title}" (${entry.amount.toFixed(2)}) in account book`
      );
      await this._persist();
      return structuredClone(entry);
    });
  }

  async updateAccountEntry(id, patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const entry = this.state.accounts.find((a) => a.id === id);
      if (!entry) {
        throw Object.assign(new Error('Account entry not found'), { statusCode: 404 });
      }
      const userId = this._resolveUserId(actorId || patch.userId);
      if (typeof patch.title === 'string' && patch.title.trim()) {
        entry.title = patch.title.trim().slice(0, 160);
      }
      if (['income', 'expense', 'journal'].includes(patch.type)) {
        entry.type = patch.type;
      }
      if (typeof patch.debitAccount === 'string') {
        entry.debitAccount = patch.debitAccount.trim().slice(0, 60);
      }
      if (typeof patch.creditAccount === 'string') {
        entry.creditAccount = patch.creditAccount.trim().slice(0, 60);
      }
      if (entry.debitAccount && entry.creditAccount && entry.debitAccount.toLowerCase() === entry.creditAccount.toLowerCase()) {
        throw Object.assign(new Error('Debit and credit accounts must be different'), { statusCode: 400 });
      }
      if (typeof patch.lf === 'string') {
        entry.lf = patch.lf.trim().slice(0, 20);
      }
      if (patch.amount !== undefined) {
        const amt = Number(patch.amount);
        if (!Number.isFinite(amt) || amt <= 0) {
          throw Object.assign(new Error('Amount must be a positive number'), { statusCode: 400 });
        }
        entry.amount = Math.round(amt * 100) / 100;
      }
      if (typeof patch.category === 'string') {
        entry.category = patch.category.trim().slice(0, 40) || 'General';
      }
      if (patch.memberId && this.state.users.some((u) => u.id === patch.memberId)) {
        entry.memberId = patch.memberId;
      }
      if (typeof patch.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(patch.date)) {
        entry.date = patch.date;
      }
      if (typeof patch.notes === 'string') {
        entry.notes = patch.notes.trim().slice(0, 500);
      }
      if (patch.projectId) {
        entry.projectId = this._resolveProjectId(patch.projectId);
      }
      entry.updatedBy = userId;
      entry.updatedAt = nowIso();
      this._recordActivity(userId, 'updated', 'account', `Updated account book entry "${entry.title}"`);
      await this._persist();
      return structuredClone(entry);
    });
  }

  async deleteAccountEntry(id, actorId) {
    return this._enqueueWrite(async () => {
      const idx = this.state.accounts.findIndex((a) => a.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Account entry not found'), { statusCode: 404 });
      }
      const [removed] = this.state.accounts.splice(idx, 1);
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'account', `Removed account book entry "${removed.title}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  // Schedule
  async createScheduleItem(payload = {}, actorId) {
    const title = String(payload.title || '').trim().slice(0, 120);
    if (!title) {
      throw Object.assign(new Error('Schedule title is required'), { statusCode: 400 });
    }
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId || payload.userId);
      const projectId = this._resolveProjectId(payload.projectId);
      const ts = nowIso();
      const item = {
        id: makeId('sch'),
        projectId,
        date: typeof payload.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.date)
          ? payload.date
          : ts.slice(0, 10),
        time: typeof payload.time === 'string' && /^\d{2}:\d{2}$/.test(payload.time)
          ? payload.time
          : '10:00',
        title,
        subtitle: String(payload.subtitle || '').trim().slice(0, 200),
        repeat: cleanRepeat(payload.repeat),
        createdBy: userId,
        createdAt: ts,
      };
      item.endTime = cleanEnd(payload.endTime, item.time);
      this.state.schedule.push(item);
      this._recordActivity(userId, 'scheduled', 'schedule', `Scheduled "${item.title}" at ${item.time}`);
      await this._persist();
      return structuredClone(item);
    });
  }

  /**
   * Change an event. For one that repeats, say which occurrence was being looked at:
   * { only: date } changes just that one, { from: date } changes every one.
   */
  async updateScheduleItem(id, patch = {}, actorId) {
    return this._enqueueWrite(async () => {
      const series = this.state.schedule.find((s) => s.id === id);
      if (!series) {
        throw Object.assign(new Error('Event not found'), { statusCode: 404 });
      }
      if (patch.title !== undefined && !String(patch.title).trim()) {
        throw Object.assign(new Error('Give the event a title'), { statusCode: 400 });
      }
      const seen = series.repeat && (patch.only || patch.from);
      if (seen && !occurrences(series, String(seen), String(seen)).length) {
        throw Object.assign(new Error('That event has moved or was deleted'), { statusCode: 404 });
      }
      let item = series;
      // Bringing back what was cancelled
      if (patch.unskip) series.skip = (series.skip || []).filter((d) => d !== patch.unskip);
      if (typeof patch.repeatUntil === 'string') series.repeatUntil = DATE.test(patch.repeatUntil) ? patch.repeatUntil : '';
      if (series.repeat && patch.only) {
        series.skip = [...(series.skip || []), patch.only];
        item = { ...series, id: makeId('sch'), date: patch.only, repeat: '', createdAt: nowIso() };
        delete item.skip;
        delete item.repeatUntil;
        this.state.schedule.push(item);
      }
      if (typeof patch.title === 'string') item.title = patch.title.trim().slice(0, 120);
      if (typeof patch.subtitle === 'string') item.subtitle = patch.subtitle.trim().slice(0, 200);
      if (patch.projectId) item.projectId = this._resolveProjectId(patch.projectId);

      const date = DATE.test(String(patch.date || '')) ? patch.date : '';
      const repeat = patch.only || patch.repeat === undefined ? item.repeat || '' : cleanRepeat(patch.repeat);
      if (repeat !== (item.repeat || '')) {
        item.repeat = repeat;
        if (date) item.date = date;
        delete item.skip;
        delete item.repeatUntil;
      } else if (item.repeat && patch.from) {
        // Moving one of a series to another day moves them all by the same number of days
        const days = date ? Math.round((fromIso(date) - fromIso(patch.from)) / 86400000) : 0;
        const shift = (d) => iso(addDays(fromIso(d), days));
        if (days) {
          item.date = shift(item.date);
          if (item.skip) item.skip = item.skip.map(shift);
          if (item.repeatUntil) item.repeatUntil = shift(item.repeatUntil);
        }
      } else if (date) item.date = date;

      if (TIME.test(String(patch.time || ''))) item.time = patch.time;
      item.endTime = cleanEnd(patch.endTime === undefined ? item.endTime : patch.endTime, item.time);
      const userId = this._resolveUserId(actorId);
      item.updatedBy = userId;
      item.updatedAt = nowIso();
      this._recordActivity(userId, 'updated', 'schedule', `Changed "${item.title}"`);
      await this._persist();
      return structuredClone(item);
    });
  }

  /** { only: date } cancels one occurrence, { from: date } that one and everything after it. */
  async deleteScheduleItem(id, actorId, { only = '', from = '' } = {}) {
    return this._enqueueWrite(async () => {
      const idx = this.state.schedule.findIndex((s) => s.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Schedule item not found'), { statusCode: 404 });
      }
      const item = this.state.schedule[idx];
      if (item.repeat && (DATE.test(only) || (DATE.test(from) && from > item.date))) {
        if (only) item.skip = [...new Set([...(item.skip || []), only])];
        else item.repeatUntil = iso(addDays(fromIso(from), -1));
        this._recordActivity(this._resolveUserId(actorId), 'updated', 'schedule', `Cancelled ${only ? 'one' : 'the rest'} of "${item.title}"`);
        await this._persist();
        return { id, item: structuredClone(item) };
      }
      const [removed] = this.state.schedule.splice(idx, 1);
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'schedule', `Removed schedule "${removed.title}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  // Reels (Watch Together)
  _parseReelUrl(rawUrl) {
    let parsed;
    try {
      parsed = new URL(String(rawUrl || '').trim());
    } catch {
      throw Object.assign(new Error('Please enter a valid video or reel URL'), { statusCode: 400 });
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw Object.assign(new Error('Only HTTP/HTTPS URLs are supported'), { statusCode: 400 });
    }
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();

    // YouTube Shorts / Watch / youtu.be
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const shortsMatch = parsed.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{6,})/);
      const vParam = parsed.searchParams.get('v');
      const vid = shortsMatch ? shortsMatch[1] : vParam;
      if (vid) {
        return {
          sourceType: 'youtube',
          url: `https://www.youtube.com/embed/${vid}?enablejsapi=1&playsinline=1`,
          originalUrl: parsed.toString(),
        };
      }
    }
    if (host === 'youtu.be') {
      const vid = parsed.pathname.slice(1).split('/')[0];
      if (vid) {
        return {
          sourceType: 'youtube',
          url: `https://www.youtube.com/embed/${vid}?enablejsapi=1&playsinline=1`,
          originalUrl: parsed.toString(),
        };
      }
    }

    // Vimeo
    if (host === 'vimeo.com') {
      const vimeoMatch = parsed.pathname.match(/^\/(\d+)/);
      if (vimeoMatch) {
        return {
          sourceType: 'embed',
          url: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
          originalUrl: parsed.toString(),
        };
      }
    }

    // Instagram Reel / Post
    if (host === 'instagram.com') {
      const igMatch = parsed.pathname.match(/^\/(reel|reels|p)\/([a-zA-Z0-9_-]+)/);
      if (igMatch) {
        return {
          sourceType: 'embed',
          url: `https://www.instagram.com/reel/${igMatch[2]}/embed/`,
          originalUrl: parsed.toString(),
        };
      }
    }

    // Direct video URL
    return {
      sourceType: 'video',
      url: parsed.toString(),
      originalUrl: parsed.toString(),
    };
  }

  async createReelUpload({ filename, mimeType, buffer, title, projectId }, actorId) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw Object.assign(new Error('Video file data is required'), { statusCode: 400 });
    }
    const allowedVideo = {
      'video/mp4': '.mp4',
      'video/webm': '.webm',
      'video/ogg': '.ogv',
      'video/quicktime': '.mov',
    };
    const cleanMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
    const ext = allowedVideo[cleanMime];
    if (!ext) {
      throw Object.assign(new Error('Unsupported video format. Use MP4, WebM, MOV, or OGG.'), { statusCode: 400 });
    }
    if (buffer.length > 50 * 1024 * 1024) {
      throw Object.assign(new Error('Video exceeds 50 MB limit'), { statusCode: 413 });
    }

    const id = makeId('reel');
    const safeBase = path
      .basename(String(filename || 'reel'), path.extname(String(filename || '')))
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40) || 'reel';
    const storedName = `${id}_${safeBase}${ext}`;
    const filePath = path.join(this.uploadsDir, storedName);
    await fsp.writeFile(filePath, buffer);

    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      const resolvedProjId = this._resolveProjectId(projectId);
      const ts = nowIso();
      const reel = {
        id,
        projectId: resolvedProjId,
        title: String(title || '').trim().slice(0, 120) || String(filename || 'Uploaded Reel').slice(0, 120),
        sourceType: 'upload',
        url: `/uploads/${storedName}`,
        originalUrl: '',
        storedName,
        originalName: String(filename || storedName).slice(0, 120),
        mimeType: cleanMime,
        size: buffer.length,
        createdBy: userId,
        createdAt: ts,
      };
      this.state.reels.unshift(reel);
      if (!this.state.reelStates[resolvedProjId]) {
        this.state.reelStates[resolvedProjId] = {
          activeReelId: reel.id,
          playing: false,
          currentTime: 0,
          updatedAt: ts,
          updatedBy: userId,
        };
      }
      this._recordActivity(userId, 'added', 'reel', `Added reel "${reel.title}" to Watch Together`);
      await this._persist();
      return structuredClone(reel);
    });
  }

  async createReelLink({ url, title, projectId }, actorId) {
    const parsed = this._parseReelUrl(url);
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      const resolvedProjId = this._resolveProjectId(projectId);
      const ts = nowIso();
      const reel = {
        id: makeId('reel'),
        projectId: resolvedProjId,
        title: String(title || '').trim().slice(0, 120) || 'Shared Reel',
        sourceType: parsed.sourceType,
        url: parsed.url,
        originalUrl: parsed.originalUrl,
        storedName: '',
        originalName: '',
        mimeType: '',
        size: 0,
        createdBy: userId,
        createdAt: ts,
      };
      this.state.reels.unshift(reel);
      if (!this.state.reelStates[resolvedProjId]) {
        this.state.reelStates[resolvedProjId] = {
          activeReelId: reel.id,
          playing: false,
          currentTime: 0,
          updatedAt: ts,
          updatedBy: userId,
        };
      }
      this._recordActivity(userId, 'added', 'reel', `Shared reel link "${reel.title}"`);
      await this._persist();
      return structuredClone(reel);
    });
  }

  async updateReelSync({ projectId, activeReelId, playing, currentTime }, actorId) {
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      const resolvedProjId = this._resolveProjectId(projectId);
      const prev = this.state.reelStates[resolvedProjId] || {
        activeReelId: '',
        playing: false,
        currentTime: 0,
      };
      const nextReelId = typeof activeReelId === 'string' && this.state.reels.some((r) => r.id === activeReelId)
        ? activeReelId
        : prev.activeReelId;
      const nextState = {
        projectId: resolvedProjId,
        activeReelId: nextReelId,
        playing: typeof playing === 'boolean' ? playing : prev.playing,
        currentTime: Number.isFinite(Number(currentTime)) && Number(currentTime) >= 0
          ? Math.round(Number(currentTime) * 100) / 100
          : prev.currentTime,
        updatedAt: nowIso(),
        updatedBy: userId,
      };
      this.state.reelStates[resolvedProjId] = nextState;
      await this._persist();
      return structuredClone(nextState);
    });
  }

  async deleteReel(id, actorId) {
    return this._enqueueWrite(async () => {
      const idx = this.state.reels.findIndex((r) => r.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Reel not found'), { statusCode: 404 });
      }
      const [removed] = this.state.reels.splice(idx, 1);
      if (removed.storedName) {
        const filePath = path.join(this.uploadsDir, path.basename(removed.storedName));
        await fsp.unlink(filePath).catch(() => {});
      }
      const projState = this.state.reelStates[removed.projectId];
      if (projState && projState.activeReelId === removed.id) {
        const fallback = this.state.reels.find((r) => r.projectId === removed.projectId);
        this.state.reelStates[removed.projectId] = {
          projectId: removed.projectId,
          activeReelId: fallback ? fallback.id : '',
          playing: false,
          currentTime: 0,
          updatedAt: nowIso(),
          updatedBy: this._resolveUserId(actorId),
        };
      }
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'reel', `Removed reel "${removed.title}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  // Documents Pool
  async createDocument({ filename, mimeType, buffer, title, projectId }, actorId) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw Object.assign(new Error('Document file data is required'), { statusCode: 400 });
    }
    if (buffer.length > 25 * 1024 * 1024) {
      throw Object.assign(new Error('Document exceeds 25 MB limit'), { statusCode: 413 });
    }
    const id = makeId('doc');
    const rawExt = path.extname(String(filename || '')).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10) || '.bin';
    const safeBase = path
      .basename(String(filename || 'document'), path.extname(String(filename || '')))
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40) || 'document';
    const storedName = `${id}_${safeBase}${rawExt}`;
    const filePath = path.join(this.uploadsDir, storedName);
    await fsp.writeFile(filePath, buffer);

    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      const resolvedProjId = this._resolveProjectId(projectId);
      const ts = nowIso();
      const doc = {
        id,
        projectId: resolvedProjId,
        storedName,
        originalName: String(filename || storedName).slice(0, 140),
        title: String(title || '').trim().slice(0, 140) || String(filename || 'Document').slice(0, 140),
        mimeType: String(mimeType || 'application/octet-stream').slice(0, 120),
        ext: rawExt.replace(/^\./, '').toUpperCase() || 'FILE',
        size: buffer.length,
        url: `/uploads/${storedName}`,
        createdBy: userId,
        createdAt: ts,
      };
      this.state.documents.unshift(doc);
      this._recordActivity(userId, 'uploaded', 'document', `Uploaded document "${doc.title}"`);
      await this._persist();
      return structuredClone(doc);
    });
  }

  async deleteDocument(id, actorId) {
    return this._enqueueWrite(async () => {
      const idx = this.state.documents.findIndex((d) => d.id === id);
      if (idx === -1) {
        throw Object.assign(new Error('Document not found'), { statusCode: 404 });
      }
      const [removed] = this.state.documents.splice(idx, 1);
      const filePath = path.join(this.uploadsDir, path.basename(removed.storedName));
      await fsp.unlink(filePath).catch(() => {});
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'deleted', 'document', `Removed document "${removed.title}"`);
      await this._persist();
      return { id: removed.id };
    });
  }

  // Interactive Whiteboard Shapes & Strokes
  async addWhiteboardItem(projectId, payload = {}, actorId) {
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      const resolvedProjId = this._resolveProjectId(projectId);
      if (!Array.isArray(this.state.whiteboard[resolvedProjId])) {
        this.state.whiteboard[resolvedProjId] = [];
      }
      const allowedTypes = ['pen', 'eraser', 'rect', 'circle', 'line', 'arrow', 'text', 'diamond'];
      const type = allowedTypes.includes(payload.type) ? payload.type : 'pen';
      const item = {
        id: makeId('wb'),
        type,
        color: /^#[0-9a-fA-F]{6}$/.test(String(payload.color || '')) ? payload.color : '#22272a',
        fill: typeof payload.fill === 'string' ? payload.fill.slice(0, 30) : 'transparent',
        width: Math.max(1, Math.min(28, Number(payload.width) || 3)),
        x1: Number(payload.x1) || 0,
        y1: Number(payload.y1) || 0,
        x2: Number(payload.x2) || 0,
        y2: Number(payload.y2) || 0,
        points: Array.isArray(payload.points) ? payload.points.slice(0, 1500) : [],
        text: typeof payload.text === 'string' ? payload.text.slice(0, 200) : '',
        createdBy: userId,
        createdAt: nowIso(),
      };
      this.state.whiteboard[resolvedProjId].push(item);
      if (this.state.whiteboard[resolvedProjId].length > 500) {
        this.state.whiteboard[resolvedProjId] = this.state.whiteboard[resolvedProjId].slice(-500);
      }
      await this._persist();
      return structuredClone(item);
    });
  }

  async undoWhiteboardItem(projectId, actorId) {
    return this._enqueueWrite(async () => {
      const resolvedProjId = this._resolveProjectId(projectId);
      const items = this.state.whiteboard[resolvedProjId];
      if (!Array.isArray(items) || items.length === 0) {
        return { removedId: null };
      }
      const removed = items.pop();
      await this._persist();
      return { removedId: removed.id, actorId: this._resolveUserId(actorId) };
    });
  }

  async clearWhiteboard(projectId, actorId) {
    return this._enqueueWrite(async () => {
      const resolvedProjId = this._resolveProjectId(projectId);
      this.state.whiteboard[resolvedProjId] = [];
      const userId = this._resolveUserId(actorId);
      this._recordActivity(userId, 'cleared', 'whiteboard', 'Cleared center whiteboard canvas');
      await this._persist();
      return { cleared: true };
    });
  }

  // Workflow designer: one node/edge graph per project, saved whole
  async saveWorkflow(projectId, payload = {}, actorId) {
    return this._enqueueWrite(async () => {
      const userId = this._resolveUserId(actorId);
      const resolvedProjId = this._resolveProjectId(projectId);
      const kinds = ['start', 'task', 'decision', 'review', 'end'];
      const nodes = (Array.isArray(payload.nodes) ? payload.nodes : []).slice(0, 200).map((n) => ({
        id: String(n.id || makeId('wfn')).slice(0, 40),
        kind: kinds.includes(n.kind) ? n.kind : 'task',
        label: String(n.label || '').slice(0, 80),
        assigneeId: n.assigneeId ? String(n.assigneeId).slice(0, 40) : '',
        status: ['todo', 'doing', 'done'].includes(n.status) ? n.status : 'todo',
        x: Math.max(0, Math.min(4000, Number(n.x) || 0)),
        y: Math.max(0, Math.min(4000, Number(n.y) || 0)),
      }));
      const ids = new Set(nodes.map((n) => n.id));
      const edges = (Array.isArray(payload.edges) ? payload.edges : [])
        .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
        .slice(0, 400)
        .map((e) => ({ from: String(e.from), to: String(e.to) }));
      this.state.workflows[resolvedProjId] = { nodes, edges, updatedBy: userId, updatedAt: nowIso() };
      await this._persist();
      return structuredClone(this.state.workflows[resolvedProjId]);
    });
  }
}

require('./collab').install(WorkspaceStore);

module.exports = {
  WorkspaceStore,
  createBlankWorkspaceData,
  USER_COLORS,
  PROJECT_COLORS,
};
