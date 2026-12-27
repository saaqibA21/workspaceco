// AI agent members: add them to the team, see how they're doing, ask for reports and work.
(() => {
  const CG = window.CG;
  if (!CG) return;
  const { api, el, $, showToast } = CG;

  const STATUS = {
    idle: { label: 'Idle', cls: 'idle' },
    working: { label: 'Working', cls: 'working' },
    editing: { label: 'Editing a file', cls: 'working' },
    'in meeting': { label: 'In a meeting', cls: 'meeting' },
  };

  function load(agentId) {
    const todos = CG.state.todos.filter((t) => t.assigneeId === agentId);
    return {
      open: todos.filter((t) => !t.done && t.submission?.status !== 'submitted').length,
      review: todos.filter((t) => t.submission?.status === 'submitted').length,
      done: todos.filter((t) => t.done).length,
    };
  }

  function moodOf(open) {
    if (open >= 4) return { text: 'Overloaded', cls: 'red' };
    if (open >= 2) return { text: 'Busy', cls: 'orange' };
    if (open === 1) return { text: 'Working', cls: 'green' };
    return { text: 'Free', cls: 'blue' };
  }

  async function run(agent, action, btn) {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '…';
    try {
      const result = await api(`/api/agents/${agent.id}/${action}`, { method: 'POST', body: JSON.stringify({ projectId: CG.activeProjectId }) });
      if (action === 'work') showToast(result.todo ? `${agent.name} submitted "${result.todo.title}" for review` : `${agent.name}: no open tasks, posted a report instead`);
      else showToast(`${agent.name} posted a report in the discussion`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  function render() {
    const grid = $('#agents-grid');
    if (!grid) return;
    const agents = CG.state.users.filter((u) => u.isAgent);
    grid.innerHTML = '';
    for (const a of agents) {
      const l = load(a.id);
      const mood = moodOf(l.open);
      const st = STATUS[a.agent?.status] || STATUS.idle;
      const canRemove = CG.isOwner || a.agent?.addedBy === CG.activeUserId;
      grid.appendChild(
        el('div', { class: `agent-card status-${st.cls}` }, [
          el('div', { class: 'agent-top' }, [
            el('div', { class: 'agent-avatar', style: `background:${a.color}`, text: 'AI' }),
            el('div', { class: 'agent-info' }, [
              el('strong', { text: a.name }),
              el('span', { class: 'muted-text', text: `${a.agent?.specialty || 'agent'} · added by ${CG.getUser(a.agent?.addedBy).name}` }),
            ]),
            el('span', { class: `agent-status ${st.cls}`, text: st.label }),
          ]),
          el('div', { class: 'agent-stats' }, [
            el('span', { title: 'Open tasks', text: `${l.open} open` }),
            el('span', { title: 'Waiting for review', text: `${l.review} review` }),
            el('span', { title: 'Done', text: `${l.done} done` }),
            el('span', { class: `agent-mood ${mood.cls}`, text: mood.text }),
          ]),
          el('div', { class: 'agent-actions' }, [
            el('button', { type: 'button', class: 'btn btn-secondary btn-sm', title: 'Post a status report to the discussion', text: 'Report', onclick: (e) => run(a, 'report', e.currentTarget) }),
            el('button', { type: 'button', class: 'btn btn-accent btn-sm', title: 'Pick up the next open task and submit it', text: 'Work', onclick: (e) => run(a, 'work', e.currentTarget) }),
            canRemove
              ? el('button', {
                  type: 'button',
                  class: 'btn btn-ghost btn-sm',
                  title: 'Remove agent',
                  icon: 'close',
                  onclick: async () => {
                    if (!(await CGUI.confirm({ title: `Remove ${a.name}?`, message: 'Its to-dos become unassigned.', confirmLabel: 'Remove', danger: true }))) return;
                    try {
                      await api(`/api/agents/${a.id}`, { method: 'DELETE' });
                    } catch (err) {
                      showToast(err.message);
                    }
                  },
                })
              : null,
          ]),
          a.agent?.lastReportAt ? el('span', { class: 'muted-text agent-foot', text: `Last report ${CG.formatRelativeTime(a.agent.lastReportAt)}` }) : null,
        ])
      );
    }
  }

  CG.on('ready', () => {
    $('#add-agent-btn').addEventListener('click', () => {
      $('#agent-form').reset();
      $('#agent-color').value = '#7c3aed';
      $('#agent-modal').showModal();
    });
    $('#close-agent-modal').addEventListener('click', () => $('#agent-modal').close());
    $('#agent-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const { agent } = await api('/api/agents', {
          method: 'POST',
          body: JSON.stringify({ name: $('#agent-name').value.trim(), specialty: $('#agent-specialty').value, color: $('#agent-color').value }),
        });
        $('#agent-modal').close();
        showToast(`${agent.name} joined the team. Assign it a to-do, then press Work.`);
      } catch (err) {
        showToast(err.message);
      }
    });
  });
  CG.on('render', render);
})();
