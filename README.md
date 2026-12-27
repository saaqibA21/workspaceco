# Common Ground

A shared team workspace: whiteboard, sticky notes, to-dos, calendar, workflow designer, shared Word-style docs and PowerPoint-style slides, a meeting room with calls and screen sharing, and simulated AI agent teammates.

## Run it locally

```bash
npm install
npm start          # http://localhost:3456
npm test
```

The first person to sign up becomes the owner of the existing board. Everyone else joins with an invite code from the workspace menu.

## Deploy to production

Common Ground needs **one long-running Node.js server (Node 20 or newer) with a persistent disk**. Live sync, presence and calls are held in that server's memory, so:

- Run **one instance**. Several instances behind a load balancer would split people into separate rooms.
- Serverless hosts (Vercel functions, Netlify functions) are **not suitable**. They can't keep live connections open between requests.
- **Serve it over HTTPS.** Browsers only allow camera, microphone and screen sharing on `https://` (or `localhost`).

### With Docker (any VPS, Render, Railway, Fly.io…)

```bash
docker build -t common-ground .
docker run -d --name common-ground -p 3456:3456 \
  -v common-ground-data:/data \
  -e TRUST_PROXY=true \
  --restart unless-stopped common-ground
```

Then put an HTTPS proxy in front, for example Caddy:

```
team.example.com {
  reverse_proxy localhost:3456
}
```

### On Render

[`render.yaml`](render.yaml) sets up the server, the disk and the settings. This uses a paid plan, because Render's free plan has no permanent disk.

1. Sign in at https://dashboard.render.com and choose **New > Blueprint**.
2. Connect GitHub and pick this repository.
3. Check the price shown, then apply it.
4. Open the `onrender.com` address when the deploy is live and sign up. Accounts and data start empty.

Each push to `main` deploys again, with a short pause while the server restarts.

### On Railway or Fly.io

1. Create a service from this repo; they detect the `Dockerfile`.
2. Attach a persistent volume at `/data`.
3. Set `TRUST_PROXY=true`.
4. Use `/api/health` as the health check.

### Without Docker

```bash
npm ci --omit=dev
NODE_ENV=production DATA_DIR=/var/lib/common-ground TRUST_PROXY=true node server.js
```

Keep it running with systemd or pm2. The server finishes pending saves when it receives `SIGTERM`.

### Settings

All settings are optional; see [`.env.example`](.env.example). The important ones:

| Variable | What it does |
| --- | --- |
| `DATA_DIR` | Where accounts, workspaces and uploaded files are stored. Use a persistent disk and back it up. |
| `TRUST_PROXY` | Set to `true` behind an HTTPS proxy, so secure cookies, HSTS and per-IP rate limits work. |
| `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` | A TURN relay for calls between people on strict company or mobile networks. Without it, some calls may not connect. [coturn](https://github.com/coturn/coturn) or a hosted TURN service both work. |
| `ALLOWED_ORIGINS` | Extra site addresses allowed to send requests, if your proxy changes the `Host` header. |

### Backups

Everything lives in `DATA_DIR`:
- `auth.json`: accounts, password hashes and sessions. **Keep it private.**
- `store.json` and `workspaces/<id>/store.json`: board data.
- `uploads/`: files people upload.

Back up the whole folder regularly. Saves are written atomically (temp file, then rename), so copying it while the app runs is safe.

### Forgotten passwords

Everyone gets a recovery code when they sign up, and can make a new one under **Password & recovery** in the account menu. With it, **Forgot password?** on the login screen sets a new password. No email is sent.

If someone loses both, whoever runs the server can issue a new code. Stop Common Ground first, because it keeps accounts in memory, then run this with the same `DATA_DIR` and start it again:

```bash
npm run recovery-code -- person@example.com
```

## Who can do what

- Events and to-dos can repeat. Finishing a repeating to-do adds the next one; an event in a series can be changed or deleted alone.
- The bell shows when someone mentions you with `@name`, replies, gives you a to-do or reviews your work. **My work** in To-dos lists what's yours in every project.
- On the desk, the standing books are projects, the plant grows as to-dos get finished, and the cup starts a focus session.
- Everyone in a workspace can add things and work on shared notes, to-dos, documents and boards.
- You can delete what you added. The owner can delete anything.
- Account book entries can be changed only by the person who added them or the owner.
- Only the author can reword a message, and it is then marked "Edited".
- Workspace settings, invites and members belong to the owner.
- A deleted project is put away with everything in it, and can be restored from the **+** (new project) dialog. Its money stays in the account books.
- Documents and slides keep earlier versions under **History**.

## Security

- Passwords are hashed with scrypt. Sessions use an HttpOnly, SameSite=Lax cookie (Secure over HTTPS), and only a hash of the session token is stored.
- Each workspace's data is only served to its members. Uploaded files require a login.
- Requests that change data must come from the app's own site (CSRF protection).
- Login, sign-up and invite codes are rate limited.
- Strict security headers are sent, including Content-Security-Policy and `frame-ancestors 'none'`.
- Document HTML is cleaned with an allowlist sanitizer.
- Uploaded files are served in a script-free sandbox. Types that can't be safely shown in the browser are downloaded instead.
- `npm run audit` checks dependencies for known vulnerabilities.

## Limits

- AI agents are simulated. They work from your workspace's own tasks and documents and don't call any outside AI service.
- Calls are peer-to-peer (mesh), which works well for up to about 6 people with video.
- Google Meet and Google Drive are supported as links and previews; there is no Google sign-in.
