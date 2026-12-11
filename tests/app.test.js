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

test('Common Ground multi-user workstation full lifecycle', async () => {
  const ctx = await startTempApp();
  try {
    // 1. Initial state & static index.html
    const htmlRes = await fetch(`${ctx.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Common Ground/);

    const initRes = await fetch(`${ctx.baseUrl}/api/state`);
    assert.equal(initRes.status, 200);
    const initState = await initRes.json();
    assert.ok(initState.users.length >= 2);

    // 2. Create a new collaborator
    const userRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Jordan', role: 'Accountant', color: '#7c3aed' }),
    });
    assert.equal(userRes.status, 201);
    const { user: jordan } = await userRes.json();
    assert.equal(jordan.name, 'Jordan');

    // Duplicate user name is rejected
    const dupRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'jordan' }),
    });
    assert.equal(dupRes.status, 409);

    // 2b. Create a project and post per-project discussion messages
    const projRes = await fetch(`${ctx.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'Content-Type': 'application/json', 'X-User-Id': 'usr_owner' },
      body: JSON.stringify({
        points: [...note.points, { text: 'Test sound system', highlighted: true }],
      }),
    });
    assert.equal(patchNoteRes.status, 200);
    const { note: updatedNote } = await patchNoteRes.json();
    assert.equal(updatedNote.points.length, 3);
    assert.equal(updatedNote.updatedBy, 'usr_owner');

    // 4. To-do list CRUD
    const todoRes = await fetch(`${ctx.baseUrl}/api/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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

    const fetchImgRes = await fetch(`${ctx.baseUrl}${image.url}`);
    assert.equal(fetchImgRes.status, 200);
    assert.equal(fetchImgRes.headers.get('content-type'), 'image/png');

    // 6. Accounts ledger & CSV export
    const acc1Res = await fetch(`${ctx.baseUrl}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'Content-Type': 'application/json', 'X-User-Id': 'usr_owner' },
      body: JSON.stringify({
        type: 'expense',
        title: 'Printer Paper',
        amount: 45.25,
        category: 'Supplies',
        memberId: 'usr_owner',
        date: '2026-12-09',
      }),
    });
    assert.equal(acc2Res.status, 201);

    const csvRes = await fetch(`${ctx.baseUrl}/api/accounts/export.csv`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /Client Deposit/);
    assert.match(csvText, /1250\.50/);
    assert.match(csvText, /Printer Paper/);

    // 6b. Schedule CRUD
    const schRes = await fetch(`${ctx.baseUrl}/api/schedule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'X-User-Id': jordan.id },
    });
    assert.equal(delSchRes.status, 200);

    // 6c. Watch Reels Together: YouTube Shorts link, binary upload, HTTP Range streaming, sync & delete
    const ytRes = await fetch(`${ctx.baseUrl}/api/reels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
        'X-User-Id': jordan.id,
      },
      body: fakeMp4,
    });
    assert.equal(upReelRes.status, 201);
    const { reel: uploadedReel } = await upReelRes.json();
    assert.equal(uploadedReel.sourceType, 'upload');

    const rangeRes = await fetch(`${ctx.baseUrl}${uploadedReel.url}`, {
      headers: { Range: 'bytes=0-7' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
    assert.equal((await rangeRes.arrayBuffer()).byteLength, 8);

    const syncRes = await fetch(`${ctx.baseUrl}/api/reels/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'X-User-Id': jordan.id },
    });
    assert.equal(delReelRes.status, 200);

    // 6d. Multiple Account Books
    const bookRes = await fetch(`${ctx.baseUrl}/api/books`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
      body: JSON.stringify({ name: 'Travel Book', icon: 'TB', color: '#0891b2' }),
    });
    assert.equal(bookRes.status, 201);
    const { book } = await bookRes.json();
    assert.equal(book.icon, 'TB');

    const bookAccRes = await fetch(`${ctx.baseUrl}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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

    const bookCsvRes = await fetch(`${ctx.baseUrl}/api/accounts/export.csv?bookId=${book.id}`);
    const bookCsv = await bookCsvRes.text();
    assert.match(bookCsv, /Train Ticket/);
    assert.doesNotMatch(bookCsv, /Client Deposit/);

    const delBookRes = await fetch(`${ctx.baseUrl}/api/books/${book.id}`, {
      method: 'DELETE',
      headers: { 'X-User-Id': jordan.id },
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
        'X-User-Id': jordan.id,
      },
      body: Buffer.from('Common Ground shared doc content', 'utf8'),
    });
    assert.equal(docRes.status, 201);
    const { document: uploadedDoc } = await docRes.json();
    assert.equal(uploadedDoc.ext, 'TXT');

    const docGetRes = await fetch(`${ctx.baseUrl}${uploadedDoc.url}`);
    assert.equal(docGetRes.status, 200);

    const delDocRes = await fetch(`${ctx.baseUrl}/api/documents/${uploadedDoc.id}`, {
      method: 'DELETE',
      headers: { 'X-User-Id': jordan.id },
    });
    assert.equal(delDocRes.status, 200);

    // 6f. Interactive Whiteboard shapes, undo & clear
    const wbAddRes = await fetch(`${ctx.baseUrl}/api/whiteboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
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
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
      body: JSON.stringify({ projectId: project.id }),
    });
    assert.equal(wbUndoRes.status, 200);
    assert.ok((await wbUndoRes.json()).removedId);

    const wbClearRes = await fetch(`${ctx.baseUrl}/api/whiteboard/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': jordan.id },
      body: JSON.stringify({ projectId: project.id }),
    });
    assert.equal(wbClearRes.status, 200);

    // 7. Delete image and verify upload cleanup
    const delImgRes = await fetch(`${ctx.baseUrl}/api/images/${image.id}`, {
      method: 'DELETE',
      headers: { 'X-User-Id': jordan.id },
    });
    assert.equal(delImgRes.status, 200);

    const missingImgRes = await fetch(`${ctx.baseUrl}${image.url}`);
    assert.equal(missingImgRes.status, 404);
  } finally {
    await ctx.cleanup();
  }
});
