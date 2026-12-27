// Editing to-dos and events, and the first things to do in a new workspace.
(() => {
  const CG = window.CG;
  if (!CG) return;
  const { $, showToast } = CG;
  const { REPEATS } = window.CGSmart;

  const repeats = (none) => [['', none], ...Object.entries(REPEATS)];
  const projectField = (value) => (CG.state.projects.length > 1 ? { name: 'projectId', label: 'Project', type: 'select', value, options: CG.state.projects.map((p) => [p.id, p.name]) } : null);
  const send = (url, method, body) => CG.api(url, { method, body: JSON.stringify(body) });

  CG.editTodo = (todo) => {
    CGUI.form({
      title: 'Edit to-do',
      fields: [
        { name: 'title', label: 'What needs doing', type: 'textarea', value: todo.title, required: true, maxLength: 240 },
        [
          { name: 'dueDate', label: 'Due', type: 'date', value: todo.dueDate },
          todo.done ? null : { name: 'repeat', label: 'Repeats', type: 'select', value: todo.repeat, options: repeats('Never') },
        ],
        [
          { name: 'assigneeId', label: 'Who', type: 'select', value: todo.assigneeId, options: [['', 'Anyone'], ...CG.state.users.map((u) => [u.id, u.name])] },
          { name: 'priority', label: 'Priority', type: 'select', value: todo.priority, options: [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']] },
        ],
        projectField(todo.projectId),
      ],
      onSave: async (values) => {
        if (!values.title) throw new Error('Write what needs doing.');
        await send(`/api/todos/${todo.id}`, 'PATCH', values);
        showToast('Saved');
      },
    });
  };

  // With an event: change it. Without an id: a new one, on `date` if given.
  CG.editEvent = (event = {}) => {
    const isNew = !event.id;
    const again = !isNew && event.repeat;
    const inputs = CGUI.form({
      title: isNew ? 'New event' : 'Edit event',
      confirmLabel: isNew ? 'Add event' : 'Save',
      fields: [
        { name: 'title', label: 'What', value: event.title, required: true, maxLength: 120 },
        { name: 'date', label: 'Day', type: 'date', value: event.date || CG.isoDate(new Date()), required: true },
        [
          { name: 'time', label: 'Starts', type: 'time', value: event.time || '10:00', required: true },
          { name: 'endTime', label: 'Ends (optional)', type: 'time', value: event.endTime },
        ],
        again ? { name: 'scope', label: 'Change', type: 'select', value: 'only', options: [['only', 'Only this one'], ['all', 'Every one']] } : null,
        [
          { name: 'repeat', label: 'Repeats', type: 'select', value: event.repeat, options: repeats('Never') },
          projectField(event.projectId || CG.activeProjectId),
        ],
        { name: 'subtitle', label: 'Details (optional)', value: event.subtitle, maxLength: 200 },
      ],
      onSave: async ({ scope, ...values }) => {
        if (!values.title) throw new Error('Give the event a name.');
        if (values.endTime && values.endTime <= values.time) throw new Error('It has to end after it starts.');
        if (isNew) await send('/api/schedule', 'POST', { projectId: CG.activeProjectId, ...values });
        else {
          if (scope === 'only') delete values.repeat;
          await send(`/api/schedule/${event.id}`, 'PATCH', { ...values, ...(again ? { [scope === 'only' ? 'only' : 'from']: event.date } : {}) });
        }
        CG.selectCalendarDate(values.date);
        showToast(isNew ? 'In your calendar' : 'Saved');
      },
    });
    // How often it repeats is about all of them, never just one
    if (again) {
      const sync = () => { inputs.repeat.disabled = inputs.scope.value === 'only'; };
      inputs.scope.addEventListener('change', sync);
      sync();
    }
  };

  // ------------------------------------------------------------------ first day
  const DAYS = 14;
  const hiddenKey = () => `cg_first_day_${CG.activeWorkspaceId}`;

  /** The steps to show on the desk of a new workspace, or null once it's under way. */
  CG.firstDay = () => {
    const s = CG.state;
    const oldest = s.projects.map((p) => p.createdAt || '').sort()[0];
    if (!CG.isOwner || !oldest || Date.now() - Date.parse(oldest) > DAYS * 86400000 || localStorage.getItem(hiddenKey())) return null;
    const steps = [
      { text: 'Name your first project', done: s.projects.length > 1 || !/^General( Studio)?$/.test(s.projects[0].name), go: () => $('#edit-project-btn').click() },
      { text: 'Write your first to-do', done: s.todos.length > 0, go: () => CG.quickNote('') },
      { text: 'Put something in the calendar', done: (s.schedule || []).length > 0, go: () => CG.editEvent() },
      { text: 'Invite your team', done: s.users.filter((u) => u.accountId).length > 1, go: () => CG.openInviteModal() },
    ];
    if (steps.every((step) => step.done)) return null;
    return [
      ...steps.map((step) => ({ text: step.text, tone: step.done ? 'done-step' : '', go: step.go })),
      { text: 'Hide these', tone: 'quiet', go: () => { localStorage.setItem(hiddenKey(), '1'); CG.emit('render'); } },
    ];
  };
})();
