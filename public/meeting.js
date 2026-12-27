// Meeting room: live calls with camera, mic and screen sharing (browser-to-browser WebRTC,
// signalled through the Common Ground server), an optional Google Meet link, and AI agent attendees.
(() => {
  const CG = window.CG;
  if (!CG) return;
  const { api, el, $, showToast } = CG;

  // Replaced by the server's STUN/TURN list (GET /api/config) before the first call
  let ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
  let iceLoaded = false;
  async function loadIceServers() {
    if (iceLoaded) return;
    try {
      const { iceServers } = await api('/api/config', { method: 'GET' });
      if (Array.isArray(iceServers) && iceServers.length) ICE_SERVERS = iceServers;
      iceLoaded = true;
    } catch {}
  }
  let meeting = null;
  let inCall = false;
  let minimized = false;
  let micTrack = null;
  let camTrack = null;
  let screenTrack = null;
  const peers = new Map(); // remote clientId -> { pc, stream, audioSender, videoSender, makingOffer }
  let timerHandle = null;

  const me = () => CG.clientId;
  // For troubleshooting calls from the browser console: CG.callPeers()
  CG.callPeers = () => Array.from(peers.entries()).map(([id, p]) => ({ id, state: p.pc.connectionState, signaling: p.pc.signalingState, offerer: p.offerer, tracks: p.stream.getTracks().length }));
  const participant = (clientId) => meeting?.participants.find((p) => p.clientId === clientId);

  // ------------------------------------------------------------------ meeting panel
  function renderWidget() {
    const body = $('#meeting-widget-body');
    if (!body) return;
    meeting = CG.state.meeting ?? meeting;
    // Keep a half-typed title or link when a teammate's change re-renders the panel
    const drafts = Array.from(body.querySelectorAll('.meeting-start-form input'), (i) => i.value);
    const focusedIndex = Array.from(body.querySelectorAll('.meeting-start-form input')).indexOf(document.activeElement);
    body.innerHTML = '';
    $('#meeting-live-pill').classList.toggle('hidden', !meeting);
    if (!meeting) {
      const title = el('input', { type: 'text', maxlength: 120, placeholder: 'Meeting title', 'aria-label': 'Meeting title' });
      const link = el('input', { type: 'url', placeholder: 'Google Meet link (optional)', 'aria-label': 'Google Meet link' });
      title.value = drafts[0] || '';
      link.value = drafts[1] || '';
      body.append(
        el('p', { class: 'meeting-lead', text: 'Start a call and everyone in this workspace can join from here.' }),
        el(
          'form',
          {
            class: 'meeting-start-form',
            onsubmit: async (e) => {
              e.preventDefault();
              try {
                const res = await api('/api/meeting/start', {
                  method: 'POST',
                  body: JSON.stringify({ title: title.value.trim() || 'Team meeting', meetLink: link.value.trim(), projectId: CG.activeProjectId }),
                });
                meeting = res.meeting;
                await joinCall();
              } catch (err) {
                showToast(err.message);
              }
            },
          },
          [title, link, el('button', { type: 'submit', class: 'btn btn-accent btn-sm', text: 'Start meeting' })]
        )
      );
      [title, link][focusedIndex]?.focus({ preventScroll: true });
      const history = (CG.state.meetings || []).slice(0, 3);
      if (history.length) {
        body.appendChild(el('div', { class: 'cal-day-label', text: 'Recent meetings' }));
        for (const m of history) {
          const mins = Math.max(1, Math.round((Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 60000));
          body.appendChild(
            el('div', { class: 'meeting-history-row' }, [
              el('strong', { text: m.title }),
              el('span', { class: 'muted-text', text: `${mins} min · ${m.attendeeIds.length} attended · ${CG.formatRelativeTime(m.endedAt)}` }),
            ])
          );
        }
      }
      return;
    }
    const isOrganizer = meeting.organizerId === CG.activeUserId || CG.isOwner;
    const people = [...new Set(meeting.participants.map((p) => p.userId))];
    body.append(
      el('div', { class: 'meeting-live-card' }, [
        el('div', { class: 'meeting-live-head' }, [
          el('strong', { text: meeting.title }),
          el('span', { class: 'muted-text', text: `Organised by ${CG.getUser(meeting.organizerId).name} · ${elapsed(meeting.startedAt)}` }),
        ]),
        el(
          'div',
          { class: 'meeting-people' },
          [...people.map((id) => avatarEl(id)), ...meeting.agentIds.map((id) => avatarEl(id, true))].concat(
            people.length + meeting.agentIds.length === 0 ? [el('span', { class: 'muted-text', text: 'Nobody has joined yet' })] : []
          )
        ),
        el('div', { class: 'btn-row' }, [
          inCall
            ? el('button', { type: 'button', class: 'btn btn-accent btn-sm', text: 'Return to call', onclick: () => showCall(true) })
            : el('button', { type: 'button', class: 'btn btn-accent btn-sm', text: 'Join', onclick: () => joinCall() }),
          meeting.meetLink ? el('a', { class: 'btn btn-secondary btn-sm', href: meeting.meetLink, target: '_blank', rel: 'noopener noreferrer', text: 'Google Meet' }) : null,
          isOrganizer
            ? el('button', {
                type: 'button',
                class: 'btn btn-ghost btn-sm',
                text: meeting.meetLink ? 'Change Meet link' : '+ Meet link',
                onclick: async () => {
                  const v = await CGUI.prompt({ title: 'Google Meet link', message: 'Leave it empty to remove the link.', value: meeting.meetLink || 'https://meet.google.com/' });
                  if (v === null) return;
                  try {
                    await api('/api/meeting', { method: 'PATCH', body: JSON.stringify({ meetLink: v.trim() === 'https://meet.google.com/' ? '' : v.trim() }) });
                  } catch (err) {
                    showToast(err.message);
                  }
                },
              })
            : null,
          isOrganizer ? el('button', { type: 'button', class: 'btn btn-danger btn-sm', text: 'End', onclick: endMeeting }) : null,
        ]),
      ])
    );
  }

  function avatarEl(userId, agent = false) {
    const u = CG.getUser(userId);
    return el('span', { class: `mini-avatar sm ${agent ? 'is-agent' : ''}`, style: `background:${u.color}`, title: `${u.name}${agent ? ' (AI agent)' : ''}`, text: agent ? 'AI' : u.name.slice(0, 2).toUpperCase() });
  }

  function elapsed(iso) {
    const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.slice(-2)}:${ss}` : `${mm}:${ss}`;
  }

  // ------------------------------------------------------------------ call
  async function joinCall() {
    if (inCall) {
      showCall(true);
      return;
    }
    if (!window.isSecureContext) {
      showToast('Camera, mic and screen sharing need HTTPS. Ask your admin to serve the app over https://');
    }
    await loadIceServers();
    try {
      const res = await api('/api/meeting/join', { method: 'POST', body: JSON.stringify({ clientId: me(), mic: false, cam: false }) });
      meeting = res.meeting;
      inCall = true;
      showCall(true);
      syncPeers();
      renderCall();
      clearInterval(timerHandle);
      timerHandle = setInterval(() => {
        if (meeting) $('#call-timer').textContent = elapsed(meeting.startedAt);
      }, 1000);
      showToast('Joined. Turn on your mic or camera, or share your screen.');
    } catch (err) {
      showToast(err.message);
    }
  }

  function showCall(show) {
    minimized = !show;
    $('#call-overlay').classList.toggle('hidden', !show || !inCall);
    renderWidget();
  }

  async function leaveCall({ silent = false } = {}) {
    if (!inCall) return;
    inCall = false;
    clearInterval(timerHandle);
    for (const id of Array.from(peers.keys())) closePeer(id);
    for (const t of [micTrack, camTrack, screenTrack]) t?.stop();
    micTrack = camTrack = screenTrack = null;
    $('#call-overlay').classList.add('hidden');
    $('#call-grid').innerHTML = '';
    if (!silent) await api('/api/meeting/leave', { method: 'POST', body: JSON.stringify({ clientId: me() }) }).catch(() => {});
    renderWidget();
  }

  async function endMeeting() {
    if (!(await CGUI.confirm({ title: 'End the meeting for everyone?', message: 'Any AI agent in the call posts its notes first.', confirmLabel: 'End meeting', danger: true }))) return;
    try {
      await api('/api/meeting/end', { method: 'POST', body: '{}' });
    } catch (err) {
      showToast(err.message);
    }
  }

  function currentVideoTrack() {
    return screenTrack || camTrack || null;
  }

  // One side of each pair (the larger clientId) always makes the offer, so two people never
  // offer at the same time. The answerer adopts the offered audio/video slots; after that,
  // turning the mic/camera/screen on or off only swaps tracks and never renegotiates.
  function createPeer(remoteId) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = { pc, stream: new MediaStream(), audioSender: null, videoSender: null, offerer: me() > remoteId, pendingCandidates: [] };
    if (peer.offerer) {
      peer.audioSender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
      peer.videoSender = pc.addTransceiver('video', { direction: 'sendrecv' }).sender;
      attachLocalTracks(peer);
      pc.onnegotiationneeded = async () => {
        try {
          await pc.setLocalDescription();
          signal(remoteId, { type: 'description', description: pc.localDescription });
        } catch (err) {
          console.warn('rtc offer', err);
        }
      };
    }
    pc.ontrack = (e) => {
      if (!peer.stream.getTracks().includes(e.track)) peer.stream.addTrack(e.track);
      e.track.onunmute = () => renderCall();
      renderCall();
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) signal(remoteId, { type: 'candidate', candidate: e.candidate });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && peer.offerer) pc.restartIce?.();
      renderCall();
    };
    peers.set(remoteId, peer);
    return peer;
  }

  function attachLocalTracks(peer) {
    peer.audioSender?.replaceTrack(micTrack).catch(() => {});
    peer.videoSender?.replaceTrack(currentVideoTrack()).catch(() => {});
  }

  function closePeer(remoteId) {
    const peer = peers.get(remoteId);
    if (!peer) return;
    try {
      peer.pc.close();
    } catch {}
    peers.delete(remoteId);
  }

  function signal(to, data) {
    api('/api/meeting/signal', { method: 'POST', body: JSON.stringify({ clientId: me(), to, data }) }).catch(() => {});
  }

  /** Make sure there's exactly one connection to each other person in the call. */
  function syncPeers() {
    if (!inCall || !meeting) return;
    const remoteIds = meeting.participants.map((p) => p.clientId).filter((id) => id !== me());
    for (const id of remoteIds) if (!peers.has(id)) createPeer(id);
    for (const id of Array.from(peers.keys())) if (!remoteIds.includes(id)) closePeer(id);
  }

  CG.on('sse:rtc', async ({ from, data }) => {
    if (!inCall) return;
    const peer = peers.get(from) || createPeer(from);
    const pc = peer.pc;
    try {
      if (data.type === 'description') {
        await pc.setRemoteDescription(data.description);
        if (data.description.type === 'offer') {
          for (const t of pc.getTransceivers()) {
            const kind = t.receiver.track?.kind;
            if (!kind) continue;
            t.direction = 'sendrecv';
            if (kind === 'audio' && !peer.audioSender) peer.audioSender = t.sender;
            if (kind === 'video' && !peer.videoSender) peer.videoSender = t.sender;
          }
          attachLocalTracks(peer);
          await pc.setLocalDescription();
          signal(from, { type: 'description', description: pc.localDescription });
        }
        // Candidates can overtake the description over separate requests; apply them now
        for (const c of peer.pendingCandidates.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      } else if (data.type === 'candidate') {
        if (!pc.remoteDescription) peer.pendingCandidates.push(data.candidate);
        else await pc.addIceCandidate(data.candidate).catch(() => {});
      }
    } catch (err) {
      console.warn('rtc', err);
    }
  });

  CG.on('sse:meeting', ({ meeting: next }) => {
    const wasOn = Boolean(meeting);
    meeting = next;
    if (CG.state) CG.state.meeting = next;
    if (!next && inCall) {
      leaveCall({ silent: true });
      showToast('The meeting has ended');
    } else if (next && inCall && !participant(me())) {
      // We were dropped (e.g. reconnect) — rejoin quietly
      api('/api/meeting/join', { method: 'POST', body: JSON.stringify({ clientId: me(), mic: Boolean(micTrack?.enabled), cam: Boolean(camTrack) }) }).catch(() => {});
    }
    if (!wasOn && next && next.organizerId !== CG.activeUserId) showToast(`${CG.getUser(next.organizerId).name} started a meeting: ${next.title}`);
    syncPeers();
    renderCall();
    renderWidget();
  });

  CG.on('connected', () => {
    // Our live connection was re-made: the server dropped us from the call, so rejoin
    if (inCall && meeting) {
      for (const id of Array.from(peers.keys())) closePeer(id);
      api('/api/meeting/join', { method: 'POST', body: JSON.stringify({ clientId: me(), mic: Boolean(micTrack?.enabled), cam: Boolean(camTrack) }) }).catch(() => {});
    }
  });

  // ------------------------------------------------------------------ media controls
  async function setMedia() {
    await api('/api/meeting/media', {
      method: 'POST',
      body: JSON.stringify({ clientId: me(), mic: Boolean(micTrack?.enabled), cam: Boolean(camTrack), screen: Boolean(screenTrack) }),
    }).catch(() => {});
  }

  async function toggleMic() {
    if (micTrack) {
      micTrack.enabled = !micTrack.enabled;
    } else {
      try {
        const s = await navigator.mediaDevices?.getUserMedia({ audio: true });
        micTrack = s.getAudioTracks()[0];
        for (const p of peers.values()) attachLocalTracks(p);
      } catch {
        showToast('Microphone not available or permission denied');
        return;
      }
    }
    setMedia();
    renderCall();
  }

  async function toggleCam() {
    if (camTrack) {
      camTrack.stop();
      camTrack = null;
    } else {
      try {
        const s = await navigator.mediaDevices?.getUserMedia({ video: { width: 640, height: 360 } });
        camTrack = s.getVideoTracks()[0];
      } catch {
        showToast('Camera not available or permission denied');
        return;
      }
    }
    for (const p of peers.values()) attachLocalTracks(p);
    setMedia();
    renderCall();
  }

  async function toggleScreen() {
    if (screenTrack) {
      screenTrack.stop();
      screenTrack = null;
    } else {
      try {
        const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        screenTrack = s.getVideoTracks()[0];
        screenTrack.onended = () => {
          screenTrack = null;
          for (const p of peers.values()) attachLocalTracks(p);
          setMedia();
          renderCall();
        };
      } catch {
        showToast('Screen sharing was cancelled');
        return;
      }
    }
    for (const p of peers.values()) attachLocalTracks(p);
    setMedia();
    renderCall();
  }

  // ------------------------------------------------------------------ call grid
  const videoEls = new Map(); // key -> <video>
  function videoFor(key, stream, muted) {
    let v = videoEls.get(key);
    if (!v) {
      v = el('video', { autoplay: '', playsinline: '' });
      videoEls.set(key, v);
    }
    v.muted = muted;
    if (v.srcObject !== stream) v.srcObject = stream;
    v.play?.().catch(() => {});
    return v;
  }

  function tile({ key, userId, stream, muted, isMe, mic, screen, cam, agent }) {
    const u = CG.getUser(userId);
    const hasVideo = stream && stream.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted);
    const t = el('div', { class: `call-tile ${screen ? 'is-screen' : ''} ${agent ? 'is-agent' : ''}` });
    if (hasVideo && (cam || screen || !isMe)) t.appendChild(videoFor(key, stream, muted));
    else {
      t.appendChild(el('div', { class: 'call-avatar', style: `background:${u.color}`, text: agent ? 'AI' : u.name.slice(0, 2).toUpperCase() }));
      if (stream && !isMe) t.appendChild(videoFor(key, stream, muted)).classList.add('audio-only'); // keeps remote audio playing
    }
    t.appendChild(
      el('div', { class: 'call-name' }, [
        el('span', { text: `${u.name}${isMe ? ' (you)' : ''}${agent ? ' · AI agent' : ''}` }),
        agent ? null : el('span', { class: 'call-flags', text: `${mic ? 'Mic' : 'Muted'}${screen ? ' Screen' : ''}` }),
      ])
    );
    if (agent) {
      t.appendChild(el('div', { class: 'agent-listening' }, [el('i'), el('i'), el('i')]));
      t.appendChild(
        el('button', {
          type: 'button',
          class: 'tile-remove',
          title: 'Remove agent from meeting',
          text: '×',
          onclick: () => api('/api/meeting/agent', { method: 'POST', body: JSON.stringify({ agentId: userId, remove: true }) }).catch((err) => showToast(err.message)),
        })
      );
    }
    return t;
  }

  function renderCall() {
    if (!inCall || !meeting) return;
    $('#call-title').textContent = meeting.title;
    const link = $('#call-meet-link');
    link.classList.toggle('hidden', !meeting.meetLink);
    if (meeting.meetLink) link.href = meeting.meetLink;
    const isOrganizer = meeting.organizerId === CG.activeUserId || CG.isOwner;
    $('#call-end-btn').classList.toggle('hidden', !isOrganizer);
    $('#call-mic-btn').classList.toggle('off', !micTrack?.enabled);
    $('#call-mic-btn').textContent = micTrack?.enabled ? 'Mute' : 'Unmute';
    $('#call-cam-btn').classList.toggle('off', !camTrack);
    $('#call-cam-btn').textContent = camTrack ? 'Camera off' : 'Camera on';
    $('#call-screen-btn').classList.toggle('active', Boolean(screenTrack));
    $('#call-screen-btn').textContent = screenTrack ? 'Stop sharing' : 'Share screen';

    const agentSel = $('#call-agent-select');
    const available = CG.state.users.filter((u) => u.isAgent && !meeting.agentIds.includes(u.id));
    agentSel.innerHTML = '';
    if (!available.length) agentSel.appendChild(el('option', { value: '', text: 'No agents to invite' }));
    for (const a of available) agentSel.appendChild(el('option', { value: a.id, text: a.name }));
    $('#call-agent-btn').disabled = !available.length;

    const grid = $('#call-grid');
    grid.innerHTML = '';
    const localStream = new MediaStream([micTrack, currentVideoTrack()].filter(Boolean));
    grid.appendChild(tile({ key: 'me', userId: CG.activeUserId, stream: localStream, muted: true, isMe: true, mic: micTrack?.enabled, cam: Boolean(camTrack), screen: Boolean(screenTrack) }));
    for (const p of meeting.participants) {
      if (p.clientId === me()) continue;
      const peer = peers.get(p.clientId);
      grid.appendChild(tile({ key: p.clientId, userId: p.userId, stream: peer?.stream, muted: false, mic: p.mic, cam: p.cam, screen: p.screen }));
    }
    for (const agentId of meeting.agentIds) grid.appendChild(tile({ key: agentId, userId: agentId, agent: true }));
    grid.dataset.count = String(Math.min(grid.children.length, 9));
  }

  CG.on('ready', () => {
    $('#call-mic-btn').addEventListener('click', toggleMic);
    $('#call-cam-btn').addEventListener('click', toggleCam);
    $('#call-screen-btn').addEventListener('click', toggleScreen);
    $('#call-leave-btn').addEventListener('click', () => leaveCall());
    $('#call-end-btn').addEventListener('click', endMeeting);
    $('#call-minimize-btn').addEventListener('click', () => showCall(false));
    $('#call-agent-btn').addEventListener('click', async () => {
      const agentId = $('#call-agent-select').value;
      if (!agentId) return;
      try {
        await api('/api/meeting/agent', { method: 'POST', body: JSON.stringify({ agentId }) });
        showToast(`${CG.getUser(agentId).name} joined and is taking notes`);
      } catch (err) {
        showToast(err.message);
      }
    });
    setInterval(() => {
      if (meeting && !inCall) {
        const span = $('#meeting-widget-body .meeting-live-head .muted-text');
        if (span) span.textContent = `Organised by ${CG.getUser(meeting.organizerId).name} · ${elapsed(meeting.startedAt)}`;
      }
    }, 1000);
    window.addEventListener('pagehide', () => {
      if (inCall) navigator.sendBeacon?.('/api/meeting/leave', new Blob([JSON.stringify({ clientId: me() })], { type: 'application/json' }));
    });
  });

  CG.on('render', () => {
    meeting = CG.state.meeting ?? null;
    renderWidget();
    if (inCall) renderCall();
  });
})();
