const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createApp } = require('../server');

// Two people in one workspace: Asha owns it, Ravi is a member.
async function startTeam(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-trust-'));
  const app = createApp({ dataDir, publicDir: path.join(__dirname, '..', 'public') });
  const { port } = await app.start(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  let running = true;
  const stop = async () => { if (running) await app.close(); running = false; };
  t.after(async () => {
    await stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const send = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0], data: await res.json().catch(() => ({})) };
  };
  const signUp = (name, extra) => send('POST', '/api/auth/register', { name, email: `${name.toLowerCase()}@example.com`, password: 'password123', ...extra });
  const asha = await signUp('Asha');
  const { data: ws } = await send('POST', '/api/workspaces', { name: 'Brewly' }, { Cookie: asha.cookie });
  const ravi = await signUp('Ravi', { inviteCode: ws.workspaces[0].inviteCode });
  const as = (who) => async (method, url, body, expected = 200) => {
    const res = await send(method, url, body, { Cookie: who.cookie, 'X-Workspace-Id': ws.workspaceId });
    assert.equal(res.status, expected, `${method} ${url}: ${JSON.stringify(res.data).slice(0, 300)}`);
    return res.data;
  };
  return { base, dataDir, stop, send, asha, ravi, wsId: ws.workspaceId, a: as(asha), r: as(ravi) };
}

test('A member cannot change the money, the workspace or other people’s things', async (t) => {
  const { a, r } = await startTeam(t);
  const { entry } = await a('POST', '/api/accounts', { type: 'income', title: 'Angel round', amount: 500000 }, 201);
  await r('PATCH', `/api/accounts/${entry.id}`, { amount: 5 }, 403);
  await r('DELETE', `/api/accounts/${entry.id}`, undefined, 403);
  await r('PATCH', '/api/workspace', { name: 'Ravi Inc' }, 403);
  const state = await a('GET', '/api/state');
  assert.equal(state.accounts[0].amount, 500000);
  assert.equal(state.workspace.name, 'Brewly');

  const { project } = await a('POST', '/api/projects', { name: 'Beta' }, 201);
  const { book } = await a('POST', '/api/books', { name: 'Payroll' }, 201);
  const { note } = await a('POST', '/api/notes', { title: 'Plan' }, 201);
  const { todo } = await a('POST', '/api/todos', { title: 'Hire' }, 201);
  const { item } = await a('POST', '/api/schedule', { title: 'Call', date: '2027-01-05', time: '10:00' }, 201);
  const { file } = await a('POST', '/api/files', { kind: 'doc', title: 'Pitch' }, 201);
  const { link } = await a('POST', '/api/links', { url: 'https://example.com', title: 'Site' }, 201);
  const theirs = { projects: project, books: book, notes: note, todos: todo, schedule: item, files: file, links: link };
  for (const [list, x] of Object.entries(theirs)) await r('DELETE', `/api/${list}/${x.id}`, undefined, 403);

  // Working together still works, and so does managing your own things
  await r('PATCH', `/api/todos/${todo.id}`, { done: true });
  const own = await r('POST', '/api/accounts', { type: 'expense', title: 'Taxi', amount: 10 }, 201);
  await r('PATCH', `/api/accounts/${own.entry.id}`, { amount: 12 });
  await r('DELETE', `/api/accounts/${own.entry.id}`);
  const { agent } = await r('POST', '/api/agents', { name: 'Nova', specialty: 'planner' }, 201);
  const { message } = await r('POST', `/api/agents/${agent.id}/report`, {});
  await r('DELETE', `/api/discussions/${message.id}`);
  await a('DELETE', `/api/notes/${note.id}`);
});

test('Deleting a project puts everything away and restoring brings it all back', async (t) => {
  const { a, r } = await startTeam(t);
  const { project } = await a('POST', '/api/projects', { name: 'Launch' }, 201);
  const projectId = project.id;
  const make = async () => {
    await r('POST', '/api/discussions', { projectId, text: 'First message' }, 201);
    await a('POST', '/api/notes', { projectId, title: 'Positioning' }, 201);
    await a('POST', '/api/todos', { projectId, title: 'Pricing page' }, 201);
    await a('POST', '/api/schedule', { projectId, title: 'Demo', date: '2027-01-05', time: '10:00' }, 201);
    await a('POST', '/api/files', { projectId, kind: 'doc', title: 'Pitch notes' }, 201);
    await a('POST', '/api/links', { projectId, url: 'https://example.com', title: 'Cap table' }, 201);
    await a('POST', '/api/whiteboard', { projectId, type: 'rect', x1: 1, y1: 1, x2: 9, y2: 9 }, 201);
    await a('PUT', '/api/workflows', { projectId, nodes: [{ id: 'n1', type: 'task', label: 'Build', x: 1, y: 1 }], edges: [] });
  };
  await make();
  await a('POST', '/api/accounts', { projectId, type: 'income', title: 'Angel round', amount: 900 }, 201);
  const lists = ['discussions', 'notes', 'todos', 'schedule', 'files', 'links'];
  const count = (s) => lists.map((k) => s[k].filter((x) => x.projectId === projectId).length);

  await a('DELETE', `/api/projects/${projectId}`);
  const gone = await r('GET', '/api/state');
  assert.deepEqual(count(gone), [0, 0, 0, 0, 0, 0], 'nothing is left pointing at a missing project');
  assert.equal(gone.accounts[0].amount, 900, 'the balance does not change');
  assert.ok(gone.projects.some((p) => p.id === gone.accounts[0].projectId));
  assert.deepEqual(Object.keys(gone.deletedProjects[0]).sort(), ['color', 'createdBy', 'deletedAt', 'deletedBy', 'id', 'name']);

  await r('POST', `/api/projects/${projectId}/restore`, {}, 403);
  await a('POST', '/api/projects', { name: 'Launch' }, 201); // the name was taken meanwhile
  const { project: back } = await a('POST', `/api/projects/${projectId}/restore`, {});
  assert.equal(back.name, 'Launch (restored)');
  const after = await a('GET', '/api/state');
  assert.deepEqual(count(after), [1, 1, 1, 1, 1, 1]);
  assert.equal(after.accounts[0].projectId, projectId);
  assert.equal(after.whiteboard[projectId].length ?? after.whiteboard[projectId].items?.length, 1);
  assert.equal(after.workflows[projectId].nodes.length, 1);
  assert.equal(after.deletedProjects.length, 0);
  await a('POST', `/api/projects/${projectId}/restore`, {}, 404);
});

test('Only the author can reword a message, and it says it was edited', async (t) => {
  const { a, r } = await startTeam(t);
  const { message } = await r('POST', '/api/discussions', { text: 'Ship on Friday' }, 201);
  await a('PATCH', `/api/discussions/${message.id}`, { text: 'Ship never', pinned: true }, 403);
  const untouched = (await a('GET', '/api/state')).discussions.find((d) => d.id === message.id);
  assert.equal(untouched.text, 'Ship on Friday');
  assert.equal(Boolean(untouched.pinned), false);
  const { message: pinned } = await a('PATCH', `/api/discussions/${message.id}`, { pinned: true });
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.editedAt, undefined, 'pinning is not an edit');
  const { message: edited } = await r('PATCH', `/api/discussions/${message.id}`, { text: 'Ship on Monday' });
  assert.equal(edited.text, 'Ship on Monday');
  assert.ok(edited.editedAt);
});

test('Passwords can be changed and recovered, and that logs out everyone else', async (t) => {
  const { send, asha, a, base, wsId, dataDir, stop } = await startTeam(t);
  const login = (password) => send('POST', '/api/auth/login', { email: 'asha@example.com', password });
  const { recoveryCode } = asha.data;
  assert.match(recoveryCode, /^([A-Z2-9]{5}-){3}[A-Z2-9]{5}$/);
  const saved = await fs.readFile(path.join(dataDir, 'auth.json'), 'utf8');
  assert.ok(!saved.includes(recoveryCode) && !saved.includes(recoveryCode.replaceAll('-', '')), 'only a hash is stored');

  const other = await login('password123');
  const live = await fetch(`${base}/api/events?clientId=other&workspaceId=${wsId}`, { headers: { Cookie: other.cookie } });
  assert.equal(live.status, 200);
  await a('POST', '/api/auth/password', { currentPassword: 'wrong-one', newPassword: 'new-password-1' }, 403);
  await a('POST', '/api/auth/password', { currentPassword: 'password123', newPassword: 'short' }, 400);
  await a('POST', '/api/auth/password', { currentPassword: 'password123', newPassword: 'new-password-1' });
  await live.text(); // ends only because the server closed the other device's live updates
  assert.equal((await login('password123')).status, 401);
  assert.equal((await send('GET', '/api/auth/me', undefined, { Cookie: other.cookie })).data.account, null);
  await a('GET', '/api/state'); // the device that changed it stays logged in

  const reset = (code, email = 'asha@example.com') => send('POST', '/api/auth/reset', { email, code, newPassword: 'new-password-2' });
  const wrong = await reset('AAAAA-AAAAA-AAAAA-AAAAA');
  const unknown = await reset(recoveryCode, 'nobody@example.com');
  assert.deepEqual([wrong.status, wrong.data], [unknown.status, unknown.data], 'does not reveal which emails exist');
  assert.equal(wrong.status, 401);
  const ok = await reset(recoveryCode.toLowerCase().replaceAll('-', ' '));
  assert.equal(ok.status, 200);
  assert.notEqual(ok.data.recoveryCode, recoveryCode);
  assert.equal((await reset(recoveryCode)).status, 401, 'each code works once');
  await a('GET', '/api/state', undefined, 401);
  assert.equal((await login('new-password-2')).status, 200);

  // The person running the server can issue a code when both are lost
  await stop();
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(__dirname, '..', 'scripts', 'recovery-code.js'), 'asha@example.com'], { env: { ...process.env, DATA_DIR: dataDir } });
  const issued = stdout.match(/([A-Z2-9]{5}-){3}[A-Z2-9]{5}/)[0];
  const app = createApp({ dataDir, publicDir: path.join(__dirname, '..', 'public') });
  t.after(() => app.close());
  const { port } = await app.start(0, '127.0.0.1');
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'asha@example.com', code: issued, newPassword: 'new-password-3' }),
  });
  assert.equal(res.status, 200);
});

test('A removed member stops receiving live updates', async (t) => {
  const { a, asha, ravi, send, base, wsId } = await startTeam(t);
  const live = await fetch(`${base}/api/events?clientId=ravi&workspaceId=${wsId}`, { headers: { Cookie: ravi.cookie } });
  await send('DELETE', `/api/workspaces/${wsId}/members/${ravi.data.account.id}`, undefined, { Cookie: asha.cookie });
  await a('POST', '/api/discussions', { text: 'Private now' }, 201);
  assert.doesNotMatch(await live.text(), /Private now/);
});

test('Two people in one document never lose text, and earlier versions can be restored', async (t) => {
  const { a, r } = await startTeam(t);
  const { file } = await a('POST', '/api/files', { kind: 'doc', title: 'Plan', html: '<p>Start</p>' }, 201);
  const url = `/api/files/${file.id}`;
  await a('PATCH', url, { html: '<p>Asha wrote this</p>', baseVersion: file.version });
  const clash = await r('PATCH', url, { html: '<p>Ravi wrote this</p>', title: 'Hijacked', baseVersion: file.version }, 409);
  assert.equal(clash.conflict, true);
  assert.match(clash.file.html, /Asha wrote this/);
  assert.equal(clash.file.versions, undefined);
  const now = (await a('GET', url)).file;
  assert.match(now.html, /Asha wrote this/);
  assert.equal(now.title, 'Plan');

  // Ravi chooses his own: Asha's is kept
  await r('PATCH', url, { html: '<p>Ravi wrote this</p>', baseVersion: now.version, keepPrevious: true });
  const { versions } = await a('GET', `${url}/versions`);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].html, undefined);
  const { version } = await a('GET', `${url}/versions/${versions[0].id}`);
  assert.match(version.html, /Asha wrote this/);
  const restored = await a('POST', `${url}/versions/${versions[0].id}/restore`, {});
  assert.match(restored.file.html, /Asha wrote this/);
  const latest = (await a('GET', `${url}/versions`)).versions[0];
  assert.match((await a('GET', `${url}/versions/${latest.id}`)).version.html, /Ravi wrote this/, 'a restore can be undone');

  // Saving every second does not flood the history
  let v = restored.file.version;
  for (let i = 0; i < 15; i += 1) v = (await a('PATCH', url, { html: `<p>Draft ${i}</p>`, baseVersion: v })).file.version;
  assert.ok((await a('GET', `${url}/versions`)).versions.length <= 4);

  const { file: deck } = await a('POST', '/api/files', { kind: 'deck', title: 'Pitch' }, 201);
  const { slide } = await a('POST', `/api/files/${deck.id}/slides`, { title: 'Problem' }, 201);
  await r('DELETE', `/api/files/${deck.id}/slides/${slide.id}`);
  const deckVersion = (await a('GET', `/api/files/${deck.id}/versions`)).versions[0];
  const { file: fixed } = await a('POST', `/api/files/${deck.id}/versions/${deckVersion.id}/restore`, {});
  assert.ok(fixed.slides.some((s) => s.title === 'Problem'));
  const state = await a('GET', '/api/state');
  assert.ok(state.files.every((f) => !('versions' in f) && !('html' in f)), 'history is not pushed to every browser');
});
