const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

// Accounts, login sessions and the registry of workspaces (who owns / belongs to which).
// Workspace content itself lives in one WorkspaceStore per workspace.

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const AVATAR_COLORS = ['#2563eb', '#059669', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#4f46e5'];

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function makeInviteCode() {
  // 8 chars, no look-alike characters
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/** One-time code that lets someone back in without their password. Only its hash is stored. */
function makeRecoveryCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const chars = Array.from(crypto.randomBytes(20), (b) => alphabet[b % alphabet.length]).join('');
  return chars.match(/.{5}/g).join('-');
}

function hashRecoveryCode(code) {
  return hashToken(String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
}

function cleanPassword(password) {
  const pass = String(password || '');
  if (pass.length < 8) throw httpError(400, 'Password must be at least 8 characters');
  if (pass.length > 200) throw httpError(400, 'Password must be 200 characters or fewer');
  return pass;
}

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await scryptAsync(password, salt);
  return `${salt}:${key.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [salt, keyHex] = String(stored || '').split(':');
  if (!salt || !keyHex) return false;
  const key = await scryptAsync(password, salt);
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && crypto.timingSafeEqual(expected, key);
}

function publicAccount(account) {
  if (!account) return null;
  return { id: account.id, email: account.email, name: account.name, color: account.color, createdAt: account.createdAt, hasRecoveryCode: Boolean(account.recoveryHash) };
}

class AuthStore {
  constructor(dataDir, { legacyStoreFile } = {}) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'auth.json');
    this.blobPath = 'common-ground/auth.json';
    this.legacyStoreFile = legacyStoreFile;
    this.blobETag = null;
    this.state = null;
    this._writeQueue = Promise.resolve();
  }

  async init() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    let raw = null;
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const { get } = require('@vercel/blob');
      const blob = await get(this.blobPath, { access: 'private' });
      if (blob) {
        raw = await new Response(blob.stream).text();
        this.blobETag = blob.blob.etag;
      }
    } else {
      raw = await fsp.readFile(this.file, 'utf8').catch((err) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
    }
    const parsed = raw ? JSON.parse(raw) : {};
    this.state = {
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
      workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [],
    };

    // The data that existed before logins becomes the first workspace ("ws_main").
    // It has no owner until the first person signs up.
    if (!this.state.workspaces.some((w) => w.id === 'ws_main') && (await this._legacyExists())) {
      this.state.workspaces.push({
        id: 'ws_main',
        name: 'Common Ground',
        ownerAccountId: null,
        inviteCode: makeInviteCode(),
        members: [],
        legacy: true,
        createdAt: nowIso(),
      });
      await this._persist();
    }
    if (!raw) await this._persist();
  }

  async _legacyExists() {
    if (!this.legacyStoreFile) return false;
    if (process.env.BLOB_READ_WRITE_TOKEN) return true;
    try {
      await fsp.access(this.legacyStoreFile);
      return true;
    } catch {
      return false;
    }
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
        ...(this.blobETag ? { ifMatch: this.blobETag } : {}),
        contentType: 'application/json; charset=utf-8',
      });
      this.blobETag = blob.etag;
      return;
    }
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, payload, 'utf8');
    await fsp.rename(tmp, this.file);
  }

  // ---------- Accounts ----------
  async register({ email, name, password }) {
    const cleanEmail = String(email || '').trim().toLowerCase().slice(0, 120);
    const cleanName = String(name || '').trim().slice(0, 40);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw httpError(400, 'Enter a valid email address');
    if (!cleanName) throw httpError(400, 'Name is required');
    const passHash = await hashPassword(cleanPassword(password));
    const recoveryCode = makeRecoveryCode();
    return this._enqueueWrite(async () => {
      if (this.state.accounts.some((a) => a.email === cleanEmail)) {
        throw httpError(409, 'An account with that email already exists');
      }
      const account = {
        id: makeId('acc'),
        email: cleanEmail,
        name: cleanName,
        color: AVATAR_COLORS[this.state.accounts.length % AVATAR_COLORS.length],
        passHash,
        recoveryHash: hashRecoveryCode(recoveryCode),
        createdAt: nowIso(),
      };
      this.state.accounts.push(account);
      await this._persist();
      return { ...publicAccount(account), recoveryCode };
    });
  }

  async login({ email, password }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const account = this.state.accounts.find((a) => a.email === cleanEmail);
    // Always run scrypt so response time does not reveal whether the email exists
    const ok = await verifyPassword(String(password || ''), account ? account.passHash : 'aa:bb');
    if (!account || !ok) throw httpError(401, 'Wrong email or password');
    return publicAccount(account);
  }

  async _requirePassword(accountId, password) {
    const account = this.state.accounts.find((a) => a.id === accountId);
    if (!account || !(await verifyPassword(String(password || ''), account.passHash))) {
      throw httpError(403, 'That is not your current password');
    }
    return account;
  }

  /** Log an account out everywhere, except the session that holds keepToken. */
  _dropSessions(accountId, keepToken) {
    const keep = keepToken ? hashToken(keepToken) : '';
    for (const [key, s] of Object.entries(this.state.sessions)) {
      if (s.accountId === accountId && key !== keep) delete this.state.sessions[key];
    }
  }

  async changePassword(accountId, { currentPassword, newPassword }, keepToken) {
    const account = await this._requirePassword(accountId, currentPassword);
    const checkedHash = account.passHash;
    const passHash = await hashPassword(cleanPassword(newPassword));
    return this._enqueueWrite(async () => {
      if (account.passHash !== checkedHash) throw httpError(409, 'Your password was just changed somewhere else');
      account.passHash = passHash;
      this._dropSessions(accountId, keepToken);
      await this._persist();
    });
  }

  /** Makes a new recovery code; the old one stops working. The code itself is returned once and never stored. */
  async createRecoveryCode(accountId, password) {
    await this._requirePassword(accountId, password);
    return this.issueRecoveryCode(accountId);
  }

  async issueRecoveryCode(accountId) {
    const code = makeRecoveryCode();
    return this._enqueueWrite(async () => {
      const account = this.state.accounts.find((a) => a.id === accountId);
      if (!account) throw httpError(404, 'Account not found');
      account.recoveryHash = hashRecoveryCode(code);
      await this._persist();
      return code;
    });
  }

  async resetPassword({ email, code, newPassword }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    // Hash first so a wrong code and an unknown email take the same time and read the same
    const passHash = await hashPassword(cleanPassword(newPassword));
    const recoveryCode = makeRecoveryCode();
    return this._enqueueWrite(async () => {
      const account = this.state.accounts.find((a) => a.email === cleanEmail);
      if (!account?.recoveryHash || account.recoveryHash !== hashRecoveryCode(code)) {
        throw httpError(401, 'That email and recovery code don’t match');
      }
      account.passHash = passHash;
      account.recoveryHash = hashRecoveryCode(recoveryCode); // each code works once
      this._dropSessions(account.id);
      await this._persist();
      return { ...publicAccount(account), recoveryCode };
    });
  }

  getAccount(accountId) {
    return publicAccount(this.state.accounts.find((a) => a.id === accountId));
  }

  async updateAccount(accountId, { name, color }) {
    return this._enqueueWrite(async () => {
      const account = this.state.accounts.find((a) => a.id === accountId);
      if (!account) throw httpError(404, 'Account not found');
      if (typeof name === 'string' && name.trim()) account.name = name.trim().slice(0, 40);
      if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) account.color = color;
      await this._persist();
      return publicAccount(account);
    });
  }

  // ---------- Sessions ----------
  async createSession(accountId) {
    const token = crypto.randomBytes(32).toString('base64url');
    return this._enqueueWrite(async () => {
      const cutoff = Date.now() - SESSION_TTL_MS;
      for (const [key, s] of Object.entries(this.state.sessions)) {
        if (Date.parse(s.createdAt) < cutoff) delete this.state.sessions[key];
      }
      this.state.sessions[hashToken(token)] = { accountId, createdAt: nowIso(), lastWorkspaceId: '' };
      await this._persist();
      return token;
    });
  }

  getSession(token) {
    if (!token) return null;
    const session = this.state.sessions[hashToken(token)];
    if (!session) return null;
    if (Date.parse(session.createdAt) < Date.now() - SESSION_TTL_MS) return null;
    if (!this.state.accounts.some((a) => a.id === session.accountId)) return null;
    return session;
  }

  async deleteSession(token) {
    return this._enqueueWrite(async () => {
      delete this.state.sessions[hashToken(token)];
      await this._persist();
    });
  }

  async rememberWorkspace(token, workspaceId) {
    const session = this.state.sessions[hashToken(token)];
    if (!session || session.lastWorkspaceId === workspaceId) return;
    return this._enqueueWrite(async () => {
      session.lastWorkspaceId = workspaceId;
      await this._persist();
    });
  }

  // ---------- Workspaces ----------
  getWorkspace(workspaceId) {
    return this.state.workspaces.find((w) => w.id === workspaceId) || null;
  }

  getMembership(accountId, workspaceId) {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return null;
    const member = ws.members.find((m) => m.accountId === accountId);
    return member ? { workspace: ws, member } : null;
  }

  listWorkspacesFor(accountId) {
    return this.state.workspaces
      .filter((w) => w.members.some((m) => m.accountId === accountId))
      .map((w) => {
        const member = w.members.find((m) => m.accountId === accountId);
        const isOwner = w.ownerAccountId === accountId;
        return {
          id: w.id,
          name: w.name,
          role: isOwner ? 'owner' : 'member',
          memberCount: w.members.length,
          inviteCode: isOwner ? w.inviteCode : undefined,
          userId: member.userId,
          members: isOwner
            ? w.members.map((m) => ({ ...this.getAccount(m.accountId), userId: m.userId, joinedAt: m.joinedAt, role: m.accountId === w.ownerAccountId ? 'owner' : 'member' }))
            : undefined,
        };
      });
  }

  /** Unowned legacy workspace the next signup should claim, if any. */
  unclaimedLegacyWorkspace() {
    return this.state.workspaces.find((w) => w.legacy && !w.ownerAccountId) || null;
  }

  async createWorkspace(accountId, name) {
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) throw httpError(400, 'Workspace name is required');
    return this._enqueueWrite(async () => {
      const ws = {
        id: makeId('ws'),
        name: cleanName,
        ownerAccountId: accountId,
        inviteCode: makeInviteCode(),
        members: [],
        createdAt: nowIso(),
      };
      this.state.workspaces.push(ws);
      await this._persist();
      return structuredClone(ws);
    });
  }

  async claimWorkspace(workspaceId, accountId) {
    return this._enqueueWrite(async () => {
      const ws = this.getWorkspace(workspaceId);
      if (!ws) throw httpError(404, 'Workspace not found');
      if (ws.ownerAccountId) throw httpError(409, 'Workspace already has an owner');
      ws.ownerAccountId = accountId;
      await this._persist();
      return structuredClone(ws);
    });
  }

  findWorkspaceByInvite(code) {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return null;
    return this.state.workspaces.find((w) => w.inviteCode === clean) || null;
  }

  async addMember(workspaceId, accountId, userId) {
    return this._enqueueWrite(async () => {
      const ws = this.getWorkspace(workspaceId);
      if (!ws) throw httpError(404, 'Workspace not found');
      if (!ws.members.some((m) => m.accountId === accountId)) {
        ws.members.push({ accountId, userId, joinedAt: nowIso() });
        await this._persist();
      }
      return structuredClone(ws);
    });
  }

  async removeMember(workspaceId, accountId) {
    return this._enqueueWrite(async () => {
      const ws = this.getWorkspace(workspaceId);
      if (!ws) throw httpError(404, 'Workspace not found');
      if (ws.ownerAccountId === accountId) throw httpError(400, 'The owner cannot be removed');
      const before = ws.members.length;
      ws.members = ws.members.filter((m) => m.accountId !== accountId);
      if (ws.members.length === before) throw httpError(404, 'Member not found');
      await this._persist();
      return structuredClone(ws);
    });
  }

  async renameWorkspace(workspaceId, name) {
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) return;
    return this._enqueueWrite(async () => {
      const ws = this.getWorkspace(workspaceId);
      if (!ws || ws.name === cleanName) return;
      ws.name = cleanName;
      await this._persist();
    });
  }

  async regenerateInvite(workspaceId) {
    return this._enqueueWrite(async () => {
      const ws = this.getWorkspace(workspaceId);
      if (!ws) throw httpError(404, 'Workspace not found');
      ws.inviteCode = makeInviteCode();
      await this._persist();
      return ws.inviteCode;
    });
  }
}

module.exports = { AuthStore, hashPassword, verifyPassword };
