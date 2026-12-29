const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { WorkspaceStore, createBlankWorkspaceData } = require('./lib/store');
const { AuthStore } = require('./lib/auth');
const office = require('./lib/office');
const agents = require('./lib/agents');
const zlib = require('node:zlib');
const security = require('./lib/http-security');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, err, req) {
  const status = err.statusCode || 500;
  if (status >= 500) {
    console.error(`[error] ${req?.method || ''} ${req?.url || ''}`, err);
  }
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
  // Don't leak internal details (file paths, stack messages) to the browser
  sendJson(res, status, { error: status >= 500 ? 'Something went wrong on our side. Please try again.' : err.message || 'Request failed' });
}

async function readBody(req, maxBytes = 15 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request payload too large'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req, maxBytes = 15 * 1024 * 1024) {
  const buf = await readBody(req, maxBytes);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key) out[key] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

const SESSION_COOKIE = 'cg_session';

/**
 * STUN/TURN servers for calls. STUN alone works on most home/office networks; people behind
 * strict firewalls also need a TURN relay (set TURN_URL/TURN_USERNAME/TURN_CREDENTIAL, or ICE_SERVERS as JSON).
 */
function iceServersFromEnv() {
  if (process.env.ICE_SERVERS) {
    try {
      const parsed = JSON.parse(process.env.ICE_SERVERS);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      console.error('ICE_SERVERS is not valid JSON; using the default STUN server');
    }
  }
  const servers = [{ urls: (process.env.STUN_URL || 'stun:stun.l.google.com:19302').split(',').map((u) => u.trim()) }];
  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL.split(',').map((u) => u.trim()),
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_CREDENTIAL || '',
    });
  }
  return servers;
}
const ICE_SERVERS = iceServersFromEnv();

async function importOfficeFile(store, buffer, filename, projectId, actorId) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  const title = path.basename(String(filename || 'Imported'), ext).slice(0, 140) || 'Imported';
  if (ext === '.docx') {
    const html = await office.docxToHtml(buffer);
    return store.createFile({ kind: 'doc', title, html, projectId, source: filename }, actorId);
  }
  if (ext === '.pptx') {
    const slides = await office.pptxToSlides(buffer, store.uploadsDir);
    return store.createFile({ kind: 'deck', title, slides, projectId, source: filename }, actorId);
  }
  throw Object.assign(new Error('Only .docx (Word) and .pptx (PowerPoint) files can be opened for editing. Older .doc/.ppt files: save them as .docx/.pptx first.'), { statusCode: 400 });
}

function createApp({ dataDir, publicDir }) {
  const uploadsDir = path.join(dataDir, 'uploads');
  const auth = new AuthStore(dataDir, { legacyStoreFile: path.join(dataDir, 'store.json') });
  const limits = {
    loginIp: new security.RateLimiter({ limit: 30, windowMs: 15 * 60 * 1000 }),
    loginAccount: new security.RateLimiter({ limit: 8, windowMs: 15 * 60 * 1000 }),
    register: new security.RateLimiter({ limit: 10, windowMs: 60 * 60 * 1000 }),
    recovery: new security.RateLimiter({ limit: 8, windowMs: 15 * 60 * 1000 }),
    invite: new security.RateLimiter({ limit: 20, windowMs: 15 * 60 * 1000 }),
    api: new security.RateLimiter({ limit: Number(process.env.API_RATE_LIMIT_PER_MINUTE) || 3000, windowMs: 60 * 1000 }),
  };
  const limit = (limiter, key, what) => {
    const wait = limiter.take(key);
    if (wait) throw security.tooMany(wait, what);
  };
  let authReady;
  const ensureReady = () => {
    if (!authReady) {
      authReady = Promise.all([auth.init(), fsp.mkdir(uploadsDir, { recursive: true })]).catch((err) => {
        authReady = null; // try again on the next request instead of failing forever
        throw err;
      });
    }
    return authReady;
  };

  // One WorkspaceStore per workspace, loaded on first use.
  // "ws_main" is the data that existed before logins (data/store.json).
  const stores = new Map();
  function getStore(workspaceId, initialData) {
    if (!stores.has(workspaceId)) {
      const ws =
        workspaceId === 'ws_main'
          ? new WorkspaceStore(dataDir, { uploadsDir })
          : new WorkspaceStore(path.join(dataDir, 'workspaces', workspaceId), {
              uploadsDir,
              blobPath: `common-ground/workspaces/${workspaceId}/store.json`,
              initialData,
            });
      const loading = ws.init().then(() => ws);
      loading.catch(() => stores.delete(workspaceId));
      stores.set(workspaceId, loading);
    }
    return stores.get(workspaceId);
  }

  // Live channels: SSE clients and presence are kept per workspace
  const channels = new Map(); // workspaceId -> { clients: Set<res>, presence: Map }
  function channel(workspaceId) {
    if (!channels.has(workspaceId)) {
      channels.set(workspaceId, { clients: new Set(), presence: new Map(), clientsById: new Map(), meeting: null });
    }
    return channels.get(workspaceId);
  }

  function getOnlineUserIds(workspaceId) {
    const cutoff = Date.now() - 35000;
    const online = new Set();
    const { presence } = channel(workspaceId);
    for (const [cid, info] of presence.entries()) {
      if (info.lastSeen < cutoff) presence.delete(cid);
      else if (info.userId) online.add(info.userId);
    }
    return Array.from(online);
  }

  // Which object on the desk each person has open: userId -> panel id
  function getPlaces(workspaceId) {
    const places = {};
    for (const info of channel(workspaceId).presence.values()) {
      if (info.userId && info.place) places[info.userId] = info.place;
    }
    return places;
  }

  function broadcastTo(workspaceId, eventName, payload) {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    const { clients } = channel(workspaceId);
    for (const res of clients) {
      try {
        res.write(data);
      } catch {
        clients.delete(res);
      }
    }
  }

  // Stop live updates for people who were removed or logged out elsewhere
  const streamOwners = new WeakMap(); // SSE response -> { accountId, token, userId }
  function closeStreams(matches, onlyWorkspaceId) {
    for (const [workspaceId, { clients }] of channels) {
      if (onlyWorkspaceId && workspaceId !== onlyWorkspaceId) continue;
      for (const res of clients) {
        if (!matches(streamOwners.get(res) || {})) continue;
        clients.delete(res);
        res.end();
      }
    }
  }

  function sendToUser(workspaceId, userId, eventName, payload) {
    for (const res of channel(workspaceId).clients) {
      if (streamOwners.get(res)?.userId === userId) res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    }
  }

  async function broadcastSyncFor(workspaceId) {
    const ws = await getStore(workspaceId);
    broadcastTo(workspaceId, 'sync', { ...ws.getPublicSnapshot(), meeting: publicMeeting(workspaceId), onlineUserIds: getOnlineUserIds(workspaceId), places: getPlaces(workspaceId) });
  }

  function sendToClient(workspaceId, clientId, eventName, payload) {
    const res = channel(workspaceId).clientsById.get(clientId);
    if (!res) return false;
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
      return true;
    } catch {
      return false;
    }
  }

  // Live meeting room (one per workspace), kept in memory; history is saved when it ends.
  function publicMeeting(workspaceId) {
    const m = channel(workspaceId).meeting;
    if (!m) return null;
    return {
      id: m.id,
      title: m.title,
      organizerId: m.organizerId,
      projectId: m.projectId,
      meetLink: m.meetLink,
      startedAt: m.startedAt,
      participants: Array.from(m.participants.values()),
      agentIds: Array.from(m.agentIds),
    };
  }

  function broadcastMeeting(workspaceId) {
    broadcastTo(workspaceId, 'meeting', { meeting: publicMeeting(workspaceId) });
  }

  function leaveMeeting(workspaceId, clientId) {
    const m = channel(workspaceId).meeting;
    if (m && m.participants.delete(clientId)) {
      broadcastMeeting(workspaceId);
      return true;
    }
    return false;
  }

  function setSessionCookie(req, res, token, maxAgeSeconds) {
    const forced = String(process.env.COOKIE_SECURE || 'auto').toLowerCase();
    const secure = forced === 'true' || (forced === 'auto' && security.isSecureRequest(req)) ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${token ? encodeURIComponent(token) : ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`
    );
  }

  function mePayload(accountId, session) {
    return {
      account: auth.getAccount(accountId),
      workspaces: auth.listWorkspacesFor(accountId),
      lastWorkspaceId: session?.lastWorkspaceId || '',
    };
  }

  async function joinWorkspace(workspaceId, account) {
    const ws = await getStore(workspaceId);
    const user = await ws.addAccountMember({ accountId: account.id, name: account.name, color: account.color });
    await auth.addMember(workspaceId, account.id, user.id);
    broadcastSyncFor(workspaceId).catch(() => {});
    return user;
  }

  async function startSession(req, res, account) {
    const token = await auth.createSession(account.id);
    setSessionCookie(req, res, token, 30 * 24 * 60 * 60);
    return token;
  }

  async function handleAuthRoutes(req, res, pathname, session, token) {
    // Who am I?
    if (req.method === 'GET' && pathname === '/api/auth/me') {
      sendJson(res, 200, session ? mePayload(session.accountId, session) : { account: null, workspaces: [] });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/auth/register') {
      limit(limits.register, security.clientIp(req), 'sign-ups from this network');
      const body = await readJsonBody(req, 64 * 1024);
      const { recoveryCode, ...account } = await auth.register(body);
      // The very first person to sign up becomes owner of the existing (pre-login) workspace
      const legacy = auth.unclaimedLegacyWorkspace();
      if (legacy) {
        await auth.claimWorkspace(legacy.id, account.id);
        await joinWorkspace(legacy.id, account);
      }
      if (body.inviteCode) {
        const invited = auth.findWorkspaceByInvite(body.inviteCode);
        if (invited) await joinWorkspace(invited.id, account);
      }
      await startSession(req, res, account);
      sendJson(res, 201, { ...mePayload(account.id, null), recoveryCode });
      return true;
    }

    // Forgot password: the recovery code stands in for the password, once
    if (req.method === 'POST' && pathname === '/api/auth/reset') {
      const body = await readJsonBody(req, 64 * 1024);
      const accountKey = String(body.email || '').trim().toLowerCase();
      limit(limits.loginIp, security.clientIp(req), 'login attempts');
      limit(limits.recovery, accountKey, 'recovery attempts for this account');
      const { recoveryCode, ...account } = await auth.resetPassword(body);
      limits.recovery.reset(accountKey);
      limits.loginAccount.reset(accountKey);
      closeStreams((s) => s.accountId === account.id);
      await startSession(req, res, account);
      sendJson(res, 200, { ...mePayload(account.id, null), recoveryCode });
      return true;
    }

    if (req.method === 'POST' && (pathname === '/api/auth/password' || pathname === '/api/auth/recovery-code')) {
      if (!session) throw Object.assign(new Error('Please log in'), { statusCode: 401 });
      const body = await readJsonBody(req, 64 * 1024);
      limit(limits.recovery, session.accountId, 'password attempts');
      if (pathname === '/api/auth/password') {
        await auth.changePassword(session.accountId, body, token);
        closeStreams((s) => s.accountId === session.accountId && s.token !== token);
        sendJson(res, 200, { ok: true });
      } else {
        sendJson(res, 200, { recoveryCode: await auth.createRecoveryCode(session.accountId, body.password) });
      }
      limits.recovery.reset(session.accountId);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req, 64 * 1024);
      const ip = security.clientIp(req);
      const accountKey = String(body.email || '').trim().toLowerCase();
      limit(limits.loginIp, ip, 'login attempts');
      limit(limits.loginAccount, accountKey, 'login attempts for this account');
      const account = await auth.login(body);
      limits.loginAccount.reset(accountKey);
      await startSession(req, res, account);
      sendJson(res, 200, mePayload(account.id, null));
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      if (token) await auth.deleteSession(token);
      setSessionCookie(req, res, '', 0);
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (!pathname.startsWith('/api/workspaces')) return false;
    if (!session) throw Object.assign(new Error('Please log in'), { statusCode: 401 });
    const account = auth.getAccount(session.accountId);

    // Create a workspace: the creator is its owner and first member
    if (req.method === 'POST' && pathname === '/api/workspaces') {
      const body = await readJsonBody(req, 64 * 1024);
      const created = await auth.createWorkspace(account.id, body.name);
      const ws = await getStore(created.id, () =>
        createBlankWorkspaceData({ name: created.name, currency: String(body.currency || ''), owner: { name: account.name, color: account.color, accountId: account.id } })
      );
      const ownerUser = ws.getSnapshot().users.find((u) => u.accountId === account.id);
      await auth.addMember(created.id, account.id, ownerUser.id);
      await auth.rememberWorkspace(token, created.id);
      sendJson(res, 201, { workspaceId: created.id, ...mePayload(account.id, session) });
      return true;
    }

    // Join with an invite code
    if (req.method === 'POST' && pathname === '/api/workspaces/join') {
      limit(limits.invite, session.accountId, 'invite code attempts');
      const body = await readJsonBody(req, 64 * 1024);
      const target = auth.findWorkspaceByInvite(body.code);
      if (!target) throw Object.assign(new Error('That invite code is not valid'), { statusCode: 404 });
      await joinWorkspace(target.id, account);
      await auth.rememberWorkspace(token, target.id);
      sendJson(res, 200, { workspaceId: target.id, ...mePayload(account.id, session) });
      return true;
    }

    const ownerRoute = pathname.match(/^\/api\/workspaces\/([^/]+)\/(invite|members\/([^/]+))$/);
    if (ownerRoute) {
      const target = auth.getWorkspace(ownerRoute[1]);
      if (!target || target.ownerAccountId !== account.id) {
        throw Object.assign(new Error('Only the workspace owner can do that'), { statusCode: 403 });
      }
      if (req.method === 'POST' && ownerRoute[2] === 'invite') {
        const inviteCode = await auth.regenerateInvite(target.id);
        sendJson(res, 200, { inviteCode });
        return true;
      }
      if (req.method === 'DELETE' && ownerRoute[3]) {
        await auth.removeMember(target.id, ownerRoute[3]);
        closeStreams((s) => s.accountId === ownerRoute[3], target.id);
        sendJson(res, 200, mePayload(account.id, session));
        return true;
      }
    }
    return false;
  }

  const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.txt', '.md', '.csv']);

  async function serveStaticFile(req, res, baseDir, relPath) {
    const isUpload = baseDir === uploadsDir;
    const safeRel = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.join(baseDir, safeRel);
    if (!fullPath.startsWith(path.resolve(baseDir))) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }
    try {
      const stat = await fsp.stat(fullPath);
      if (!stat.isFile()) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const cacheControl = isUpload ? 'private, max-age=31536000, immutable' : 'no-cache';
      const rangeHeader = req.headers.range;
      const etag = `W/"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
      const baseHeaders = { ETag: etag, 'Last-Modified': stat.mtime.toUTCString() };
      if (isUpload) Object.assign(baseHeaders, security.uploadHeaders(ext));
      else if (ext === '.html') security.setPageCsp(res);
      for (const [k, v] of Object.entries(baseHeaders)) res.setHeader(k, v);
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { 'Cache-Control': cacheControl });
        res.end();
        return;
      }

      if (rangeHeader && stat.size > 0) {
        const match = String(rangeHeader).match(/^bytes=(\d*)-(\d*)$/);
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
          if (start >= 0 && start <= end && end < stat.size) {
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': end - start + 1,
              'Content-Type': contentType,
              'Cache-Control': cacheControl,
            });
            fs.createReadStream(fullPath, { start, end }).pipe(res);
            return;
          }
        }
      }

      if (!isUpload && COMPRESSIBLE.has(ext) && stat.size > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
        res.writeHead(200, { 'Content-Type': contentType, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Cache-Control': cacheControl });
        fs.createReadStream(fullPath).pipe(zlib.createGzip()).pipe(res);
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Accept-Ranges': 'bytes',
        'Cache-Control': cacheControl,
      });
      fs.createReadStream(fullPath).pipe(res);
    } catch {
      sendJson(res, 404, { error: 'Not found' });
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      security.setSecurityHeaders(req, res);
      const url = new URL(req.url, 'http://localhost');
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw Object.assign(new Error('Bad request path'), { statusCode: 400 });
      }

      // Health check (used by Docker / hosting platforms); doesn't wait for storage
      if (req.method === 'GET' && pathname === '/api/health') {
        let storage = 'ok';
        try {
          await ensureReady();
        } catch {
          storage = 'error';
        }
        sendJson(res, storage === 'ok' ? 200 : 503, { ok: storage === 'ok', storage, uptime: Math.round(process.uptime()) });
        return;
      }
      await ensureReady();

      if (!security.isSameOrigin(req)) {
        sendJson(res, 403, { error: 'Cross-site request blocked' });
        return;
      }

      // Uploaded media (images, documents & video reels): members only, stored under unguessable names
      if (req.method === 'GET' && pathname.startsWith('/uploads/')) {
        const uploadSession = auth.getSession(parseCookies(req.headers.cookie)[SESSION_COOKIE] || '');
        if (!uploadSession) {
          sendJson(res, 401, { error: 'Please log in' });
          return;
        }
        await serveStaticFile(req, res, uploadsDir, pathname.slice('/uploads/'.length));
        return;
      }

      // Static frontend
      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
        await serveStaticFile(req, res, publicDir, rel);
        return;
      }

      limit(limits.api, security.clientIp(req), 'requests');
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE] || '';
      const session = auth.getSession(token);
      if (await handleAuthRoutes(req, res, pathname, session, token)) return;

      // Everything below needs a logged-in member of the chosen workspace
      if (!session) {
        sendJson(res, 401, { error: 'Please log in' });
        return;
      }
      const workspaceId =
        String(req.headers['x-workspace-id'] || url.searchParams.get('workspaceId') || session.lastWorkspaceId || '');
      const membership = auth.getMembership(session.accountId, workspaceId);
      if (!membership) {
        sendJson(res, 403, { error: 'You are not a member of that workspace' });
        return;
      }
      if (session.lastWorkspaceId !== workspaceId) auth.rememberWorkspace(token, workspaceId).catch(() => {});
      const store = await getStore(workspaceId);
      const actorId = membership.member.userId;
      const isOwner = membership.workspace.ownerAccountId === session.accountId;
      const broadcast = (eventName, payload) => broadcastTo(workspaceId, eventName, payload);
      const broadcastSync = () => {
        for (const alert of store.takeNewAlerts()) sendToUser(workspaceId, alert.userId, 'alert', { alert });
        broadcastTo(workspaceId, 'sync', {
          ...store.getPublicSnapshot(),
          meeting: publicMeeting(workspaceId),
          onlineUserIds: getOnlineUserIds(workspaceId),
          places: getPlaces(workspaceId),
        });
      };
      const { clients: sseClients, presence: activePresence, clientsById } = channel(workspaceId);
      const ch = channel(workspaceId);
      const fileUpdate = (file, extra = {}) =>
        broadcast('file_update', { file: { ...file }, updatedBy: actorId, ...extra });

      // Who may delete: whoever added it, or the owner. Money and books also need that to be edited.
      const managed = pathname.match(/^\/api\/(notes|todos|images|documents|links|reels|schedule|accounts|books|projects|files|discussions)\/([^/]+)$/);
      if (managed && (req.method === 'DELETE' || (req.method === 'PATCH' && managed[1] === 'accounts'))) {
        store.assertCanManage(managed[1], managed[2], actorId, isOwner);
      }

      // Call settings for the browser (STUN/TURN servers)
      if (req.method === 'GET' && pathname === '/api/config') {
        sendJson(res, 200, { iceServers: ICE_SERVERS });
        return;
      }

      // Server-Sent Events for real-time multi-user sync
      if (req.method === 'GET' && pathname === '/api/events') {
        const clientId = url.searchParams.get('clientId') || '';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        streamOwners.set(res, { accountId: session.accountId, token, userId: actorId });
        if (clientId) clientsById.set(clientId, res);
        if (clientId) {
          activePresence.set(clientId, { clientId, userId: actorId, lastSeen: Date.now() });
          broadcast('presence', { onlineUserIds: getOnlineUserIds(workspaceId), places: getPlaces(workspaceId) });
        }

        const heartbeat = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(heartbeat);
          }
        }, 15000);

        req.on('close', () => {
          clearInterval(heartbeat);
          sseClients.delete(res);
          if (clientId && clientsById.get(clientId) === res) {
            clientsById.delete(clientId);
            leaveMeeting(workspaceId, clientId);
          }
          if (clientId) {
            activePresence.delete(clientId);
            broadcast('presence', { onlineUserIds: getOnlineUserIds(workspaceId), places: getPlaces(workspaceId) });
          }
        });
        return;
      }

      // My alerts: mentions, replies, to-dos given to me, reviews
      if (req.method === 'GET' && pathname === '/api/alerts') {
        sendJson(res, 200, { alerts: store.alertsFor(actorId) });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/alerts/read') {
        const body = await readJsonBody(req);
        const alerts = await store.readAlerts(actorId, body.ids);
        sendToUser(workspaceId, actorId, 'alerts_read', { alerts }); // my other devices
        sendJson(res, 200, { alerts });
        return;
      }

      // Presence heartbeat
      if (req.method === 'POST' && pathname === '/api/presence') {
        const body = await readJsonBody(req);
        if (body.clientId) {
          activePresence.set(String(body.clientId), { clientId: String(body.clientId), userId: actorId, lastSeen: Date.now(), place: /^[a-z]{2,20}$/.test(body.place || '') ? body.place : '' });
          const onlineUserIds = getOnlineUserIds(workspaceId);
          broadcast('presence', { onlineUserIds, places: getPlaces(workspaceId) });
          sendJson(res, 200, { onlineUserIds });
          return;
        }
        sendJson(res, 400, { error: 'clientId required' });
        return;
      }

      // Full workspace state
      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, {
          ...store.getPublicSnapshot(),
          meeting: publicMeeting(workspaceId),
          me: { userId: actorId, workspaceId, role: isOwner ? 'owner' : 'member' },
          onlineUserIds: getOnlineUserIds(workspaceId),
          places: getPlaces(workspaceId),
        });
        return;
      }

      // Workspace settings
      if (req.method === 'PATCH' && pathname === '/api/workspace') {
        if (!isOwner) throw Object.assign(new Error('Only the workspace owner can change these settings'), { statusCode: 403 });
        const body = await readJsonBody(req);
        const workspace = await store.updateWorkspaceSettings(body, actorId);
        if (body.name) await auth.renameWorkspace(workspaceId, body.name);
        broadcastSync();
        sendJson(res, 200, { workspace });
        return;
      }

      // Projects
      if (req.method === 'POST' && pathname === '/api/projects') {
        const body = await readJsonBody(req);
        const project = await store.createProject(body, actorId);
        broadcastSync();
        sendJson(res, 201, { project });
        return;
      }

      const restoreMatch = pathname.match(/^\/api\/projects\/([^/]+)\/restore$/);
      if (restoreMatch && req.method === 'POST') {
        const project = await store.restoreProject(restoreMatch[1], actorId, { isOwner });
        broadcastSync();
        sendJson(res, 200, { project });
        return;
      }

      const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
      if (projectMatch) {
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const project = await store.updateProject(projectMatch[1], body, actorId);
          broadcastSync();
          sendJson(res, 200, { project });
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await store.deleteProject(projectMatch[1], actorId);
          broadcastSync();
          sendJson(res, 200, deleted);
          return;
        }
      }

      // Discussions (per-project center discussion)
      if (req.method === 'POST' && pathname === '/api/discussions') {
        const body = await readJsonBody(req);
        const message = await store.createDiscussionMessage(body, actorId);
        broadcastSync();
        sendJson(res, 201, { message });
        return;
      }

      const discMatch = pathname.match(/^\/api\/discussions\/([^/]+)$/);
      if (discMatch) {
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const message = await store.updateDiscussionMessage(discMatch[1], body, actorId);
          broadcastSync();
          sendJson(res, 200, { message });
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await store.deleteDiscussionMessage(discMatch[1], actorId);
          broadcastSync();
          sendJson(res, 200, deleted);
          return;
        }
      }

      // Users
      if (req.method === 'POST' && pathname === '/api/users') {
        const body = await readJsonBody(req);
        const user = await store.createUser(body);
        broadcastSync();
        sendJson(res, 201, { user });
        return;
      }

      const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
      if (userMatch && req.method === 'PATCH') {
        if (userMatch[1] !== actorId && !isOwner) {
          sendJson(res, 403, { error: 'You can only edit your own profile' });
          return;
        }
        const body = await readJsonBody(req);
        const user = await store.updateUser(userMatch[1], body);
        broadcastSync();
        sendJson(res, 200, { user });
        return;
      }

      // Jot Points / Notes
      if (req.method === 'POST' && pathname === '/api/notes') {
        const body = await readJsonBody(req);
        const note = await store.createNote(body, actorId);
        broadcastSync();
        sendJson(res, 201, { note });
        return;
      }

      const noteMatch = pathname.match(/^\/api\/notes\/([^/]+)$/);
      if (noteMatch) {
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const note = await store.updateNote(noteMatch[1], body, actorId);
          broadcastSync();
          sendJson(res, 200, { note });
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await store.deleteNote(noteMatch[1], actorId);
          broadcastSync();
          sendJson(res, 200, deleted);
          return;
        }
      }

      // To-Dos
      if (req.method === 'POST' && pathname === '/api/todos') {
        const body = await readJsonBody(req);
        const todo = await store.createTodo(body, actorId);
        broadcastSync();
        sendJson(res, 201, { todo });
        return;
      }

      const todoMatch = pathname.match(/^\/api\/todos\/([^/]+)$/);
      if (todoMatch) {
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const todo = await store.updateTodo(todoMatch[1], body, actorId);
          broadcastSync();
          sendJson(res, 200, { todo });
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await store.deleteTodo(todoMatch[1], actorId);
          broadcastSync();
          sendJson(res, 200, deleted);
          return;
        }
      }

      // Images
      if (req.method === 'POST' && pathname === '/api/images') {
        const body = await readJsonBody(req, 15 * 1024 * 1024);
        const rawData = String(body.dataBase64 || '');
        const match = rawData.match(/^data:([^;]+);base64,(.+)$/);
        const mimeType = body.mimeType || (match ? match[1] : '');
        const b64 = match ? match[2] : rawData;
        if (!b64) {
          throw Object.assign(new Error('Image base64 data is required'), { statusCode: 400 });
        }
        const buffer = Buffer.from(b64, 'base64');
        const image = await store.createImage(
          {
            filename: body.filename || 'upload.png',
            mimeType,
            buffer,
            caption: body.caption,
            tags: body.tags,
            projectId: body.projectId,
          },
          actorId || body.userId
        );
        broadcastSync();
        sendJson(res, 201, { image });
        return;
      }

      const imageMatch = pathname.match(/^\/api\/images\/([^/]+)$/);
      if (imageMatch) {
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const image = await store.updateImage(imageMatch[1], body, actorId);
          broadcastSync();
          sendJson(res, 200, { image });
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await store.deleteImage(imageMatch[1], actorId);
          broadcastSync();
          sendJson(res, 200, deleted);
          return;
        }
      }

      // Account Books
      if (req.method === 'POST' && pathname === '/api/books') {
        const body = await readJsonBody(req);
        const book = await store.createBook(body, actorId);
        broadcastSync();
        sendJson(res, 201, { book });
        return;
      }

      const bookMatch = pathname.match(/^\/api\/books\/([^/]+)$/);
      if (bookMatch && req.method === 'DELETE') {
        const deleted = await store.deleteBook(bookMatch[1], actorId);
        broadcastSync();
        sendJson(res, 200, deleted);
        return;
      }

      // Accounts / Ledger
      if (req.method === 'GET' && pathname === '/api/accounts/export.csv') {
        const snap = store.getSnapshot();
        const filterProjId = url.searchParams.get('projectId') || '';
        const filterBookId = url.searchParams.get('bookId') || '';
        const userMap = new Map(snap.users.map((u) => [u.id, u.name]));
        const projMap = new Map(snap.projects.map((p) => [p.id, p.name]));
        const bookMap = new Map(snap.books.map((b) => [b.id, b.name]));
        let entries = snap.accounts;
        if (filterProjId) entries = entries.filter((a) => a.projectId === filterProjId);
        if (filterBookId) entries = entries.filter((a) => a.bookId === filterBookId);
        const header = ['Date', 'Book', 'Project', 'Type', 'DebitAccount', 'CreditAccount', 'LF', 'Description', 'Category', 'Amount', 'Currency', 'Member', 'Notes', 'RecordedBy'];
        const rows = entries.map((a) => [
          a.date,
          bookMap.get(a.bookId) || 'Main Ledger',
          projMap.get(a.projectId) || 'General',
          a.type,
          a.debitAccount || '',
          a.creditAccount || '',
          a.lf || '',
          a.title,
          a.category,
          a.amount.toFixed(2),
          snap.workspace.currency,
          userMap.get(a.memberId) || a.memberId,
          a.notes,
          userMap.get(a.createdBy) || a.createdBy,
        ]);
        const csv = [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="common-ground-accounts.csv"',
          'Cache-Control': 'no-store',
        });
        res.end(csv);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/accounts') {
        const body = await readJsonBody(req);
        const entry = await store.createAccountEntry(body, actorId);
        broadcastSync();
        sendJson(res, 201, { entry });
        return;
      }

      const accMatch = pathname.match(/^\/api\/accounts\/([^/]+)$/);
      if (accMatch) {
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const entry = await store.updateAccountEntry(accMatch[1], body, actorId);
          broadcastSync();
          sendJson(res, 200, { entry });
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await store.deleteAccountEntry(accMatch[1], actorId);
          broadcastSync();
          sendJson(res, 200, deleted);
          return;
        }
      }

      // Schedule
      if (req.method === 'POST' && pathname === '/api/schedule') {
        const body = await readJsonBody(req);
        const item = await store.createScheduleItem(body, actorId);
        broadcastSync();
        sendJson(res, 201, { item });
        return;
      }

      const schMatch = pathname.match(/^\/api\/schedule\/([^/]+)$/);
      if (schMatch && req.method === 'PATCH') {
        const item = await store.updateScheduleItem(schMatch[1], await readJsonBody(req), actorId);
        broadcastSync();
        sendJson(res, 200, { item });
        return;
      }
      if (schMatch && req.method === 'DELETE') {
        const deleted = await store.deleteScheduleItem(schMatch[1], actorId, { only: url.searchParams.get('only') || '', from: url.searchParams.get('from') || '' });
        broadcastSync();
        sendJson(res, 200, deleted);
        return;
      }

      // Documents Pool
      if (req.method === 'POST' && pathname === '/api/documents/upload') {
        const buffer = await readBody(req, 25 * 1024 * 1024);
        const filename = req.headers['x-file-name'] ? decodeURIComponent(String(req.headers['x-file-name'])) : 'document.bin';
        const title = req.headers['x-title'] ? decodeURIComponent(String(req.headers['x-title'])) : '';
        const projectId = req.headers['x-project-id'] ? String(req.headers['x-project-id']) : undefined;
        const mimeType = req.headers['content-type'] || 'application/octet-stream';
        const doc = await store.createDocument({ filename, mimeType, buffer, title, projectId }, actorId);
        broadcastSync();
        sendJson(res, 201, { document: doc });
        return;
      }

      const docMatch = pathname.match(/^\/api\/documents\/([^/]+)$/);
      if (docMatch && req.method === 'DELETE') {
        const deleted = await store.deleteDocument(docMatch[1], actorId);
        broadcastSync();
        sendJson(res, 200, deleted);
        return;
      }

      // Interactive Whiteboard Shapes & Drawing
      if (req.method === 'POST' && pathname === '/api/whiteboard') {
        const body = await readJsonBody(req);
        const item = await store.addWhiteboardItem(body.projectId, body, actorId);
        broadcastSync();
        sendJson(res, 201, { item });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/whiteboard/undo') {
        const body = await readJsonBody(req);
        const result = await store.undoWhiteboardItem(body.projectId, actorId);
        broadcastSync();
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/whiteboard/clear') {
        const body = await readJsonBody(req);
        const result = await store.clearWhiteboard(body.projectId, actorId);
        broadcastSync();
        sendJson(res, 200, result);
        return;
      }

      // Workflow designer
      if (req.method === 'PUT' && pathname === '/api/workflows') {
        const body = await readJsonBody(req);
        const workflow = await store.saveWorkflow(body.projectId, body, actorId);
        broadcastSync();
        sendJson(res, 200, { workflow });
        return;
      }

      // ================= Editable docs & slide decks =================
      if (req.method === 'POST' && pathname === '/api/files') {
        const body = await readJsonBody(req);
        const file = await store.createFile(body, actorId);
        broadcastSync();
        sendJson(res, 201, { file });
        return;
      }

      // Import a .docx / .pptx straight from the computer
      if (req.method === 'POST' && pathname === '/api/files/import') {
        const buffer = await readBody(req, 25 * 1024 * 1024);
        const filename = req.headers['x-file-name'] ? decodeURIComponent(String(req.headers['x-file-name'])) : 'file';
        const projectId = req.headers['x-project-id'] ? String(req.headers['x-project-id']) : undefined;
        const file = await importOfficeFile(store, buffer, filename, projectId, actorId);
        broadcastSync();
        sendJson(res, 201, { file });
        return;
      }

      // Open an uploaded Word/PowerPoint file from the Docs pool for shared editing
      if (req.method === 'POST' && pathname === '/api/files/from-document') {
        const body = await readJsonBody(req);
        const doc = store.getSnapshot().documents.find((d) => d.id === body.documentId);
        if (!doc) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
        const buffer = await fsp.readFile(path.join(uploadsDir, path.basename(doc.storedName || doc.url || '')));
        const file = await importOfficeFile(store, buffer, doc.originalName || doc.title, doc.projectId, actorId);
        broadcastSync();
        sendJson(res, 201, { file });
        return;
      }

      const fileExportMatch = pathname.match(/^\/api\/files\/([^/]+)\/export$/);
      if (fileExportMatch && req.method === 'GET') {
        const file = store.getFile(fileExportMatch[1]);
        const isDoc = file.kind === 'doc';
        const buffer = isDoc ? await office.docToDocx(file) : await office.deckToPptx(file, uploadsDir);
        const safeName = (file.title || 'file').replace(/[^\w\- ]+/g, '').trim().slice(0, 80) || 'file';
        res.writeHead(200, {
          'Content-Type': isDoc
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          'Content-Disposition': `attachment; filename="${safeName}.${isDoc ? 'docx' : 'pptx'}"`,
          'Content-Length': buffer.length,
          'Cache-Control': 'no-store',
        });
        res.end(buffer);
        return;
      }

      const slideMatch = pathname.match(/^\/api\/files\/([^/]+)\/slides(?:\/([^/]+))?$/);
      if (slideMatch) {
        const [, fileId, slideId] = slideMatch;
        if (req.method === 'POST' && slideId === 'reorder') {
          const body = await readJsonBody(req);
          const { file } = await store.reorderSlides(fileId, Array.isArray(body.order) ? body.order : [], actorId);
          fileUpdate(file);
          broadcastSync();
          sendJson(res, 200, { file });
          return;
        }
        if ((req.method === 'POST' && !slideId) || req.method === 'PUT') {
          const body = await readJsonBody(req);
          const { file, slide } = await store.upsertSlide(fileId, slideId || '', body, actorId, { afterId: body.afterId });
          fileUpdate(file, { slideId: slide.id });
          broadcastSync();
          sendJson(res, req.method === 'POST' ? 201 : 200, { file, slide });
          return;
        }
        if (req.method === 'DELETE' && slideId) {
          const { file } = await store.deleteSlide(fileId, slideId, actorId);
          fileUpdate(file);
          broadcastSync();
          sendJson(res, 200, { file });
          return;
        }
      }

      const versionMatch = pathname.match(/^\/api\/files\/([^/]+)\/versions(?:\/([^/]+)(\/restore)?)?$/);
      if (versionMatch) {
        const [, fileId, versionId, restore] = versionMatch;
        if (req.method === 'GET' && !restore) {
          sendJson(res, 200, versionId ? { version: store.getFileVersion(fileId, versionId) } : { versions: store.listFileVersions(fileId) });
          return;
        }
        if (req.method === 'POST' && restore) {
          const file = await store.restoreFileVersion(fileId, versionId, actorId);
          fileUpdate(file);
          broadcastSync();
          sendJson(res, 200, { file });
          return;
        }
      }

      const fileMatch = pathname.match(/^\/api\/files\/([^/]+)$/);
      if (fileMatch) {
        if (req.method === 'GET') {
          sendJson(res, 200, { file: store.getFile(fileMatch[1]) });
          return;
        }
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req, 2 * 1024 * 1024);
          const { file, conflict } = await store.updateFile(fileMatch[1], body, actorId);
          if (conflict) {
            sendJson(res, 409, { error: 'Someone else changed this document. Choose which version to keep.', conflict, file });
            return;
          }
          fileUpdate(file, { clientId: body.clientId || '' });
          broadcastSync();
          sendJson(res, 200, { file, conflict });
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await store.deleteFile(fileMatch[1], actorId);
          broadcastSync();
          sendJson(res, 200, deleted);
          return;
        }
      }

      // "Someone is editing / looking at this file" (not saved)
      if (req.method === 'POST' && pathname === '/api/files/presence') {
        const body = await readJsonBody(req);
        broadcast('file_presence', {
          fileId: String(body.fileId || ''),
          clientId: String(body.clientId || ''),
          userId: actorId,
          slideId: String(body.slideId || ''),
          leaving: Boolean(body.leaving),
          ts: Date.now(),
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      // ================= Cloud links (Google Drive, OneDrive, Dropbox...) =================
      if (req.method === 'POST' && pathname === '/api/links') {
        const body = await readJsonBody(req);
        const link = await store.createLink(body, actorId);
        broadcastSync();
        sendJson(res, 201, { link });
        return;
      }
      const linkMatch = pathname.match(/^\/api\/links\/([^/]+)$/);
      if (linkMatch && req.method === 'DELETE') {
        const deleted = await store.deleteLink(linkMatch[1], actorId);
        broadcastSync();
        sendJson(res, 200, deleted);
        return;
      }

      // ================= Submit completed work & review =================
      const todoWorkMatch = pathname.match(/^\/api\/todos\/([^/]+)\/(submit|review)$/);
      if (todoWorkMatch && req.method === 'POST') {
        const body = await readJsonBody(req);
        const todo =
          todoWorkMatch[2] === 'submit'
            ? await store.submitTodo(todoWorkMatch[1], body, actorId)
            : await store.reviewTodo(todoWorkMatch[1], body, actorId, { isOwner });
        broadcastSync();
        sendJson(res, 200, { todo });
        return;
      }

      // ================= Meeting room: calls, screen share, Meet link =================
      if (pathname.startsWith('/api/meeting')) {
        const body = req.method === 'POST' || req.method === 'PATCH' ? await readJsonBody(req) : {};
        const m = ch.meeting;
        const cleanLink = (v) => (/^https:\/\/meet\.google\.com\/[a-z0-9-]+(\?[^\s]*)?$/i.test(String(v || '').trim()) ? String(v).trim() : '');

        if (req.method === 'POST' && pathname === '/api/meeting/start') {
          if (m) throw Object.assign(new Error('A meeting is already running. Join it instead.'), { statusCode: 409 });
          if (body.meetLink && !cleanLink(body.meetLink)) throw Object.assign(new Error('Google Meet links look like https://meet.google.com/abc-defg-hij'), { statusCode: 400 });
          ch.meeting = {
            id: `mtg_${Date.now().toString(36)}`,
            title: String(body.title || 'Team meeting').trim().slice(0, 120) || 'Team meeting',
            organizerId: actorId,
            projectId: body.projectId || '',
            meetLink: cleanLink(body.meetLink),
            startedAt: new Date().toISOString(),
            participants: new Map(),
            agentIds: new Set(),
            attendeeIds: new Set([actorId]),
          };
          broadcastMeeting(workspaceId);
          sendJson(res, 201, { meeting: publicMeeting(workspaceId) });
          return;
        }
        if (!m) throw Object.assign(new Error('No meeting is running'), { statusCode: 404 });
        const isOrganizer = m.organizerId === actorId || isOwner;

        if (req.method === 'POST' && pathname === '/api/meeting/join') {
          const clientId = String(body.clientId || '');
          if (!clientsById.has(clientId)) throw Object.assign(new Error('Live connection not ready yet, try again'), { statusCode: 409 });
          m.participants.set(clientId, { clientId, userId: actorId, mic: Boolean(body.mic), cam: Boolean(body.cam), screen: false, joinedAt: new Date().toISOString() });
          m.attendeeIds.add(actorId);
          broadcastMeeting(workspaceId);
          sendJson(res, 200, { meeting: publicMeeting(workspaceId) });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/meeting/leave') {
          leaveMeeting(workspaceId, String(body.clientId || ''));
          sendJson(res, 200, { meeting: publicMeeting(workspaceId) });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/meeting/media') {
          const p = m.participants.get(String(body.clientId || ''));
          if (p && p.userId === actorId) {
            for (const k of ['mic', 'cam', 'screen']) if (typeof body[k] === 'boolean') p[k] = body[k];
            broadcastMeeting(workspaceId);
          }
          sendJson(res, 200, { ok: true });
          return;
        }
        // WebRTC signalling: pass offers/answers/ICE candidates between two browsers
        if (req.method === 'POST' && pathname === '/api/meeting/signal') {
          const from = String(body.clientId || '');
          const to = String(body.to || '');
          const sender = m.participants.get(from);
          if (!sender || sender.userId !== actorId || !m.participants.has(to)) {
            throw Object.assign(new Error('Both people must be in the meeting'), { statusCode: 400 });
          }
          sendToClient(workspaceId, to, 'rtc', { from, fromUserId: actorId, data: body.data });
          sendJson(res, 200, { ok: true });
          return;
        }
        if (req.method === 'PATCH' && pathname === '/api/meeting') {
          if (!isOrganizer) throw Object.assign(new Error('Only the organizer can change the meeting'), { statusCode: 403 });
          if (body.title) m.title = String(body.title).trim().slice(0, 120) || m.title;
          if (body.meetLink !== undefined) {
            if (body.meetLink && !cleanLink(body.meetLink)) throw Object.assign(new Error('Google Meet links look like https://meet.google.com/abc-defg-hij'), { statusCode: 400 });
            m.meetLink = cleanLink(body.meetLink);
          }
          broadcastMeeting(workspaceId);
          sendJson(res, 200, { meeting: publicMeeting(workspaceId) });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/meeting/agent') {
          const agent = store.getSnapshot().users.find((u) => u.id === body.agentId && u.isAgent);
          if (!agent) throw Object.assign(new Error('Agent not found'), { statusCode: 404 });
          if (body.remove) {
            m.agentIds.delete(agent.id);
            await store.updateAgent(agent.id, { status: 'idle' });
          } else {
            m.agentIds.add(agent.id);
            m.attendeeIds.add(agent.id);
            await store.updateAgent(agent.id, { status: 'in meeting' });
          }
          broadcastMeeting(workspaceId);
          broadcastSync();
          sendJson(res, 200, { meeting: publicMeeting(workspaceId) });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/meeting/end') {
          if (!isOrganizer) throw Object.assign(new Error('Only the organizer or workspace owner can end the meeting'), { statusCode: 403 });
          ch.meeting = null;
          const record = { ...m, attendeeIds: Array.from(m.attendeeIds) };
          await store.recordMeeting(record);
          const agentIds = Array.from(m.agentIds);
          if (agentIds.length) await agents.agentMeetingNotes(store, agentIds[0], record);
          for (const id of agentIds.slice(1)) await store.updateAgent(id, { status: 'idle' });
          broadcastMeeting(workspaceId);
          broadcastSync();
          sendJson(res, 200, { ended: true });
          return;
        }
        sendJson(res, 404, { error: 'Route not found' });
        return;
      }

      // ================= AI agent members (simulated) =================
      if (req.method === 'POST' && pathname === '/api/agents') {
        const body = await readJsonBody(req);
        const agent = await store.createAgent(body, actorId);
        broadcastSync();
        sendJson(res, 201, { agent });
        return;
      }
      const agentMatch = pathname.match(/^\/api\/agents\/([^/]+)(?:\/(report|work|edit))?$/);
      if (agentMatch) {
        const [, agentId, action] = agentMatch;
        if (req.method === 'DELETE' && !action) {
          if (ch.meeting) ch.meeting.agentIds.delete(agentId);
          const removed = await store.removeAgent(agentId, actorId, { isOwner });
          broadcastSync();
          sendJson(res, 200, removed);
          return;
        }
        if (req.method === 'POST' && action) {
          const body = await readJsonBody(req);
          let result;
          if (action === 'report') result = await agents.agentReport(store, agentId, body.projectId);
          else if (action === 'work') result = await agents.agentWork(store, agentId);
          else {
            result = await agents.agentEditFile(store, agentId, String(body.fileId || ''));
            fileUpdate(result.file, { updatedBy: agentId, ...(result.slide ? { slideId: result.slide.id } : {}) });
          }
          broadcastSync();
          sendJson(res, 200, result);
          return;
        }
      }

      // Reels (Watch Together)
      if (req.method === 'POST' && pathname === '/api/reels') {
        const body = await readJsonBody(req);
        const reel = await store.createReelLink(body, actorId);
        broadcastSync();
        sendJson(res, 201, { reel });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/reels/upload') {
        const buffer = await readBody(req, 50 * 1024 * 1024);
        const filename = req.headers['x-file-name'] ? decodeURIComponent(String(req.headers['x-file-name'])) : 'reel.mp4';
        const title = req.headers['x-title'] ? decodeURIComponent(String(req.headers['x-title'])) : '';
        const projectId = req.headers['x-project-id'] ? String(req.headers['x-project-id']) : undefined;
        const mimeType = req.headers['content-type'] || 'video/mp4';
        const reel = await store.createReelUpload({ filename, mimeType, buffer, title, projectId }, actorId);
        broadcastSync();
        sendJson(res, 201, { reel });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/reels/sync') {
        const body = await readJsonBody(req);
        const reelState = await store.updateReelSync(body, actorId);
        broadcast('reel_sync', { reelState });
        sendJson(res, 200, { reelState });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/reels/react') {
        const body = await readJsonBody(req);
        const emoji = String(body.emoji || '❤️').slice(0, 8);
        broadcast('reel_react', {
          projectId: body.projectId,
          emoji,
          userId: actorId || 'system',
          ts: Date.now(),
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      const reelMatch = pathname.match(/^\/api\/reels\/([^/]+)$/);
      if (reelMatch && req.method === 'DELETE') {
        const deleted = await store.deleteReel(reelMatch[1], actorId);
        broadcastSync();
        sendJson(res, 200, deleted);
        return;
      }

      sendJson(res, 404, { error: 'Route not found' });
    } catch (err) {
      sendError(res, err, req);
    }
  });
  // Sit behind proxies/load balancers cleanly (their idle timeout is usually 60s)
  server.keepAliveTimeout = 65 * 1000;
  server.headersTimeout = 66 * 1000;

  return {
    server,
    auth,
    getStore,
    /** Waits until every pending save (accounts and all workspaces) is on disk. */
    async flush() {
      const loaded = await Promise.allSettled(Array.from(stores.values()));
      await Promise.allSettled([auth.flush(), ...loaded.filter((r) => r.status === 'fulfilled').map((r) => r.value.flush())]);
    },
    async start(port = Number(process.env.PORT) || 3456, host = '0.0.0.0') {
      await ensureReady();
      await new Promise((resolve) => server.listen(port, host, resolve));
      return server.address();
    },
    async close() {
      for (const { clients } of channels.values()) {
        for (const client of clients) {
          try {
            client.end();
          } catch {}
        }
        clients.clear();
      }
      for (const l of Object.values(limits)) l.stop();
      await new Promise((resolve) => server.close(resolve));
      await this.flush();
    },
  };
}

const rootDir = __dirname;
const app = createApp({
  dataDir: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(rootDir, 'data'),
  publicDir: path.join(rootDir, 'public'),
});

if (require.main === module) {
  const port = Number(process.env.PORT) || 3456;
  const host = process.env.HOST || '0.0.0.0';
  const production = process.env.NODE_ENV === 'production';

  process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
  process.on('uncaughtException', (err) => {
    console.error('[uncaughtException]', err);
    shutdown('uncaughtException', 1);
  });

  let stopping = false;
  async function shutdown(signal, code = 0) {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received: finishing saves and closing connections…`);
    const force = setTimeout(() => {
      console.error('Shutdown took too long; exiting');
      process.exit(1);
    }, 10000);
    force.unref();
    try {
      await app.close();
    } catch (err) {
      console.error('Error while shutting down', err);
      code = code || 1;
    }
    process.exit(code);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  app.start(port, host).then((addr) => {
    console.log(`Common Ground running (${production ? 'production' : 'development'})`);
    console.log(`  Local:   http://localhost:${addr.port}`);
    if (!production) {
      for (const iface of Object.values(os.networkInterfaces())) {
        for (const info of iface || []) {
          if (info.family === 'IPv4' && !info.internal) console.log(`  Network: http://${info.address}:${addr.port}`);
        }
      }
    }
    if (production && !security.TRUST_PROXY) {
      console.log('  Note: TRUST_PROXY is off. Turn it on when running behind an HTTPS proxy or load balancer.');
    }
  }).catch((err) => {
    console.error('Could not start the server:', err);
    process.exit(1);
  });
}

module.exports = app.server;
module.exports.createApp = createApp;
