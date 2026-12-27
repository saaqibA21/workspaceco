const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
// Two people in one workspace: Asha owns it, Ravi is a member.
async function startTeam(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cg-daily-'));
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

const { occurrences, nextDue, mentions } = require('../public/smart');

test('Repeating dates: month ends, weekdays, skipped days and an end', () => {
  const on = (event, from, to) => occurrences({ skip: [], ...event }, from, to);
  assert.deepEqual(on({ date: '2027-01-31', repeat: 'monthly' }, '2027-02-01', '2027-04-30'), ['2027-02-28', '2027-03-31', '2027-04-30']);
  assert.deepEqual(on({ date: '2027-01-01', repeat: 'weekdays' }, '2027-01-01', '2027-01-05'), ['2027-01-01', '2027-01-04', '2027-01-05']);
  assert.deepEqual(on({ date: '2027-01-04', repeat: 'biweekly' }, '2027-01-10', '2027-02-02'), ['2027-01-18', '2027-02-01']);
  assert.deepEqual(on({ date: '2027-01-04', repeat: 'weekly', skip: ['2027-01-11'], repeatUntil: '2027-01-20' }, '2027-01-01', '2027-03-01'), ['2027-01-04', '2027-01-18']);
  assert.deepEqual(on({ date: '2027-01-04' }, '2027-01-05', '2027-02-01'), []);
  assert.equal(nextDue('2027-02-28', 'monthly', 31, '2027-02-28'), '2027-03-31');
  assert.equal(nextDue('2027-01-01', 'daily', 1, '2027-01-08'), '2027-01-09');
});

test('Names in a message: whole names, never email addresses', () => {
  const users = [{ id: 'u1', name: 'Asha Rao' }, { id: 'u2', name: 'Ravi' }, { id: 'u3', name: 'Ravindra' }];
  const ids = (text) => mentions(text, users).flatMap((p) => p.ids || []);
  assert.deepEqual(ids('@asha rao and @Ravi, look'), ['u1', 'u2']);
  assert.deepEqual(ids('me@ravi.com @nobody'), []);
  assert.deepEqual(ids('@Ravindra!'), ['u3']);
  assert.deepEqual(ids('@everyone'), ['u1', 'u2', 'u3']);
  assert.equal(mentions('hi @ravi there', users).map((p) => p.text).join(''), 'hi @ravi there');
});

test('An event can be corrected, and one of a series changed or cancelled alone', async (t) => {
  const { a, r } = await startTeam(t);
  const one = (await a('POST', '/api/schedule', { title: 'Cal', date: '2027-01-05', time: '10:00', endTime: '11:00' }, 201)).item;
  const fixed = (await r('PATCH', `/api/schedule/${one.id}`, { title: 'Call', date: '2027-01-06', time: '10:30', endTime: '10:00' })).item;
  assert.deepEqual([fixed.title, fixed.date, fixed.time, fixed.endTime], ['Call', '2027-01-06', '10:30', '']);
  await a('PATCH', `/api/schedule/${one.id}`, { title: ' ' }, 400);

  const series = (await a('POST', '/api/schedule', { title: 'Standup', date: '2027-01-04', time: '10:00', repeat: 'weekly' }, 201)).item;
  const url = `/api/schedule/${series.id}`;
  const { item: moved } = await a('PATCH', url, { only: '2027-01-11', date: '2027-01-12', time: '11:00' });
  assert.notEqual(moved.id, series.id);
  assert.equal(moved.repeat, '');
  await a('PATCH', url, { only: '2027-01-11', time: '12:00' }, 404); // already moved away
  const dates = async () => occurrences((await a('GET', '/api/state')).schedule.find((s) => s.id === series.id), '2027-01-01', '2027-02-10');
  assert.deepEqual(await dates(), ['2027-01-04', '2027-01-18', '2027-01-25', '2027-02-01', '2027-02-08']);

  await a('DELETE', `${url}?only=2027-01-18`);
  await a('DELETE', `${url}?from=2027-02-01`);
  assert.deepEqual(await dates(), ['2027-01-04', '2027-01-25']);
  await a('PATCH', url, { unskip: '2027-01-18' });
  await a('PATCH', url, { repeatUntil: '' });
  assert.deepEqual(await dates(), ['2027-01-04', '2027-01-18', '2027-01-25', '2027-02-01', '2027-02-08']);

  await a('PATCH', url, { from: '2027-01-25', date: '2027-01-26', repeat: 'weekly' }); // all to Tuesday
  assert.deepEqual(await dates(), ['2027-01-05', '2027-01-19', '2027-01-26', '2027-02-02', '2027-02-09']);
  await r('DELETE', `${url}?only=2027-01-19`, undefined, 403);
  await a('DELETE', url);
  assert.equal((await a('GET', '/api/state')).schedule.length, 2);
});

test('Finishing a repeating to-do puts the next one on the list, once', async (t) => {
  const { a } = await startTeam(t);
  const todos = async () => (await a('GET', '/api/state')).todos;
  const { todo } = await a('POST', '/api/todos', { title: 'Pay salaries', dueDate: '2027-01-31', repeat: 'monthly' }, 201);
  const done = (await a('PATCH', `/api/todos/${todo.id}`, { done: true, today: '2027-01-31' })).todo;
  assert.equal(done.next.dueDate, '2027-02-28');
  await a('PATCH', `/api/todos/${todo.id}`, { done: true });
  assert.equal((await todos()).length, 2);
  await a('PATCH', `/api/todos/${todo.id}`, { done: false }); // a slip: back to one
  assert.deepEqual((await todos()).map((x) => [x.id, x.repeat]), [[todo.id, 'monthly']]);

  await a('PATCH', `/api/todos/${todo.id}`, { done: true, today: '2027-01-31' });
  const second = (await todos()).find((x) => !x.done);
  await a('PATCH', `/api/todos/${second.id}`, { done: true, today: '2027-02-28' });
  assert.equal((await todos()).find((x) => !x.done).dueDate, '2027-03-31');

  const { project } = await a('POST', '/api/projects', { name: 'Ops' }, 201);
  const open = (await todos()).find((x) => !x.done);
  const edited = (await a('PATCH', `/api/todos/${open.id}`, { title: 'Pay the team', projectId: project.id, dueDate: '' })).todo;
  assert.deepEqual([edited.title, edited.projectId, edited.repeat], ['Pay the team', project.id, '']);
});

test('Alerts reach the right person only', async (t) => {
  const { a, r } = await startTeam(t);
  const { users, me } = await r('GET', '/api/state');
  const raviId = me.userId;
  const ashaId = users.find((u) => u.id !== raviId && u.accountId).id;
  const kinds = async (who) => (await who('GET', '/api/alerts')).alerts.filter((x) => !x.read).map((x) => x.kind);

  const { message } = await a('POST', '/api/discussions', { text: '@Ravi can you look?' }, 201);
  await r('POST', '/api/discussions', { text: 'Yes', replyToId: message.id }, 201);
  await a('PATCH', `/api/discussions/${message.id}`, { text: '@Ravi can you look today?' }); // not told twice
  const { todo } = await a('POST', '/api/todos', { title: 'Pricing page', assigneeId: raviId }, 201);
  await r('POST', '/api/todos', { title: 'My own', assigneeId: raviId }, 201);
  await r('POST', `/api/todos/${todo.id}/submit`, { note: 'Done' });
  await a('POST', `/api/todos/${todo.id}/review`, { decision: 'approved' });
  assert.deepEqual(await kinds(r), ['approved', 'assigned', 'mention']);
  assert.deepEqual(await kinds(a), ['submitted', 'reply']);
  assert.equal((await a('GET', '/api/state')).alerts, undefined);

  const { alerts } = await r('GET', '/api/alerts');
  assert.ok(alerts.every((x) => x.userId === raviId && x.from === ashaId));
  await a('POST', '/api/alerts/read', { ids: [alerts[0].id] }); // someone else's: nothing happens
  await r('POST', '/api/alerts/read', { ids: [alerts[0].id] });
  assert.deepEqual(await kinds(r), ['assigned', 'mention']);
  await r('POST', '/api/alerts/read', {});
  assert.deepEqual(await kinds(r), []);
});

test('A new workspace starts in the chosen currency', async (t) => {
  const { send, asha } = await startTeam(t);
  const { data } = await send('POST', '/api/workspaces', { name: 'Chai', currency: 'INR' }, { Cookie: asha.cookie });
  const state = (await send('GET', '/api/state', undefined, { Cookie: asha.cookie, 'X-Workspace-Id': data.workspaceId })).data;
  assert.equal(state.workspace.currency, 'INR');
  assert.equal(state.projects[0].name, 'General');
});
