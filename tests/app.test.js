const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

async function startTempApp() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-test-'));
  const app = createApp({
    dataDir: tmpDir,
    publicDir: path.join(__dirname, '..', 'public'),
  });
  const addr = await app.start(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    tmpDir,
    async cleanup() {
      await app.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    },
  };
}

async function signUp(ctx, { email, name, password = 'password123', inviteCode } = {}) {
  const res = await fetch(`${ctx.baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password, inviteCode }),
  });
  assert.equal(res.status, 201, await res.clone().text());
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return { cookie, me: await res.json() };
}

async function createWorkspace(ctx, cookie, name) {
  const res = await fetch(`${ctx.baseUrl}/api/workspaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ name }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

test('Common Ground multi-user workstation full lifecycle', async () => {
  const ctx = await startTempApp();
  try {
    // 1. Initial state & static index.html
    const htmlRes = await fetch(`${ctx.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Common Ground/);

    // Owner signs up and creates a workspace; Jordan joins with the invite code
    const owner = await signUp(ctx, { email: 'alex@example.com', name: 'Alex' });
    const created = await createWorkspace(ctx, owner.cookie, 'Studio Team');
    const wsId = created.workspaceId;
    const inviteCode = created.workspaces.find((w) => w.id === wsId).inviteCode;
    assert.match(inviteCode, /^[A-Z2-9]{8}$/);
    const O = { Cookie: owner.cookie, 'X-Workspace-Id': wsId };

    const jordanAuth = await signUp(ctx, { email: 'jordan@example.com', name: 'Jordan', inviteCode });
    const J = { Cookie: jordanAuth.cookie, 'X-Workspace-Id': wsId };

    const initRes = await fetch(`${ctx.baseUrl}/api/state`, { headers: O });
    assert.equal(initRes.status, 200);
    const initState = await initRes.json();
    assert.equal(initState.users.length, 2);
    const ownerUserId = initState.me.userId;
    const jordan = initState.users.find((u) => u.name === 'Jordan');
    assert.ok(jordan);

    // Members without a login (e.g. AI agents later) can still be added; duplicate names rejected
    const userRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...O },
      body: JSON.stringify({ name: 'Helper Bot', role: 'Assistant', color: '#7c3aed' }),
    });
    assert.equal(userRes.status, 201);

    const dupRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...O },
      body: JSON.stringify({ name: 'jordan' }),
    });
    assert.equal(dupRes.status, 409);

    // 2b. Create a project and post per-project discussion messages
    const projRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        name: 'Brand Refresh',
        description: 'Center discussion for brand assets',
        color: '#0f766e',
      }),
    });
    assert.equal(projRes.status, 201);
    const { project } = await projRes.json();
    assert.equal(project.name, 'Brand Refresh');

    const discRes = await fetch(`${ctx.baseUrl}/api/discussions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        projectId: project.id,
        text: 'Let us review the new logo palette here.',
        pinned: true,
      }),
    });
    assert.equal(discRes.status, 201);
    const { message } = await discRes.json();
    assert.equal(message.projectId, project.id);
    assert.equal(message.pinned, true);

    // 3. Jot points CRUD
    const noteRes = await fetch(`${ctx.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        title: 'Launch Checklist',
        points: ['Confirm venue', 'Print banners'],
        tags: ['ops', 'launch'],
        color: 'amber',
        pinned: true,
      }),
    });
    assert.equal(noteRes.status, 201);
    const { note } = await noteRes.json();
    assert.equal(note.createdBy, jordan.id);
    assert.equal(note.points.length, 2);

    const patchNoteRes = await fetch(`${ctx.baseUrl}/api/notes/${note.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...O },
      body: JSON.stringify({
        points: [...note.points, { text: 'Test sound system', highlighted: true }],
      }),
    });
    assert.equal(patchNoteRes.status, 200);
    const { note: updatedNote } = await patchNoteRes.json();
    assert.equal(updatedNote.points.length, 3);
    assert.equal(updatedNote.updatedBy, ownerUserId);

    // 4. To-do list CRUD
    const todoRes = await fetch(`${ctx.baseUrl}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        title: 'Finalize budget sheet',
        priority: 'high',
        assigneeId: jordan.id,
        dueDate: '2026-12-20',
      }),
    });
    assert.equal(todoRes.status, 201);
    const { todo } = await todoRes.json();
    assert.equal(todo.done, false);

    const toggleTodoRes = await fetch(`${ctx.baseUrl}/api/todos/${todo.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({ done: true }),
    });
    assert.equal(toggleTodoRes.status, 200);
    const { todo: doneTodo } = await toggleTodoRes.json();
    assert.equal(doneTodo.done, true);

    // 5. Image upload, serve & delete
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const imgRes = await fetch(`${ctx.baseUrl}/api/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        filename: 'pixel.png',
        mimeType: 'image/png',
        dataBase64: `data:image/png;base64,${tinyPngBase64}`,
        caption: 'Moodboard swatch',
        tags: ['brand'],
      }),
    });
    assert.equal(imgRes.status, 201);
    const { image } = await imgRes.json();
    assert.ok(image.url.startsWith('/uploads/'));

    const anonImgRes = await fetch(`${ctx.baseUrl}${image.url}`);
    assert.equal(anonImgRes.status, 401, 'uploads need a login');
    const fetchImgRes = await fetch(`${ctx.baseUrl}${image.url}`, { headers: O });
    assert.equal(fetchImgRes.status, 200);
    assert.equal(fetchImgRes.headers.get('content-type'), 'image/png');

    // 6. Accounts ledger & CSV export
    const acc1Res = await fetch(`${ctx.baseUrl}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        type: 'income',
        title: 'Client Deposit',
        amount: 1250.5,
        category: 'Sales',
        memberId: jordan.id,
        date: '2026-12-09',
        notes: 'Invoice #101',
      }),
    });
    assert.equal(acc1Res.status, 201);

    const acc2Res = await fetch(`${ctx.baseUrl}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...O },
      body: JSON.stringify({
        type: 'expense',
        title: 'Printer Paper',
        amount: 45.25,
        category: 'Supplies',
        memberId: ownerUserId,
        date: '2026-12-09',
      }),
    });
    assert.equal(acc2Res.status, 201);

    const csvRes = await fetch(`${ctx.baseUrl}/api/accounts/export.csv?workspaceId=${wsId}`, { headers: { Cookie: owner.cookie } });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /Client Deposit/);
    assert.match(csvText, /1250\.50/);
    assert.match(csvText, /Printer Paper/);

    // 6b. Schedule CRUD
    const schRes = await fetch(`${ctx.baseUrl}/api/schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        projectId: project.id,
        date: '2026-12-09',
        time: '14:30',
        title: 'Design Review',
        subtitle: 'Check moodboard & ledger',
      }),
    });
    assert.equal(schRes.status, 201);
    const { item: schItem } = await schRes.json();
    assert.equal(schItem.title, 'Design Review');

    const delSchRes = await fetch(`${ctx.baseUrl}/api/schedule/${schItem.id}`, {
      method: 'DELETE',
      headers: { ...J },
    });
    assert.equal(delSchRes.status, 200);

    // 6c. Watch Reels Together: YouTube Shorts link, binary upload, HTTP Range streaming, sync & delete
    const ytRes = await fetch(`${ctx.baseUrl}/api/reels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        projectId: project.id,
        title: 'Product Teaser Short',
        url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      }),
    });
    assert.equal(ytRes.status, 201);
    const { reel: ytReel } = await ytRes.json();
    assert.equal(ytReel.sourceType, 'youtube');
    assert.match(ytReel.url, /youtube\.com\/embed\/dQw4w9WgXcQ/);

    const fakeMp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
    const upReelRes = await fetch(`${ctx.baseUrl}/api/reels/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'video/mp4',
        'X-File-Name': encodeURIComponent('demo-reel.mp4'),
        'X-Title': encodeURIComponent('Demo Reel'),
        'X-Project-Id': project.id,
        ...J,
      },
      body: fakeMp4,
    });
    assert.equal(upReelRes.status, 201);
    const { reel: uploadedReel } = await upReelRes.json();
    assert.equal(uploadedReel.sourceType, 'upload');

    const rangeRes = await fetch(`${ctx.baseUrl}${uploadedReel.url}`, {
      headers: { ...O, Range: 'bytes=0-7' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
    assert.equal((await rangeRes.arrayBuffer()).byteLength, 8);

    const syncRes = await fetch(`${ctx.baseUrl}/api/reels/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        projectId: project.id,
        activeReelId: uploadedReel.id,
        playing: true,
        currentTime: 3.5,
      }),
    });
    assert.equal(syncRes.status, 200);
    const { reelState } = await syncRes.json();
    assert.equal(reelState.playing, true);
    assert.equal(reelState.currentTime, 3.5);

    const delReelRes = await fetch(`${ctx.baseUrl}/api/reels/${uploadedReel.id}`, {
      method: 'DELETE',
      headers: { ...J },
    });
    assert.equal(delReelRes.status, 200);

    // 6d. Multiple Account Books
    const bookRes = await fetch(`${ctx.baseUrl}/api/books`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({ name: 'Travel Book', icon: 'TB', color: '#0891b2' }),
    });
    assert.equal(bookRes.status, 201);
    const { book } = await bookRes.json();
    assert.equal(book.icon, 'TB');

    const bookAccRes = await fetch(`${ctx.baseUrl}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        projectId: project.id,
        bookId: book.id,
        type: 'expense',
        title: 'Train Ticket',
        amount: 60,
        memberId: jordan.id,
      }),
    });
    assert.equal(bookAccRes.status, 201);
    const { entry: bookEntry } = await bookAccRes.json();
    assert.equal(bookEntry.bookId, book.id);

    const bookCsvRes = await fetch(`${ctx.baseUrl}/api/accounts/export.csv?bookId=${book.id}`, { headers: O });
    const bookCsv = await bookCsvRes.text();
    assert.match(bookCsv, /Train Ticket/);
    assert.doesNotMatch(bookCsv, /Client Deposit/);

    const delBookRes = await fetch(`${ctx.baseUrl}/api/books/${book.id}`, {
      method: 'DELETE',
      headers: { ...J },
    });
    assert.equal(delBookRes.status, 200);

    // 6e. Documents Pool upload & delete
    const docRes = await fetch(`${ctx.baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        'X-File-Name': encodeURIComponent('notes.txt'),
        'X-Title': encodeURIComponent('Project Brief'),
        'X-Project-Id': project.id,
        ...J,
      },
      body: Buffer.from('Common Ground shared doc content', 'utf8'),
    });
    assert.equal(docRes.status, 201);
    const { document: uploadedDoc } = await docRes.json();
    assert.equal(uploadedDoc.ext, 'TXT');

    const docGetRes = await fetch(`${ctx.baseUrl}${uploadedDoc.url}`, { headers: O });
    assert.equal(docGetRes.status, 200);

    const delDocRes = await fetch(`${ctx.baseUrl}/api/documents/${uploadedDoc.id}`, {
      method: 'DELETE',
      headers: { ...J },
    });
    assert.equal(delDocRes.status, 200);

    // 6f. Interactive Whiteboard shapes, undo & clear
    const wbAddRes = await fetch(`${ctx.baseUrl}/api/whiteboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({
        projectId: project.id,
        type: 'rect',
        color: '#f39c12',
        width: 4,
        x1: 20,
        y1: 20,
        x2: 140,
        y2: 90,
      }),
    });
    assert.equal(wbAddRes.status, 201);

    const wbUndoRes = await fetch(`${ctx.baseUrl}/api/whiteboard/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({ projectId: project.id }),
    });
    assert.equal(wbUndoRes.status, 200);
    assert.ok((await wbUndoRes.json()).removedId);

    const wbClearRes = await fetch(`${ctx.baseUrl}/api/whiteboard/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...J },
      body: JSON.stringify({ projectId: project.id }),
    });
    assert.equal(wbClearRes.status, 200);

    // 7. Delete image and verify upload cleanup
    const delImgRes = await fetch(`${ctx.baseUrl}/api/images/${image.id}`, {
      method: 'DELETE',
      headers: { ...J },
    });
    assert.equal(delImgRes.status, 200);

    const missingImgRes = await fetch(`${ctx.baseUrl}${image.url}`, { headers: O });
    assert.equal(missingImgRes.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test('Workflow designer saves a cleaned graph per project', async () => {
  const ctx = await startTempApp();
  try {
    const owner = await signUp(ctx, { email: 'wf@example.com', name: 'Flo' });
    const { workspaceId } = await createWorkspace(ctx, owner.cookie, 'Flows');
    const H = { Cookie: owner.cookie, 'X-Workspace-Id': workspaceId };
    const { projects } = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: H })).json();
    const projectId = projects[0].id;
    const res = await fetch(`${ctx.baseUrl}/api/workflows`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...H },
      body: JSON.stringify({
        projectId,
        nodes: [
          { id: 'a', kind: 'start', label: 'Kickoff', x: 10, y: 20 },
          { id: 'b', kind: 'bogus', label: 'Build', status: 'doing', x: -50, y: 9999 },
        ],
        edges: [
          { from: 'a', to: 'b' },
          { from: 'a', to: 'missing' },
          { from: 'b', to: 'b' },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const { workflow } = await res.json();
    assert.equal(workflow.nodes.length, 2);
    assert.equal(workflow.nodes[1].kind, 'task');
    assert.equal(workflow.nodes[1].x, 0);
    assert.equal(workflow.nodes[1].y, 4000);
    assert.deepEqual(workflow.edges, [{ from: 'a', to: 'b' }]);

    const state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: H })).json();
    assert.equal(state.workflows[projectId].nodes[0].label, 'Kickoff');
  } finally {
    await ctx.cleanup();
  }
});

test('Logins, workspaces, invites and isolation between workspaces', async () => {
  const ctx = await startTempApp();
  try {
    // Not logged in
    assert.equal((await fetch(`${ctx.baseUrl}/api/state`)).status, 401);
    const anon = await (await fetch(`${ctx.baseUrl}/api/auth/me`)).json();
    assert.equal(anon.account, null);

    // Validation
    const bad = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'x@example.com', name: 'X', password: 'short' }),
    });
    assert.equal(bad.status, 400);

    const a = await signUp(ctx, { email: 'a@example.com', name: 'Ann' });
    const b = await signUp(ctx, { email: 'b@example.com', name: 'Ben' });
    const dupEmail = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'A@example.com', name: 'Again', password: 'password123' }),
    });
    assert.equal(dupEmail.status, 409);

    const wsA = await createWorkspace(ctx, a.cookie, 'Ann Co');
    const wsB = await createWorkspace(ctx, b.cookie, 'Ben Co');

    // Ben cannot read Ann's workspace
    const forbidden = await fetch(`${ctx.baseUrl}/api/state`, { headers: { Cookie: b.cookie, 'X-Workspace-Id': wsA.workspaceId } });
    assert.equal(forbidden.status, 403);

    // A note in Ann's workspace does not show up in Ben's
    await fetch(`${ctx.baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: a.cookie, 'X-Workspace-Id': wsA.workspaceId },
      body: JSON.stringify({ title: 'Secret plan', points: ['x'] }),
    });
    const benState = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { Cookie: b.cookie, 'X-Workspace-Id': wsB.workspaceId } })).json();
    assert.ok(!benState.notes.some((n) => n.title === 'Secret plan'));
    assert.equal(benState.workspace.name, 'Ben Co');

    // Wrong invite code, then the right one
    const badJoin = await fetch(`${ctx.baseUrl}/api/workspaces/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: b.cookie },
      body: JSON.stringify({ code: 'NOPE1234' }),
    });
    assert.equal(badJoin.status, 404);
    const code = wsA.workspaces.find((w) => w.id === wsA.workspaceId).inviteCode;
    const join = await fetch(`${ctx.baseUrl}/api/workspaces/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: b.cookie },
      body: JSON.stringify({ code: code.toLowerCase() }),
    });
    assert.equal(join.status, 200);
    const joined = await join.json();
    assert.equal(joined.workspaces.length, 2);
    const benInA = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { Cookie: b.cookie, 'X-Workspace-Id': wsA.workspaceId } })).json();
    assert.ok(benInA.notes.some((n) => n.title === 'Secret plan'));
    assert.equal(benInA.me.role, 'member');

    // Only the owner sees the invite code and can manage members
    assert.equal(joined.workspaces.find((w) => w.id === wsA.workspaceId).inviteCode, undefined);
    const notOwner = await fetch(`${ctx.baseUrl}/api/workspaces/${wsA.workspaceId}/invite`, { method: 'POST', headers: { Cookie: b.cookie } });
    assert.equal(notOwner.status, 403);
    const benAccountId = joined.account.id;
    const kick = await fetch(`${ctx.baseUrl}/api/workspaces/${wsA.workspaceId}/members/${benAccountId}`, { method: 'DELETE', headers: { Cookie: a.cookie } });
    assert.equal(kick.status, 200);
    const afterKick = await fetch(`${ctx.baseUrl}/api/state`, { headers: { Cookie: b.cookie, 'X-Workspace-Id': wsA.workspaceId } });
    assert.equal(afterKick.status, 403);

    // Login / logout
    const wrong = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.com', password: 'wrongpass1' }),
    });
    assert.equal(wrong.status, 401);
    const login = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.com', password: 'password123' }),
    });
    assert.equal(login.status, 200);
    const cookie2 = login.headers.get('set-cookie').split(';')[0];
    await fetch(`${ctx.baseUrl}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookie2 } });
    const afterLogout = await (await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: cookie2 } })).json();
    assert.equal(afterLogout.account, null);
  } finally {
    await ctx.cleanup();
  }
});

test('First signup claims the workspace that existed before logins', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-legacy-'));
  await fs.writeFile(path.join(tmpDir, 'store.json'), JSON.stringify({ workspace: { name: 'Old Data', currency: 'USD' } }));
  const app = createApp({ dataDir: tmpDir, publicDir: path.join(__dirname, '..', 'public') });
  const addr = await app.start(0, '127.0.0.1');
  const ctx = { baseUrl: `http://127.0.0.1:${addr.port}` };
  try {
    const first = await signUp(ctx, { email: 'first@example.com', name: 'First' });
    assert.equal(first.me.workspaces.length, 1);
    assert.equal(first.me.workspaces[0].id, 'ws_main');
    assert.equal(first.me.workspaces[0].role, 'owner');
    const st = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: { Cookie: first.cookie, 'X-Workspace-Id': 'ws_main' } })).json();
    assert.equal(st.workspace.name, 'Old Data');
    assert.ok(st.users.some((u) => u.name === 'First' && u.accountId));

    const second = await signUp(ctx, { email: 'second@example.com', name: 'Second' });
    assert.equal(second.me.workspaces.length, 0);
  } finally {
    await app.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 3: shared docs & decks, Word/PowerPoint round-trip, links, submissions, meetings, agents', async () => {
  const ctx = await startTempApp();
  try {
    const owner = await signUp(ctx, { email: 'boss@example.com', name: 'Boss' });
    const created = await createWorkspace(ctx, owner.cookie, 'P3');
    const wsId = created.workspaceId;
    const code = created.workspaces.find((w) => w.id === wsId).inviteCode;
    const mate = await signUp(ctx, { email: 'mate@example.com', name: 'Mate', inviteCode: code });
    const O = { 'Content-Type': 'application/json', Cookie: owner.cookie, 'X-Workspace-Id': wsId };
    const M = { 'Content-Type': 'application/json', Cookie: mate.cookie, 'X-Workspace-Id': wsId };
    const call = async (method, url, headers, body, expected = 200) => {
      const res = await fetch(`${ctx.baseUrl}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      assert.equal(res.status, expected, `${method} ${url}: ${text}`);
      return text ? JSON.parse(text) : {};
    };

    // --- Doc: create, edit (sanitized), export .docx, re-import
    const { file: doc } = await call('POST', '/api/files', O, { kind: 'doc', title: 'Plan' }, 201);
    assert.match(doc.html, /<h1>Plan<\/h1>/);
    const { file: edited } = await call('PATCH', `/api/files/${doc.id}`, M, {
      html: '<h1>Plan</h1><p onclick="x">Hello <b>team</b></p><script>alert(1)</script><ul><li>One</li><li>Two</li></ul><a href="javascript:alert(1)">bad</a>',
      baseVersion: doc.version,
    });
    assert.doesNotMatch(edited.html, /script|onclick|javascript/);
    assert.match(edited.html, /<b>team<\/b>/);
    const state1 = await call('GET', '/api/state', O);
    const meta = state1.files.find((f) => f.id === doc.id);
    assert.equal(meta.html, undefined, 'file bodies are not pushed in the snapshot');
    assert.ok(meta.wordCount > 0);

    const docxRes = await fetch(`${ctx.baseUrl}/api/files/${doc.id}/export`, { headers: O });
    assert.equal(docxRes.status, 200);
    const docxBuf = Buffer.from(await docxRes.arrayBuffer());
    assert.equal(docxBuf.subarray(0, 2).toString(), 'PK');
    const reimport = await fetch(`${ctx.baseUrl}/api/files/import`, {
      method: 'POST',
      headers: { Cookie: owner.cookie, 'X-Workspace-Id': wsId, 'X-File-Name': encodeURIComponent('Plan copy.docx'), 'Content-Type': 'application/octet-stream' },
      body: docxBuf,
    });
    assert.equal(reimport.status, 201);
    const { file: docCopy } = await reimport.json();
    assert.equal(docCopy.kind, 'doc');
    assert.match(docCopy.html, /team/);
    assert.match(docCopy.html, /<li>One<\/li>/);

    // --- Deck: slides edited one by one, export .pptx, re-import
    const { file: deck } = await call('POST', '/api/files', O, { kind: 'deck', title: 'Pitch' }, 201);
    assert.equal(deck.slides.length, 1);
    const { slide: s2 } = await call('POST', `/api/files/${deck.id}/slides`, M, { layout: 'content', title: 'Problem', body: 'Slow\nExpensive', notes: 'Say it calmly' }, 201);
    await call('PUT', `/api/files/${deck.id}/slides/${s2.id}`, O, { title: 'The problem', bg: '#000000', color: 'not-a-color' });
    const { file: deck2 } = await call('GET', `/api/files/${deck.id}`, O);
    assert.equal(deck2.slides[1].title, 'The problem');
    assert.equal(deck2.slides[1].body, 'Slow\nExpensive');
    assert.equal(deck2.slides[1].color, '#1f2937');
    await call('POST', `/api/files/${deck.id}/slides/reorder`, O, { order: [s2.id, deck.slides[0].id] });
    const pptxRes = await fetch(`${ctx.baseUrl}/api/files/${deck.id}/export`, { headers: O });
    assert.equal(pptxRes.status, 200);
    const pptxBuf = Buffer.from(await pptxRes.arrayBuffer());
    const deckImport = await fetch(`${ctx.baseUrl}/api/files/import`, {
      method: 'POST',
      headers: { Cookie: owner.cookie, 'X-Workspace-Id': wsId, 'X-File-Name': encodeURIComponent('Pitch.pptx') },
      body: pptxBuf,
    });
    assert.equal(deckImport.status, 201);
    const { file: deckCopy } = await deckImport.json();
    assert.equal(deckCopy.slides.length, 2);
    assert.equal(deckCopy.slides[0].title, 'The problem');
    assert.match(deckCopy.slides[0].body, /Expensive/);
    assert.equal(deckCopy.slides[0].notes, 'Say it calmly');
    await call('DELETE', `/api/files/${deck.id}/slides/${s2.id}`, O);
    await call('DELETE', `/api/files/${deck.id}/slides/${deck.slides[0].id}`, O, undefined, 400); // last slide stays

    const badImport = await fetch(`${ctx.baseUrl}/api/files/import`, {
      method: 'POST',
      headers: { Cookie: owner.cookie, 'X-Workspace-Id': wsId, 'X-File-Name': 'notes.txt' },
      body: 'hello',
    });
    assert.equal(badImport.status, 400);

    // --- Cloud links
    const { link } = await call('POST', '/api/links', M, { url: 'https://drive.google.com/file/d/AbC_123/view?usp=sharing', title: 'Brief' }, 201);
    assert.equal(link.provider, 'google-drive');
    assert.equal(link.embedUrl, 'https://drive.google.com/file/d/AbC_123/preview');
    await call('POST', '/api/links', M, { url: 'javascript:alert(1)' }, 400);

    // --- Submit work & review
    const { todo } = await call('POST', '/api/todos', O, { title: 'Write intro', assigneeId: '' }, 201);
    await call('POST', `/api/todos/${todo.id}/submit`, M, {}, 400);
    const { todo: submitted } = await call('POST', `/api/todos/${todo.id}/submit`, M, { note: 'Done, see doc', fileId: doc.id });
    assert.equal(submitted.submission.status, 'submitted');
    await call('POST', `/api/todos/${todo.id}/review`, M, { decision: 'approved' }, 403);
    const { todo: approved } = await call('POST', `/api/todos/${todo.id}/review`, O, { decision: 'approved', comment: 'Great' });
    assert.equal(approved.done, true);

    // --- AI agents
    const { agent } = await call('POST', '/api/agents', M, { name: 'Nova', specialty: 'planner' }, 201);
    assert.equal(agent.isAgent, true);
    const { todo: agentTodo } = await call('POST', '/api/todos', O, { title: 'Draft timeline', assigneeId: agent.id, priority: 'high' }, 201);
    const work = await call('POST', `/api/agents/${agent.id}/work`, O, {});
    assert.equal(work.todo.id, agentTodo.id);
    assert.equal(work.todo.submission.status, 'submitted');
    assert.equal(work.todo.submission.by, agent.id);
    const report = await call('POST', `/api/agents/${agent.id}/report`, O, {});
    assert.match(report.message.text, /Status report from Nova/);
    assert.match(report.message.text, /1 waiting for review/);
    const docEdit = await call('POST', `/api/agents/${agent.id}/edit`, O, { fileId: doc.id });
    assert.match(docEdit.file.html, /Next steps/);
    assert.match(docEdit.file.html, /data-agent="Nova"/);
    const deckEdit = await call('POST', `/api/agents/${agent.id}/edit`, O, { fileId: deck.id });
    assert.equal(deckEdit.slide.title, 'Next steps');

    // --- Meeting room with an AI agent
    await call('POST', '/api/meeting/start', M, { title: 'Standup', meetLink: 'https://evil.example.com' }, 400);
    const { meeting } = await call('POST', '/api/meeting/start', M, { title: 'Standup', meetLink: 'https://meet.google.com/abc-defg-hij' }, 201);
    assert.equal(meeting.meetLink, 'https://meet.google.com/abc-defg-hij');
    await call('POST', '/api/meeting/start', O, { title: 'Second' }, 409);
    await call('POST', '/api/meeting/agent', O, { agentId: agent.id });
    const live = await call('GET', '/api/state', O);
    assert.deepEqual(live.meeting.agentIds, [agent.id]);
    assert.equal(live.users.find((u) => u.id === agent.id).agent.status, 'in meeting');
    await call('POST', '/api/meeting/end', O, {});
    const after = await call('GET', '/api/state', O);
    assert.equal(after.meeting, null);
    assert.equal(after.meetings[0].title, 'Standup');
    assert.ok(after.discussions.some((d) => d.userId === agent.id && /Meeting notes by Nova/.test(d.text)));

    // Only the person who added an agent (or the owner) can remove it
    const third = await signUp(ctx, { email: 'third@example.com', name: 'Third', inviteCode: code });
    const T = { 'Content-Type': 'application/json', Cookie: third.cookie, 'X-Workspace-Id': wsId };
    await call('DELETE', `/api/agents/${agent.id}`, T, undefined, 403);
    await call('DELETE', `/api/agents/${agent.id}`, M);
  } finally {
    await ctx.cleanup();
  }
});

test('Production hardening: headers, CSRF, rate limits, safe uploads, health', async () => {
  const ctx = await startTempApp();
  try {
    const health = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    // Security headers on the page, gzip for big text files, 304 when unchanged
    const page = await fetch(`${ctx.baseUrl}/`);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    const js = await fetch(`${ctx.baseUrl}/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(js.headers.get('content-encoding'), 'gzip');
    const again = await fetch(`${ctx.baseUrl}/app.js`, { headers: { 'If-None-Match': js.headers.get('etag') } });
    assert.equal(again.status, 304);

    const owner = await signUp(ctx, { email: 'sec@example.com', name: 'Sec' });
    const created = await createWorkspace(ctx, owner.cookie, 'Secure Team');
    const H = { Cookie: owner.cookie, 'X-Workspace-Id': created.workspaceId, 'Content-Type': 'application/json' };

    // Cross-site requests that change data are refused; same-site ones work
    const evil = await fetch(`${ctx.baseUrl}/api/todos`, {
      method: 'POST',
      headers: { ...H, Origin: 'https://evil.example' },
      body: JSON.stringify({ title: 'pwned' }),
    });
    assert.equal(evil.status, 403);
    const ok = await fetch(`${ctx.baseUrl}/api/todos`, {
      method: 'POST',
      headers: { ...H, Origin: ctx.baseUrl },
      body: JSON.stringify({ title: 'Legit task' }),
    });
    assert.equal(ok.status, 201);

    // Uploaded HTML can't run script on our site: downloaded, sandboxed, sniffing off
    const state = await (await fetch(`${ctx.baseUrl}/api/state`, { headers: H })).json();
    const docRes = await fetch(`${ctx.baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: {
        Cookie: owner.cookie,
        'X-Workspace-Id': created.workspaceId,
        'Content-Type': 'text/html',
        'X-File-Name': encodeURIComponent('evil.html'),
        'X-Project-Id': state.projects[0].id,
      },
      body: Buffer.from('<script>alert(1)</script>', 'utf8'),
    });
    assert.equal(docRes.status, 201, await docRes.clone().text());
    const { document: doc } = await docRes.json();
    const served = await fetch(`${ctx.baseUrl}${doc.url}`, { headers: H });
    assert.equal(served.headers.get('content-disposition'), 'attachment');
    assert.match(served.headers.get('content-security-policy'), /sandbox/);

    // Call settings (STUN/TURN) are served to members
    const cfg = await (await fetch(`${ctx.baseUrl}/api/config`, { headers: H })).json();
    assert.ok(Array.isArray(cfg.iceServers) && cfg.iceServers.length >= 1);

    // Repeated wrong passwords get rate limited, even with the right one afterwards
    let last;
    for (let i = 0; i < 9; i += 1) {
      last = await fetch(`${ctx.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'sec@example.com', password: 'wrong-password' }),
      });
    }
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get('retry-after')) > 0);
  } finally {
    await ctx.cleanup();
  }
});

test('Page only loads scripts and styles that exist and that its own security policy allows', async () => {
  const publicDir = path.join(__dirname, '..', 'public');
  const html = await fs.readFile(path.join(publicDir, 'index.html'), 'utf8');
  const assets = [...html.matchAll(/<(?:script|link|img)\b[^>]*?\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(assets.includes('/ui.js') && assets.includes('/design.css') && assets.includes('/desk.js'));
  for (const asset of assets) {
    assert.ok(asset.startsWith('/') && !asset.startsWith('//'), `${asset} is on another site, which the page policy blocks`);
    await assert.doesNotReject(fs.access(path.join(publicDir, asset)), `${asset} is missing`);
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids must be unique');
});
