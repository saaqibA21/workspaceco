const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { WorkspaceStore } = require('./lib/store');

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

function sendError(res, err) {
  const status = err.statusCode || 500;
  sendJson(res, status, { error: err.message || 'Internal Server Error' });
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

function createApp({ dataDir, publicDir }) {
  const store = new WorkspaceStore(dataDir);
  let storeReady;
  const ensureStoreReady = () => {
    if (!storeReady) storeReady = store.init();
    return storeReady;
  };
  const sseClients = new Set();
  const activePresence = new Map(); // clientId -> { clientId, userId, lastSeen }

  function getOnlineUserIds() {
    const cutoff = Date.now() - 35000;
    const online = new Set();
    for (const [cid, info] of activePresence.entries()) {
      if (info.lastSeen < cutoff) {
        activePresence.delete(cid);
      } else if (info.userId) {
        online.add(info.userId);
      }
    }
    return Array.from(online);
  }

  function broadcast(eventName, payload) {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function broadcastSync() {
    broadcast('sync', {
      ...store.getSnapshot(),
      onlineUserIds: getOnlineUserIds(),
    });
  }

  async function serveStaticFile(req, res, baseDir, relPath) {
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
      const cacheControl = baseDir === publicDir ? 'no-cache' : 'public, max-age=31536000, immutable';
      const rangeHeader = req.headers.range;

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
      await ensureStoreReady();
      const url = new URL(req.url, 'http://localhost');
      const pathname = decodeURIComponent(url.pathname);
      const actorId = req.headers['x-user-id'] ? String(req.headers['x-user-id']) : undefined;

      // Health check
      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true });
        return;
      }

      // Server-Sent Events for real-time multi-user sync
      if (req.method === 'GET' && pathname === '/api/events') {
        const clientId = url.searchParams.get('clientId') || '';
        const userId = url.searchParams.get('userId') || '';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        if (clientId && userId) {
          activePresence.set(clientId, { clientId, userId, lastSeen: Date.now() });
          broadcast('presence', { onlineUserIds: getOnlineUserIds() });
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
          if (clientId) {
            activePresence.delete(clientId);
            broadcast('presence', { onlineUserIds: getOnlineUserIds() });
          }
        });
        return;
      }

      // Presence heartbeat
      if (req.method === 'POST' && pathname === '/api/presence') {
        const body = await readJsonBody(req);
        if (body.clientId && body.userId) {
          activePresence.set(String(body.clientId), {
            clientId: String(body.clientId),
            userId: String(body.userId),
            lastSeen: Date.now(),
          });
          const onlineUserIds = getOnlineUserIds();
          broadcast('presence', { onlineUserIds });
          sendJson(res, 200, { onlineUserIds });
          return;
        }
        sendJson(res, 400, { error: 'clientId and userId required' });
        return;
      }

      // Full workspace state
      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, {
          ...store.getSnapshot(),
          onlineUserIds: getOnlineUserIds(),
        });
        return;
      }

      // Workspace settings
      if (req.method === 'PATCH' && pathname === '/api/workspace') {
        const body = await readJsonBody(req);
        const workspace = await store.updateWorkspaceSettings(body, actorId);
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
        const header = ['Date', 'Book', 'Project', 'Type', 'Description', 'Category', 'Amount', 'Currency', 'Member', 'Notes', 'RecordedBy'];
        const rows = entries.map((a) => [
          a.date,
          bookMap.get(a.bookId) || 'Main Ledger',
          projMap.get(a.projectId) || 'General',
          a.type,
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
      if (schMatch && req.method === 'DELETE') {
        const deleted = await store.deleteScheduleItem(schMatch[1], actorId);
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

      // Uploaded media (images & video reels)
      if (req.method === 'GET' && pathname.startsWith('/uploads/')) {
        const rel = pathname.slice('/uploads/'.length);
        await serveStaticFile(req, res, store.uploadsDir, rel);
        return;
      }

      // Static frontend
      if (req.method === 'GET') {
        const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
        await serveStaticFile(req, res, publicDir, rel);
        return;
      }

      sendJson(res, 404, { error: 'Route not found' });
    } catch (err) {
      sendError(res, err);
    }
  });

  return {
    server,
    store,
    async start(port = Number(process.env.PORT) || 3456, host = '0.0.0.0') {
      await ensureStoreReady();
      await new Promise((resolve) => server.listen(port, host, resolve));
      return server.address();
    },
    async close() {
      for (const client of sseClients) {
        try {
          client.end();
        } catch {}
      }
      sseClients.clear();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const rootDir = __dirname;
const app = createApp({
  dataDir: path.join(rootDir, 'data'),
  publicDir: path.join(rootDir, 'public'),
});

if (require.main === module) {
  const port = Number(process.env.PORT) || 3456;
  app.start(port, '0.0.0.0').then((addr) => {
    const nets = os.networkInterfaces();
    const lanIps = [];
    for (const iface of Object.values(nets)) {
      for (const info of iface || []) {
        if (info.family === 'IPv4' && !info.internal) {
          lanIps.push(info.address);
        }
      }
    }
    console.log(`Common Ground workstation running on:`);
    console.log(`  Local:   http://localhost:${addr.port}`);
    for (const ip of lanIps) {
      console.log(`  Network: http://${ip}:${addr.port}`);
    }
  });
}

module.exports = app.server;
module.exports.createApp = createApp;
