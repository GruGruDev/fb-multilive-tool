const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const { loadStore, saveStore } = require('./src/store');
const graphApi = require('./src/graphApi');
const { BrowserEngine } = require('./src/browserEngine');
const { RtmpRelay } = require('./src/rtmpRelay');

const PORT = process.env.PORT || 3456;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let store = loadStore();
const browserEngine = new BrowserEngine();
const rtmpRelay = new RtmpRelay();

// Map<accountId, { status, serverUrl, streamKey, liveVideoId, permalinkUrl, streamConnected, message, pollTimer, autoTriggered }>
const runtimeMap = new Map();

// Centralized unified comments store (latest 250 comments)
const CHANNEL_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4', '#f97316'];
const seenCommentKeys = new Set();
let commentsHistory = [];

function getChannelColor(accountId) {
  const idx = store.accounts.findIndex((a) => a.id === accountId);
  return CHANNEL_COLORS[(idx >= 0 ? idx : 0) % CHANNEL_COLORS.length];
}

function pushComments(acc, rawList) {
  const newlyAdded = [];
  const color = getChannelColor(acc.id);
  for (const c of rawList) {
    if (!c.message) continue;
    const dedupKey = `${acc.id}::${c.id}`;
    if (seenCommentKeys.has(dedupKey)) continue;
    seenCommentKeys.add(dedupKey);
    const item = {
      uid: dedupKey,
      accountId: acc.id,
      channelName: acc.name,
      channelMode: acc.mode,
      channelColor: color,
      author: c.author,
      message: c.message,
      createdAt: c.createdAt || Date.now()
    };
    commentsHistory.push(item);
    newlyAdded.push(item);
  }
  if (commentsHistory.length > 250) {
    commentsHistory = commentsHistory.slice(-250);
  }
  if (newlyAdded.length > 0) {
    io.emit('comments:new', newlyAdded);
  }
}

setInterval(async () => {
  const liveAccounts = store.accounts.filter((acc) => {
    const rt = getRuntime(acc.id);
    return rt.status === 'live' || (acc.mode === 'api' && rt.liveVideoId && rt.status === 'ready');
  });

  for (const acc of liveAccounts) {
    const rt = getRuntime(acc.id);
    try {
      if (acc.mode === 'api' && rt.liveVideoId && acc.accessToken) {
        const list = await graphApi.getLiveComments(rt.liveVideoId, acc.accessToken, 25);
        pushComments(acc, list.reverse());
      } else if (acc.mode === 'browser') {
        const list = await browserEngine.scrapeLiveComments(acc.id);
        pushComments(acc, list);
      }
    } catch {
      // Ignore transient comment polling errors
    }
  }
}, 3000);

function getRuntime(accountId) {
  if (!runtimeMap.has(accountId)) {
    runtimeMap.set(accountId, {
      status: 'idle', // idle | opening | preparing | waiting_stream | ready | live | ended | needs_login | error
      serverUrl: '',
      streamKey: '',
      liveVideoId: '',
      permalinkUrl: '',
      streamConnected: false,
      message: 'Chưa kết nối',
      pollTimer: null,
      autoTriggered: false
    });
  }
  return runtimeMap.get(accountId);
}

function serializeRuntime(rt) {
  return {
    status: rt.status,
    serverUrl: rt.serverUrl,
    streamKey: rt.streamKey,
    liveVideoId: rt.liveVideoId,
    permalinkUrl: rt.permalinkUrl,
    streamConnected: rt.streamConnected,
    message: rt.message
  };
}

function getActiveStreamUrls() {
  const urls = [];
  for (const acc of store.accounts) {
    if (!acc.enabled) continue;
    const rt = getRuntime(acc.id);
    if (rt.streamKey) {
      const base = rt.serverUrl || 'rtmps://live-api-s.facebook.com:443/rtmp/';
      urls.push(`${base}${rt.streamKey}`);
    }
  }
  return urls;
}

function tryAutoStartFanout() {
  if (!store.settings.autoStartRelay) return;
  if (rtmpRelay.state.receiverStatus !== 'publishing') return;
  const urls = getActiveStreamUrls();
  if (urls.length > 0 && rtmpRelay.state.ffmpegStatus === 'stopped') {
    try {
      rtmpRelay.startFanout(urls);
    } catch (err) {
      console.error('Auto fanout error:', err.message);
    }
  }
}

function updateRuntime(accountId, patch) {
  const rt = getRuntime(accountId);
  Object.assign(rt, patch);
  io.emit('account:status', { accountId, runtime: serializeRuntime(rt) });

  if (patch.streamKey) {
    tryAutoStartFanout();
  }

  // Auto Go Live when stream becomes ready (for UNPUBLISHED / browser channels)
  if (patch.status === 'ready' && store.settings.autoGoLive && !rt.autoTriggered) {
    rt.autoTriggered = true;
    const acc = store.accounts.find((a) => a.id === accountId);
    if (acc && acc.mode !== 'api') {
      goLiveAccount(acc).catch((err) => {
        updateRuntime(accountId, { status: 'error', message: `Lỗi Auto Live: ${err.message}` });
      });
    } else if (acc && acc.mode === 'api' && !store.settings.apiLiveNowImmediately) {
      goLiveAccount(acc).catch((err) => {
        updateRuntime(accountId, { status: 'error', message: `Lỗi Auto Live: ${err.message}` });
      });
    }
  }
}

rtmpRelay.on('status', (relayState) => {
  io.emit('relay:status', relayState);
});

rtmpRelay.on('publisher:connected', () => {
  tryAutoStartFanout();
});

function clearApiPoller(accountId) {
  const rt = getRuntime(accountId);
  if (rt.pollTimer) {
    clearInterval(rt.pollTimer);
    rt.pollTimer = null;
  }
}

function getFullState() {
  return {
    settings: store.settings,
    presets: store.presets,
    relay: rtmpRelay.getState(),
    accounts: store.accounts.map((acc) => ({
      ...acc,
      runtime: serializeRuntime(getRuntime(acc.id))
    }))
  };
}

async function prepareAccount(acc, overrideTitle, overrideDesc) {
  const title = (overrideTitle !== undefined ? overrideTitle : acc.customTitle) || store.settings.defaultTitle || 'Livestream';
  const description = (overrideDesc !== undefined ? overrideDesc : acc.customDescription) || store.settings.defaultDescription || '';

  clearApiPoller(acc.id);
  const rt = getRuntime(acc.id);
  rt.autoTriggered = false;

  if (acc.mode === 'api') {
    if (!acc.pageId || !acc.accessToken) {
      updateRuntime(acc.id, { status: 'error', message: 'Thiếu Page ID hoặc Page Access Token.' });
      return;
    }

    const useLiveNow = Boolean(store.settings.apiLiveNowImmediately);
    updateRuntime(acc.id, {
      status: 'preparing',
      message: `Đang tạo phiên Live (${useLiveNow ? 'LIVE_NOW' : 'UNPUBLISHED'}) qua Graph API...`
    });

    try {
      const created = await graphApi.createLiveVideo(acc.pageId, acc.accessToken, {
        title,
        description,
        status: useLiveNow ? 'LIVE_NOW' : 'UNPUBLISHED'
      });

      updateRuntime(acc.id, {
        status: useLiveNow ? 'ready' : 'waiting_stream',
        liveVideoId: created.liveVideoId,
        serverUrl: created.serverUrl,
        streamKey: created.streamKey,
        permalinkUrl: created.permalinkUrl,
        streamConnected: false,
        message: useLiveNow
          ? 'Đã tạo LIVE_NOW (API)! Đẩy luồng vào là tự lên sóng ngay.'
          : 'Đã lấy Stream Key (API). Đang chờ luồng từ PRISM/FFmpeg...'
      });

      const pollMs = Number(store.settings.pollIntervalMs) || 3000;
      rt.pollTimer = setInterval(async () => {
        try {
          const info = await graphApi.getLiveVideoStatus(created.liveVideoId, acc.accessToken);
          if (info.fbStatus === 'LIVE') {
            clearApiPoller(acc.id);
            updateRuntime(acc.id, {
              status: 'live',
              streamConnected: true,
              permalinkUrl: info.permalinkUrl || getRuntime(acc.id).permalinkUrl,
              message: 'Đang phát trực tiếp (LIVE)!'
            });
          } else if (!useLiveNow && info.hasStream && getRuntime(acc.id).status === 'waiting_stream') {
            updateRuntime(acc.id, {
              status: 'ready',
              streamConnected: true,
              permalinkUrl: info.permalinkUrl || getRuntime(acc.id).permalinkUrl,
              message: 'Đã nhận luồng video (API)! Sẵn sàng Phát Live.'
            });
          }
        } catch (err) {
          console.error(`API poll error for ${acc.name}:`, err.message);
        }
      }, pollMs);
    } catch (err) {
      updateRuntime(acc.id, { status: 'error', message: `Lỗi Graph API: ${err.message}` });
    }
  } else {
    // Browser Playwright mode
    try {
      await browserEngine.prepareLive(
        acc,
        { title, description, settings: store.settings },
        (patch) => updateRuntime(acc.id, patch)
      );
    } catch (err) {
      updateRuntime(acc.id, { status: 'error', message: `Lỗi trình duyệt: ${err.message}` });
    }
  }
}

async function goLiveAccount(acc) {
  const rt = getRuntime(acc.id);
  if (acc.mode === 'api') {
    if (!rt.liveVideoId) {
      throw new Error('Chưa tạo phiên Live. Hãy bấm "Chuẩn bị Live" trước.');
    }
    clearApiPoller(acc.id);
    const title = acc.customTitle || store.settings.defaultTitle || undefined;
    const description = acc.customDescription || store.settings.defaultDescription || undefined;
    await graphApi.goLiveNow(rt.liveVideoId, acc.accessToken, { title, description });
    updateRuntime(acc.id, {
      status: 'live',
      streamConnected: true,
      message: 'Đang phát trực tiếp (LIVE)!'
    });
  } else {
    await browserEngine.goLive(acc.id, (patch) => updateRuntime(acc.id, patch));
  }
}

async function endLiveAccount(acc) {
  const rt = getRuntime(acc.id);
  clearApiPoller(acc.id);

  if (acc.mode === 'api') {
    if (rt.liveVideoId && acc.accessToken) {
      await graphApi.endLiveVideo(rt.liveVideoId, acc.accessToken).catch(() => {});
    }
    updateRuntime(acc.id, {
      status: 'ended',
      streamConnected: false,
      message: 'Đã kết thúc phiên Live.'
    });
  } else {
    await browserEngine.endLive(acc.id, (patch) => updateRuntime(acc.id, patch));
  }
}

// ---- REST API ----

app.get('/api/state', (req, res) => {
  res.json(getFullState());
});

app.put('/api/settings', (req, res) => {
  store.settings = { ...store.settings, ...req.body };
  saveStore(store);
  io.emit('settings:updated', store.settings);
  res.json(store.settings);
});

// ---- RTMP Relay API ----

app.get('/api/relay/status', (req, res) => {
  res.json(rtmpRelay.getState());
});

app.post('/api/relay/start', async (req, res) => {
  try {
    const port = Number(store.settings.rtmpPort) || 1935;
    const streamPath = store.settings.rtmpStreamPath || 'live/prism';
    const state = await rtmpRelay.startReceiver(port, streamPath);
    res.json(state);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/relay/stop', (req, res) => {
  rtmpRelay.stopAll();
  res.json(rtmpRelay.getState());
});

app.post('/api/relay/push', (req, res) => {
  try {
    const urls = getActiveStreamUrls();
    const state = rtmpRelay.startFanout(urls);
    res.json(state);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/relay/stop-push', (req, res) => {
  rtmpRelay.stopFanout();
  res.json(rtmpRelay.getState());
});

// ---- Accounts API ----

app.post('/api/accounts/verify-token', async (req, res) => {
  const { pageId, accessToken } = req.body || {};
  if (!pageId || !accessToken) {
    return res.status(400).json({ error: 'Vui lòng nhập Page ID và Access Token.' });
  }
  try {
    const info = await graphApi.verifyPageToken(pageId.trim(), accessToken.trim());
    res.json({ ok: true, page: info });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/accounts', (req, res) => {
  const body = req.body || {};
  const acc = {
    id: crypto.randomUUID().slice(0, 8),
    name: (body.name || 'Kênh mới').trim(),
    mode: body.mode === 'api' ? 'api' : 'browser',
    pageId: (body.pageId || '').trim(),
    accessToken: (body.accessToken || '').trim(),
    fbTargetUrl: (body.fbTargetUrl || '').trim(),
    customTitle: (body.customTitle || '').trim(),
    customDescription: (body.customDescription || '').trim(),
    enabled: body.enabled !== false
  };
  store.accounts.push(acc);
  saveStore(store);
  io.emit('state:refresh', getFullState());
  res.json({ ...acc, runtime: serializeRuntime(getRuntime(acc.id)) });
});

app.put('/api/accounts/:id', (req, res) => {
  const idx = store.accounts.findIndex((a) => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Không tìm thấy kênh.' });

  const body = req.body || {};
  store.accounts[idx] = {
    ...store.accounts[idx],
    name: body.name !== undefined ? String(body.name).trim() : store.accounts[idx].name,
    mode: body.mode === 'api' || body.mode === 'browser' ? body.mode : store.accounts[idx].mode,
    pageId: body.pageId !== undefined ? String(body.pageId).trim() : store.accounts[idx].pageId,
    accessToken: body.accessToken !== undefined ? String(body.accessToken).trim() : store.accounts[idx].accessToken,
    fbTargetUrl: body.fbTargetUrl !== undefined ? String(body.fbTargetUrl).trim() : store.accounts[idx].fbTargetUrl,
    customTitle: body.customTitle !== undefined ? String(body.customTitle).trim() : store.accounts[idx].customTitle,
    customDescription: body.customDescription !== undefined ? String(body.customDescription).trim() : store.accounts[idx].customDescription,
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : store.accounts[idx].enabled
  };
  saveStore(store);
  io.emit('state:refresh', getFullState());
  res.json(store.accounts[idx]);
});

app.delete('/api/accounts/:id', async (req, res) => {
  const idx = store.accounts.findIndex((a) => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Không tìm thấy kênh.' });

  clearApiPoller(req.params.id);
  await browserEngine.closeSession(req.params.id);
  runtimeMap.delete(req.params.id);
  store.accounts.splice(idx, 1);
  saveStore(store);
  io.emit('state:refresh', getFullState());
  res.json({ ok: true });
});

app.post('/api/accounts/:id/login', async (req, res) => {
  const acc = store.accounts.find((a) => a.id === req.params.id);
  if (!acc) return res.status(404).json({ error: 'Không tìm thấy kênh.' });
  try {
    await browserEngine.openLoginWindow(acc, store.settings);
    updateRuntime(acc.id, { status: 'idle', message: 'Đã mở cửa sổ đăng nhập. Hãy đăng nhập xong rồi đóng hoặc bấm Chuẩn bị Live.' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/accounts/:id/prepare', async (req, res) => {
  const acc = store.accounts.find((a) => a.id === req.params.id);
  if (!acc) return res.status(404).json({ error: 'Không tìm thấy kênh.' });
  const { title, description } = req.body || {};
  prepareAccount(acc, title, description);
  res.json({ ok: true });
});

app.post('/api/accounts/:id/golive', async (req, res) => {
  const acc = store.accounts.find((a) => a.id === req.params.id);
  if (!acc) return res.status(404).json({ error: 'Không tìm thấy kênh.' });
  try {
    await goLiveAccount(acc);
    res.json({ ok: true });
  } catch (err) {
    updateRuntime(acc.id, { status: 'error', message: err.message });
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/accounts/:id/endlive', async (req, res) => {
  const acc = store.accounts.find((a) => a.id === req.params.id);
  if (!acc) return res.status(404).json({ error: 'Không tìm thấy kênh.' });
  try {
    await endLiveAccount(acc);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/accounts/:id/close', async (req, res) => {
  clearApiPoller(req.params.id);
  await browserEngine.closeSession(req.params.id);
  updateRuntime(req.params.id, {
    status: 'idle',
    serverUrl: '',
    streamKey: '',
    liveVideoId: '',
    streamConnected: false,
    message: 'Đã đóng phiên.'
  });
  res.json({ ok: true });
});

// ---- Batch Operations ----

app.post('/api/batch/prepare', async (req, res) => {
  const { title, description } = req.body || {};
  const targets = store.accounts.filter((a) => a.enabled);
  if (targets.length === 0) {
    return res.status(400).json({ error: 'Chưa có kênh nào được bật.' });
  }

  if (store.settings.autoStartRelay) {
    const port = Number(store.settings.rtmpPort) || 1935;
    const streamPath = store.settings.rtmpStreamPath || 'live/prism';
    rtmpRelay.startReceiver(port, streamPath).catch((err) => {
      console.error('Auto start MediaMTX failed:', err.message);
    });
  }

  targets.forEach((acc) => {
    prepareAccount(acc, title, description);
  });
  res.json({ ok: true, count: targets.length });
});

app.post('/api/batch/golive', async (req, res) => {
  const targets = store.accounts.filter((a) => {
    if (!a.enabled) return false;
    const rt = getRuntime(a.id);
    return rt.status === 'ready' || (a.mode === 'api' && rt.liveVideoId && rt.status === 'waiting_stream');
  });

  if (targets.length === 0) {
    return res.status(400).json({ error: 'Chưa có kênh nào sẵn sàng (Ready) để phát live.' });
  }

  const results = await Promise.allSettled(
    targets.map(async (acc) => {
      try {
        await goLiveAccount(acc);
        return { id: acc.id, ok: true };
      } catch (err) {
        updateRuntime(acc.id, { status: 'error', message: err.message });
        return { id: acc.id, ok: false, error: err.message };
      }
    })
  );
  res.json({ ok: true, results });
});

app.post('/api/batch/endlive', async (req, res) => {
  rtmpRelay.stopFanout();
  const targets = store.accounts.filter((a) => {
    const rt = getRuntime(a.id);
    return ['live', 'ready', 'waiting_stream', 'preparing'].includes(rt.status);
  });
  await Promise.allSettled(targets.map((acc) => endLiveAccount(acc)));
  res.json({ ok: true, count: targets.length });
});

// ---- Presets ----

app.post('/api/presets', (req, res) => {
  const { name, title, description } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Thiếu tên mẫu.' });
  const preset = {
    id: crypto.randomUUID().slice(0, 8),
    name: String(name).trim(),
    title: String(title || ''),
    description: String(description || '')
  };
  store.presets.push(preset);
  saveStore(store);
  io.emit('state:refresh', getFullState());
  res.json(preset);
});

app.delete('/api/presets/:id', (req, res) => {
  store.presets = store.presets.filter((p) => p.id !== req.params.id);
  saveStore(store);
  io.emit('state:refresh', getFullState());
  res.json({ ok: true });
});

// ---- Unified Comments API ----

app.get('/api/comments', (req, res) => {
  res.json({
    comments: commentsHistory,
    channels: store.accounts.map((a) => ({
      id: a.id,
      name: a.name,
      mode: a.mode,
      color: getChannelColor(a.id)
    }))
  });
});

app.post('/api/comments/clear', (req, res) => {
  commentsHistory = [];
  seenCommentKeys.clear();
  io.emit('comments:cleared');
  res.json({ ok: true });
});

io.on('connection', (socket) => {
  socket.emit('state:refresh', getFullState());
  socket.emit('comments:init', commentsHistory);
});

process.on('SIGINT', async () => {
  rtmpRelay.stopAll();
  await browserEngine.closeAll();
  process.exit(0);
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`FB Multi-Live Tool đang chạy tại: http://localhost:${PORT}`);
  });
}

module.exports = { app, server };
