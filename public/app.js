const socket = io();

let appState = {
  settings: {},
  presets: [],
  relay: {},
  accounts: []
};

const els = {
  statTotal: document.getElementById('statTotal'),
  statWaiting: document.getElementById('statWaiting'),
  statReady: document.getElementById('statReady'),
  statLive: document.getElementById('statLive'),
  toggleAutoStartRelay: document.getElementById('toggleAutoStartRelay'),
  toggleApiLiveNow: document.getElementById('toggleApiLiveNow'),
  prismRtmpUrl: document.getElementById('prismRtmpUrl'),
  btnCopyPrismUrl: document.getElementById('btnCopyPrismUrl'),
  badgeMtx: document.getElementById('badgeMtx'),
  badgeFfmpeg: document.getElementById('badgeFfmpeg'),
  relayStatsText: document.getElementById('relayStatsText'),
  btnStartRelay: document.getElementById('btnStartRelay'),
  btnPushFanout: document.getElementById('btnPushFanout'),
  btnStopFanout: document.getElementById('btnStopFanout'),
  btnStopRelay: document.getElementById('btnStopRelay'),
  toggleAutoGoLive: document.getElementById('toggleAutoGoLive'),
  toggleHeadless: document.getElementById('toggleHeadless'),
  globalTitle: document.getElementById('globalTitle'),
  globalDesc: document.getElementById('globalDesc'),
  presetSelect: document.getElementById('presetSelect'),
  btnSavePreset: document.getElementById('btnSavePreset'),
  btnDeletePreset: document.getElementById('btnDeletePreset'),
  btnPrepareAll: document.getElementById('btnPrepareAll'),
  btnCopyAllKeys: document.getElementById('btnCopyAllKeys'),
  btnGoLiveAll: document.getElementById('btnGoLiveAll'),
  btnEndLiveAll: document.getElementById('btnEndLiveAll'),
  btnAddAccount: document.getElementById('btnAddAccount'),
  accountsList: document.getElementById('accountsList'),
  // Modal
  modal: document.getElementById('accountModal'),
  modalTitle: document.getElementById('modalTitle'),
  btnCloseModal: document.getElementById('btnCloseModal'),
  btnCancelModal: document.getElementById('btnCancelModal'),
  accountForm: document.getElementById('accountForm'),
  accId: document.getElementById('accId'),
  accName: document.getElementById('accName'),
  accMode: document.getElementById('accMode'),
  apiFields: document.getElementById('apiFields'),
  browserFields: document.getElementById('browserFields'),
  accPageId: document.getElementById('accPageId'),
  accToken: document.getElementById('accToken'),
  btnVerifyToken: document.getElementById('btnVerifyToken'),
  tokenVerifyResult: document.getElementById('tokenVerifyResult'),
  accTargetUrl: document.getElementById('accTargetUrl'),
  accCustomTitle: document.getElementById('accCustomTitle'),
  accCustomDesc: document.getElementById('accCustomDesc'),
  toastContainer: document.getElementById('toastContainer')
};

function toast(msg, type = 'info') {
  const div = document.createElement('div');
  div.className = `toast ${type}`;
  div.textContent = msg;
  els.toastContainer.appendChild(div);
  setTimeout(() => div.remove(), 3500);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Lỗi HTTP ${res.status}`);
  return data;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderStats() {
  const accs = appState.accounts || [];
  els.statTotal.textContent = accs.length;
  els.statWaiting.textContent = accs.filter((a) => ['opening', 'preparing', 'waiting_stream'].includes(a.runtime?.status)).length;
  els.statReady.textContent = accs.filter((a) => a.runtime?.status === 'ready').length;
  els.statLive.textContent = accs.filter((a) => a.runtime?.status === 'live').length;
}

function renderSettings() {
  const s = appState.settings || {};
  els.toggleAutoGoLive.checked = Boolean(s.autoGoLive);
  els.toggleHeadless.checked = Boolean(s.headless);
  els.toggleAutoStartRelay.checked = s.autoStartRelay !== false;
  els.toggleApiLiveNow.checked = s.apiLiveNowImmediately !== false;
  if (document.activeElement !== els.globalTitle) {
    els.globalTitle.value = s.defaultTitle || '';
  }
  if (document.activeElement !== els.globalDesc) {
    els.globalDesc.value = s.defaultDescription || '';
  }
}

function renderRelay() {
  const r = appState.relay || {};
  const ip = (r.lanIps && r.lanIps[0]) || '127.0.0.1';
  const port = r.rtmpPort || 1935;
  const streamPath = r.streamPath || 'live/prism';
  els.prismRtmpUrl.value = `rtmp://${ip}:${port}/${streamPath}`;

  const mtxMap = {
    stopped: { text: 'MediaMTX: Đang tắt', cls: '' },
    listening: { text: 'MediaMTX: Chờ PRISM...', cls: 'active' },
    publishing: { text: 'MediaMTX: Đã nhận PRISM!', cls: 'live' },
    error: { text: 'MediaMTX: Lỗi', cls: 'error' }
  };
  const mtx = mtxMap[r.receiverStatus] || mtxMap.stopped;
  els.badgeMtx.textContent = mtx.text;
  els.badgeMtx.className = `relay-pill ${mtx.cls}`;

  const ffMap = {
    stopped: { text: 'FFmpeg: Đang tắt', cls: '' },
    starting: { text: `FFmpeg: Đang kết nối (${r.targetCount || 0} luồng)...`, cls: 'active' },
    streaming: { text: `FFmpeg: Đang nhân bản (${r.targetCount || 0} luồng)`, cls: 'live' },
    error: { text: 'FFmpeg: Lỗi', cls: 'error' }
  };
  const ff = ffMap[r.ffmpegStatus] || ffMap.stopped;
  els.badgeFfmpeg.textContent = ff.text;
  els.badgeFfmpeg.className = `relay-pill ${ff.cls}`;

  els.relayStatsText.textContent = r.lastError
    ? `Lỗi: ${r.lastError}`
    : r.statsText || (r.mediamtxInstalled ? 'Sẵn sàng nhận luồng từ PRISM Live Studio.' : 'Thiếu bin/mediamtx.exe');
}

function renderPresets() {
  const current = els.presetSelect.value;
  els.presetSelect.innerHTML = '<option value="">-- Chọn mẫu --</option>';
  (appState.presets || []).forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    els.presetSelect.appendChild(opt);
  });
  if (current) els.presetSelect.value = current;
}

function renderAccounts() {
  const accs = appState.accounts || [];
  if (accs.length === 0) {
    els.accountsList.innerHTML = `
      <div class="empty-state">
        Chưa có kênh nào. Bấm <strong>"+ Thêm kênh mới"</strong> để thêm Nick cá nhân hoặc Fanpage Facebook.
      </div>
    `;
    renderStats();
    return;
  }

  els.accountsList.innerHTML = accs
    .map((acc) => {
      const rt = acc.runtime || {};
      const status = rt.status || 'idle';
      const cardClass = status === 'live' ? 'is-live' : status === 'ready' ? 'is-ready' : '';
      const modeBadge = acc.mode === 'api'
        ? '<span class="badge badge-api">Fanpage API</span>'
        : '<span class="badge badge-browser">Trình duyệt</span>';

      const canGoLive = status === 'ready' || (acc.mode === 'api' && rt.liveVideoId && status === 'waiting_stream');
      const isLiveOrActive = ['live', 'ready', 'waiting_stream', 'preparing'].includes(status);

      return `
        <div class="account-card ${cardClass}" data-id="${acc.id}">
          <div class="card-top">
            <div class="card-title">
              <input type="checkbox" class="acc-enable" ${acc.enabled ? 'checked' : ''} title="Bật/tắt kênh khi chạy hàng loạt" />
              <h3>${escapeHtml(acc.name)}</h3>
              ${modeBadge}
            </div>
            <div class="card-top-actions">
              <button class="btn btn-ghost btn-sm btn-edit">Sửa</button>
              <button class="btn btn-ghost btn-sm btn-delete">Xóa</button>
            </div>
          </div>

          <div class="status-line status-${status}">
            <span class="status-dot"></span>
            <span>${escapeHtml(rt.message || 'Chưa kết nối')}</span>
          </div>

          ${
            rt.streamKey
              ? `<div class="key-box">
                   <input type="text" readonly value="${escapeHtml(rt.streamKey)}" title="Stream Key" />
                   <button class="btn btn-secondary btn-sm btn-copy-key">Copy Key</button>
                   <button class="btn btn-secondary btn-sm btn-copy-rtmp" title="Copy Server + Key">RTMPS</button>
                 </div>`
              : ''
          }

          <div class="card-actions">
            ${acc.mode === 'browser' ? '<button class="btn btn-secondary btn-sm btn-login">Đăng nhập</button>' : ''}
            <button class="btn btn-primary btn-sm btn-prepare">Chuẩn bị</button>
            <button class="btn btn-success btn-sm btn-golive" ${canGoLive ? '' : 'disabled'}>Phát Live</button>
            ${isLiveOrActive ? '<button class="btn btn-danger btn-sm btn-endlive">Kết thúc</button>' : ''}
            ${rt.permalinkUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(rt.permalinkUrl)}" target="_blank">Xem Live</a>` : ''}
          </div>
        </div>
      `;
    })
    .join('');

  renderStats();
}

// Event delegation for account cards
els.accountsList.addEventListener('click', async (e) => {
  const card = e.target.closest('.account-card');
  if (!card) return;
  const id = card.dataset.id;
  const acc = appState.accounts.find((a) => a.id === id);
  if (!acc) return;

  try {
    if (e.target.classList.contains('btn-edit')) {
      openModal(acc);
    } else if (e.target.classList.contains('btn-delete')) {
      if (confirm(`Xóa kênh "${acc.name}"?`)) {
        await api(`/api/accounts/${id}`, { method: 'DELETE' });
        toast('Đã xóa kênh.', 'success');
      }
    } else if (e.target.classList.contains('btn-login')) {
      await api(`/api/accounts/${id}/login`, { method: 'POST' });
      toast(`Đã mở cửa sổ đăng nhập cho ${acc.name}`, 'info');
    } else if (e.target.classList.contains('btn-prepare')) {
      await saveGlobalInputs();
      await api(`/api/accounts/${id}/prepare`, {
        method: 'POST',
        body: JSON.stringify({ title: els.globalTitle.value, description: els.globalDesc.value })
      });
    } else if (e.target.classList.contains('btn-golive')) {
      await api(`/api/accounts/${id}/golive`, { method: 'POST' });
      toast(`${acc.name} đã lên sóng LIVE!`, 'success');
    } else if (e.target.classList.contains('btn-endlive')) {
      await api(`/api/accounts/${id}/endlive`, { method: 'POST' });
      toast(`Đã kết thúc live trên ${acc.name}`, 'info');
    } else if (e.target.classList.contains('btn-copy-key')) {
      await navigator.clipboard.writeText(acc.runtime.streamKey);
      toast(`Đã copy Stream Key của ${acc.name}`, 'success');
    } else if (e.target.classList.contains('btn-copy-rtmp')) {
      const full = `${acc.runtime.serverUrl || 'rtmps://live-api-s.facebook.com:443/rtmp/'}${acc.runtime.streamKey}`;
      await navigator.clipboard.writeText(full);
      toast(`Đã copy RTMPS URL của ${acc.name}`, 'success');
    }
  } catch (err) {
    toast(err.message, 'error');
  }
});

els.accountsList.addEventListener('change', async (e) => {
  if (!e.target.classList.contains('acc-enable')) return;
  const card = e.target.closest('.account-card');
  const id = card.dataset.id;
  try {
    await api(`/api/accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: e.target.checked })
    });
  } catch (err) {
    toast(err.message, 'error');
  }
});

async function saveGlobalInputs() {
  await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      defaultTitle: els.globalTitle.value,
      defaultDescription: els.globalDesc.value,
      autoGoLive: els.toggleAutoGoLive.checked,
      headless: els.toggleHeadless.checked,
      autoStartRelay: els.toggleAutoStartRelay.checked,
      apiLiveNowImmediately: els.toggleApiLiveNow.checked
    })
  });
}

els.toggleAutoGoLive.addEventListener('change', saveGlobalInputs);
els.toggleHeadless.addEventListener('change', saveGlobalInputs);
els.toggleAutoStartRelay.addEventListener('change', saveGlobalInputs);
els.toggleApiLiveNow.addEventListener('change', saveGlobalInputs);
els.globalTitle.addEventListener('blur', saveGlobalInputs);
els.globalDesc.addEventListener('blur', saveGlobalInputs);

// RTMP Relay controls
els.btnCopyPrismUrl.addEventListener('click', async () => {
  await navigator.clipboard.writeText(els.prismRtmpUrl.value);
  toast('Đã copy link Custom RTMP cho PRISM Live!', 'success');
});

els.btnStartRelay.addEventListener('click', async () => {
  try {
    await api('/api/relay/start', { method: 'POST' });
    toast('Đã bật MediaMTX nhận luồng từ PRISM!', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

els.btnPushFanout.addEventListener('click', async () => {
  try {
    await api('/api/relay/push', { method: 'POST' });
    toast('Đang chạy FFmpeg nhân bản luồng tới các kênh!', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

els.btnStopFanout.addEventListener('click', async () => {
  await api('/api/relay/stop-push', { method: 'POST' });
  toast('Đã dừng FFmpeg nhân luồng.', 'info');
});

els.btnStopRelay.addEventListener('click', async () => {
  await api('/api/relay/stop', { method: 'POST' });
  toast('Đã tắt bộ nhận RTMP.', 'info');
});

// Presets
els.presetSelect.addEventListener('change', () => {
  const p = (appState.presets || []).find((x) => x.id === els.presetSelect.value);
  if (p) {
    els.globalTitle.value = p.title;
    els.globalDesc.value = p.description;
    saveGlobalInputs();
  }
});

els.btnSavePreset.addEventListener('click', async () => {
  const name = prompt('Đặt tên cho mẫu tiêu đề này:');
  if (!name) return;
  try {
    await api('/api/presets', {
      method: 'POST',
      body: JSON.stringify({
        name,
        title: els.globalTitle.value,
        description: els.globalDesc.value
      })
    });
    toast('Đã lưu mẫu mới!', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

els.btnDeletePreset.addEventListener('click', async () => {
  const id = els.presetSelect.value;
  if (!id) return;
  await api(`/api/presets/${id}`, { method: 'DELETE' });
  toast('Đã xóa mẫu.', 'info');
});

// Batch actions
els.btnPrepareAll.addEventListener('click', async () => {
  try {
    await saveGlobalInputs();
    const res = await api('/api/batch/prepare', {
      method: 'POST',
      body: JSON.stringify({
        title: els.globalTitle.value,
        description: els.globalDesc.value
      })
    });
    toast(`Đang chuẩn bị đồng loạt ${res.count} kênh...`, 'info');
  } catch (err) {
    toast(err.message, 'error');
  }
});

els.btnCopyAllKeys.addEventListener('click', async () => {
  const lines = (appState.accounts || [])
    .filter((a) => a.runtime?.streamKey)
    .map((a) => `${a.name}\nServer: ${a.runtime.serverUrl}\nKey: ${a.runtime.streamKey}`);
  if (lines.length === 0) {
    toast('Chưa có kênh nào lấy được Stream Key.', 'error');
    return;
  }
  await navigator.clipboard.writeText(lines.join('\n\n'));
  toast(`Đã copy Stream Key của ${lines.length} kênh!`, 'success');
});

els.btnGoLiveAll.addEventListener('click', async () => {
  try {
    await api('/api/batch/golive', { method: 'POST' });
    toast('Đã gửi lệnh Phát Live đồng loạt!', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

els.btnEndLiveAll.addEventListener('click', async () => {
  if (!confirm('Bạn có chắc muốn Kết thúc Live trên tất cả các kênh?')) return;
  try {
    await api('/api/batch/endlive', { method: 'POST' });
    toast('Đã kết thúc các phiên Live.', 'info');
  } catch (err) {
    toast(err.message, 'error');
  }
});

// Modal logic
function toggleModeFields() {
  const isApi = els.accMode.value === 'api';
  els.apiFields.classList.toggle('hidden', !isApi);
  els.browserFields.classList.toggle('hidden', isApi);
}

els.accMode.addEventListener('change', toggleModeFields);

function openModal(acc = null) {
  els.tokenVerifyResult.textContent = '';
  if (acc) {
    els.modalTitle.textContent = 'Chỉnh sửa kênh';
    els.accId.value = acc.id;
    els.accName.value = acc.name;
    els.accMode.value = acc.mode;
    els.accPageId.value = acc.pageId || '';
    els.accToken.value = acc.accessToken || '';
    els.accTargetUrl.value = acc.fbTargetUrl || '';
    els.accCustomTitle.value = acc.customTitle || '';
    els.accCustomDesc.value = acc.customDescription || '';
  } else {
    els.modalTitle.textContent = 'Thêm kênh Facebook';
    els.accountForm.reset();
    els.accId.value = '';
    els.accMode.value = 'browser';
  }
  toggleModeFields();
  els.modal.classList.remove('hidden');
}

function closeModal() {
  els.modal.classList.add('hidden');
}

els.btnAddAccount.addEventListener('click', () => openModal(null));
els.btnCloseModal.addEventListener('click', closeModal);
els.btnCancelModal.addEventListener('click', closeModal);

els.btnVerifyToken.addEventListener('click', async () => {
  els.tokenVerifyResult.textContent = 'Đang kiểm tra...';
  try {
    const res = await api('/api/accounts/verify-token', {
      method: 'POST',
      body: JSON.stringify({
        pageId: els.accPageId.value,
        accessToken: els.accToken.value
      })
    });
    els.tokenVerifyResult.textContent = `Hợp lệ! Fanpage: ${res.page.name}`;
    if (!els.accName.value) els.accName.value = res.page.name;
  } catch (err) {
    els.tokenVerifyResult.textContent = `Lỗi: ${err.message}`;
  }
});

els.accountForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = els.accId.value;
  const payload = {
    name: els.accName.value,
    mode: els.accMode.value,
    pageId: els.accPageId.value,
    accessToken: els.accToken.value,
    fbTargetUrl: els.accTargetUrl.value,
    customTitle: els.accCustomTitle.value,
    customDescription: els.accCustomDesc.value
  };

  try {
    if (id) {
      await api(`/api/accounts/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('Đã cập nhật kênh.', 'success');
    } else {
      await api('/api/accounts', { method: 'POST', body: JSON.stringify(payload) });
      toast('Đã thêm kênh mới!', 'success');
    }
    closeModal();
  } catch (err) {
    toast(err.message, 'error');
  }
});

// Socket.IO realtime updates
socket.on('state:refresh', (state) => {
  appState = state;
  renderSettings();
  renderRelay();
  renderPresets();
  renderAccounts();
});

socket.on('relay:status', (relayState) => {
  appState.relay = relayState;
  renderRelay();
});

socket.on('settings:updated', (settings) => {
  appState.settings = settings;
  renderSettings();
});

socket.on('account:status', ({ accountId, runtime }) => {
  const acc = (appState.accounts || []).find((a) => a.id === accountId);
  if (acc) {
    acc.runtime = runtime;
    renderAccounts();
  }
});
