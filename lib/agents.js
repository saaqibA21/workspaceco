// Simulated AI agent members. They do not call any AI model: every report, task submission
// and document edit is built from the workspace's own data, so it works offline and is
// easy to swap for a real model later (replace the text-building functions below).

const SPECIALTY_LABEL = {
  writer: 'writer',
  designer: 'designer',
  analyst: 'analyst',
  planner: 'planner',
  researcher: 'researcher',
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function getAgent(store, agentId) {
  const agent = store.getSnapshot().users.find((u) => u.id === agentId && u.isAgent);
  if (!agent) throw Object.assign(new Error('Agent not found'), { statusCode: 404 });
  return agent;
}

function agentLoad(snap, agentId) {
  const assigned = snap.todos.filter((t) => t.assigneeId === agentId);
  const open = assigned.filter((t) => !t.done && t.submission?.status !== 'submitted');
  const waiting = assigned.filter((t) => t.submission?.status === 'submitted');
  const done = assigned.filter((t) => t.done);
  const steps = Object.values(snap.workflows || {}).flatMap((wf) => (wf.nodes || []).filter((n) => n.assigneeId === agentId));
  return { assigned, open, waiting, done, steps };
}

function mood(load) {
  if (load.open.length >= 4) return { label: 'Overloaded', emoji: '🔴' };
  if (load.open.length >= 2) return { label: 'Busy', emoji: '🟠' };
  if (load.open.length === 1) return { label: 'Working', emoji: '🟢' };
  return { label: 'Free for new work', emoji: '🔵' };
}

function postAs(store, agent, projectId, text) {
  return store.createDiscussionMessage({ projectId, text: text.slice(0, 2000) }, agent.id);
}

/** "How are you doing?" — a status report posted to the project discussion. */
async function agentReport(store, agentId, projectId) {
  const agent = getAgent(store, agentId);
  const snap = store.getSnapshot();
  const load = agentLoad(snap, agentId);
  const m = mood(load);
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  const recent = snap.activity.filter((a) => Date.parse(a.createdAt) > dayAgo).length;
  const lines = [
    `📋 Status report from ${agent.name} (AI ${SPECIALTY_LABEL[agent.agent?.specialty] || 'assistant'}, simulated)`,
    `• Tasks: ${load.assigned.length} assigned — ${load.done.length} done, ${load.waiting.length} waiting for review, ${load.open.length} open`,
    `• Workflow steps I own: ${load.steps.length}${load.steps.length ? ` (${load.steps.filter((s) => s.status === 'doing').length} in progress)` : ''}`,
    `• Completed so far: ${agent.agent?.completed || 0}`,
    `• Team activity in the last 24h: ${recent} updates`,
    `• How I'm doing: ${m.emoji} ${m.label}${load.open[0] ? ` — next up: "${load.open[0].title}"` : ''}`,
  ];
  if (!load.assigned.length) lines.push('Tip: assign me a to-do and press “Work” on my card, and I will submit it for review.');
  const message = await postAs(store, agent, projectId || load.open[0]?.projectId, lines.join('\n'));
  await store.updateAgent(agentId, { lastReportAt: new Date().toISOString(), status: load.open.length ? 'working' : 'idle' });
  return { message };
}

function workNote(agent, todo, snap) {
  const proj = snap.projects.find((p) => p.id === todo.projectId);
  const byType = {
    writer: `Drafted the copy for "${todo.title}" and checked it against the ${proj?.name || 'project'} brief.`,
    designer: `Put together a first visual pass for "${todo.title}" with two layout options.`,
    analyst: `Pulled the numbers for "${todo.title}" and summarised totals and trends.`,
    planner: `Broke "${todo.title}" into steps, checked dependencies and finished the plan.`,
    researcher: `Collected sources and key findings for "${todo.title}".`,
  };
  return `${byType[agent.agent?.specialty] || `Finished "${todo.title}".`} (Simulated AI work — please review.)`;
}

/** Pick up the next open task (assigned to me, else unassigned) and submit it for review. */
async function agentWork(store, agentId) {
  const agent = getAgent(store, agentId);
  const snap = store.getSnapshot();
  const prio = { high: 0, medium: 1, low: 2 };
  const byPriority = (a, b) => (prio[a.priority] ?? 1) - (prio[b.priority] ?? 1);
  const isOpen = (t) => !t.done && t.submission?.status !== 'submitted';
  let todo = snap.todos.filter((t) => t.assigneeId === agentId && isOpen(t)).sort(byPriority)[0];
  if (!todo) {
    todo = snap.todos.filter((t) => !t.assigneeId && isOpen(t)).sort(byPriority)[0];
    if (todo) await store.updateTodo(todo.id, { assigneeId: agentId }, agentId);
  }
  if (!todo) {
    const { message } = await agentReport(store, agentId);
    return { todo: null, message, note: 'No open tasks to pick up.' };
  }
  await store.updateAgent(agentId, { status: 'working' });
  const note = workNote(agent, todo, snap);
  const submitted = await store.submitTodo(todo.id, { note }, agentId);
  const fresh = getAgent(store, agentId);
  await store.updateAgent(agentId, { completed: (fresh.agent?.completed || 0) + 1, status: 'idle' });
  const message = await postAs(store, agent, todo.projectId, `✅ ${agent.name}: submitted "${todo.title}" for review.\n${note}`);
  return { todo: submitted, message, note };
}

function docSection(agent, file, snap) {
  const text = (file.html || '').replace(/<\/(p|h\d|li|div)>/g, '\n').replace(/<[^>]+>/g, ' ');
  const words = text.split(/\s+/).filter(Boolean).length;
  const headings = Array.from((file.html || '').matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/g), (m) => m[1].replace(/<[^>]+>/g, '').trim()).filter(Boolean);
  const paras = text.split('\n').map((l) => l.trim()).filter((l) => l.split(' ').length > 4);
  const openTodos = snap.todos.filter((t) => t.projectId === file.projectId && !t.done);
  const sign = `<p><em>Added by ${esc(agent.name)}, AI ${esc(agent.agent?.specialty || 'assistant')} (simulated).</em></p>`;
  const list = (items) => `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
  switch (agent.agent?.specialty) {
    case 'writer':
      return `<h2>Summary</h2><p>This document has ${words} words${headings.length ? ` across ${headings.length} sections` : ''}.</p>${paras.length ? list(paras.slice(0, 5).map((p) => p.split(/(?<=[.!?])\s/)[0].slice(0, 160))) : ''}${sign}`;
    case 'analyst': {
      const income = snap.accounts.filter((a) => a.type === 'income').reduce((s, a) => s + a.amount, 0);
      const expense = snap.accounts.filter((a) => a.type === 'expense').reduce((s, a) => s + a.amount, 0);
      const journalCount = snap.accounts.filter((a) => a.type === 'journal').length;
      return `<h2>Numbers at a glance</h2><table><thead><tr><th>Measure</th><th>Value</th></tr></thead><tbody><tr><td>Income recorded</td><td>${income.toFixed(2)}</td></tr><tr><td>Expenses recorded</td><td>${expense.toFixed(2)}</td></tr>${journalCount ? `<tr><td>Journal entries</td><td>${journalCount}</td></tr>` : ''}<tr><td>Open tasks</td><td>${openTodos.length}</td></tr><tr><td>Words in this doc</td><td>${words}</td></tr></tbody></table>${sign}`;
    }
    case 'researcher':
      return `<h2>Questions to explore</h2>${list((headings.length ? headings : [file.title]).slice(0, 6).map((h) => `What evidence supports “${h}”?`))}${sign}`;
    case 'designer':
      return `<h2>Design notes</h2>${list(['Lead with one clear message per section', 'Use the project accent colour for highlights', `Add a visual for: ${headings[0] || file.title}`, 'Keep paragraphs under 4 lines'])}${sign}`;
    default:
      return `<h2>Next steps</h2>${openTodos.length ? list(openTodos.slice(0, 8).map((t) => `${t.title}${t.assigneeId ? ` — ${snap.users.find((u) => u.id === t.assigneeId)?.name || ''}` : ''}`)) : '<p>No open tasks in this project yet.</p>'}${sign}`;
  }
}

function deckSlide(agent, file, snap) {
  const titles = (file.slides || []).map((s) => s.title).filter(Boolean);
  const openTodos = snap.todos.filter((t) => t.projectId === file.projectId && !t.done);
  const base = { notes: `Added by ${agent.name}, AI ${agent.agent?.specialty || 'assistant'} (simulated).`, accent: file.theme || '#f39c12' };
  switch (agent.agent?.specialty) {
    case 'writer':
      return { ...base, layout: 'content', title: 'Summary', body: titles.slice(1, 7).map((t) => `${t}`).join('\n') || 'Key message goes here' };
    case 'designer':
      return { ...base, layout: 'content', title: 'Agenda', body: titles.slice(1, 8).join('\n') || 'Intro\nMain points\nNext steps' };
    case 'analyst': {
      const total = snap.accounts.reduce((s, a) => s + (a.type === 'income' ? a.amount : -a.amount), 0);
      return { ...base, layout: 'two', title: 'By the numbers', body: `Open tasks: ${openTodos.length}\nDone tasks: ${snap.todos.filter((t) => t.done).length}`, body2: `Ledger balance: ${total.toFixed(2)}\nSlides in deck: ${titles.length + 1}` };
    }
    case 'researcher':
      return { ...base, layout: 'content', title: 'Open questions', body: titles.slice(1, 6).map((t) => `What do we know about ${t}?`).join('\n') || 'What problem are we solving?\nWho is it for?' };
    default:
      return { ...base, layout: 'content', title: 'Next steps', body: openTodos.slice(0, 6).map((t) => t.title).join('\n') || 'Agree owners\nSet deadlines\nReview next week' };
  }
}

/** Agent adds a section to a doc or a slide to a deck. Returns { file, slide? }. */
async function agentEditFile(store, agentId, fileId) {
  const agent = getAgent(store, agentId);
  const file = store.getFile(fileId);
  const snap = store.getSnapshot();
  await store.updateAgent(agentId, { status: 'editing' });
  let result;
  if (file.kind === 'doc') {
    const html = `${file.html || ''}<div data-agent="${esc(agent.name)}">${docSection(agent, file, snap)}</div>`;
    result = await store.updateFile(fileId, { html }, agentId);
  } else {
    const lastId = file.slides[file.slides.length - 1]?.id;
    result = await store.upsertSlide(fileId, '', deckSlide(agent, file, snap), agentId, { afterId: lastId });
  }
  await store.updateAgent(agentId, { status: 'idle' });
  await postAs(store, agent, file.projectId, `✍️ ${agent.name} added ${file.kind === 'doc' ? 'a section to' : 'a slide to'} "${file.title}".`);
  return result;
}

/** Notes an agent posts when a meeting it attended ends. */
async function agentMeetingNotes(store, agentId, meeting) {
  const agent = getAgent(store, agentId);
  const snap = store.getSnapshot();
  const names = Array.from(new Set(meeting.attendeeIds || []))
    .map((id) => snap.users.find((u) => u.id === id)?.name)
    .filter(Boolean);
  const minutes = Math.max(1, Math.round((Date.now() - Date.parse(meeting.startedAt)) / 60000));
  const openTodos = snap.todos.filter((t) => !t.done).slice(0, 5);
  const text = [
    `📝 Meeting notes by ${agent.name} (simulated) — "${meeting.title}"`,
    `• Length: about ${minutes} min`,
    `• Attended: ${names.join(', ') || 'just me'}`,
    meeting.meetLink ? `• Google Meet link: ${meeting.meetLink}` : null,
    openTodos.length ? `• Open tasks to follow up:\n${openTodos.map((t) => `   – ${t.title}`).join('\n')}` : '• No open tasks to follow up.',
  ]
    .filter(Boolean)
    .join('\n');
  await store.updateAgent(agentId, { status: 'idle' });
  return postAs(store, agent, meeting.projectId, text);
}

module.exports = { agentReport, agentWork, agentEditFile, agentMeetingNotes, agentLoad, mood };
