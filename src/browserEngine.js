const fs = require('fs');
const { chromium } = require('playwright');
const { getProfileDir } = require('./store');

const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : ''
].filter(Boolean);

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];

const LINUX_CHROME_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
];

function resolveExecutable(preference = 'auto') {
  if (preference === 'playwright') return undefined;

  if (process.platform === 'win32') {
    if (preference === 'chrome' || preference === 'auto') {
      for (const p of CHROME_PATHS) {
        if (fs.existsSync(p)) return p;
      }
    }
    if (preference === 'edge' || preference === 'auto') {
      for (const p of EDGE_PATHS) {
        if (fs.existsSync(p)) return p;
      }
    }
  } else if (process.platform === 'linux' && (preference === 'chrome' || preference === 'auto')) {
    for (const p of LINUX_CHROME_PATHS) {
      if (fs.existsSync(p)) return p;
    }
  }
  return undefined;
}

class BrowserEngine {
  constructor() {
    // Map<accountId, { context, page, pollTimer, status, streamKey, serverUrl }>
    this.sessions = new Map();
  }

  async launchContext(account, { headless = false, browserExecutable = 'auto' } = {}) {
    await this.closeSession(account.id);

    // On Linux servers without an X server ($DISPLAY), force headless mode to avoid Playwright crash
    const hasDisplay = process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
    const effectiveHeadless = hasDisplay ? Boolean(headless) : true;

    const profileDir = getProfileDir(account.id);
    const executablePath = resolveExecutable(browserExecutable);

    const launchOpts = {
      headless: effectiveHeadless,
      viewport: { width: 1366, height: 860 },
      args: [
        '--disable-blink-features=AutomationControlled',
        '--disable-notifications',
        '--mute-audio',
        '--no-sandbox'
      ],
      ignoreDefaultArgs: ['--enable-automation']
    };

    if (executablePath) {
      launchOpts.executablePath = executablePath;
    }

    const context = await chromium.launchPersistentContext(profileDir, launchOpts);
    const pages = context.pages();
    const page = pages.length > 0 ? pages[0] : await context.newPage();

    const session = {
      accountId: account.id,
      context,
      page,
      pollTimer: null,
      streamConnected: false
    };

    context.on('close', () => {
      if (session.pollTimer) clearInterval(session.pollTimer);
      this.sessions.delete(account.id);
    });

    this.sessions.set(account.id, session);
    return session;
  }

  async openLoginWindow(account, settings = {}) {
    if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      throw new Error(
        'Server Ubuntu không có màn hình (DISPLAY) để hiện cửa sổ đăng nhập. Hãy chạy "pm2 stop fb-multilive && npm start" trong MobaXterm (có X11) để đăng nhập 1 lần, hoặc copy thư mục profiles/ từ máy Windows lên.'
      );
    }
    const session = await this.launchContext(account, {
      headless: false, // Always visible for login
      browserExecutable: settings.browserExecutable || 'auto'
    });
    const targetUrl = account.fbTargetUrl || 'https://www.facebook.com/';
    await session.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    return session;
  }

  async isLoginRequired(page) {
    const url = page.url();
    if (url.includes('/login') || url.includes('checkpoint')) return true;
    const emailInput = await page.locator('input[name="email"]').first().isVisible().catch(() => false);
    return emailInput;
  }

  async selectStreamingSoftware(page) {
    // Wait for Facebook Live Producer landing page OR producer/<id> UI
    await page
      .waitForFunction(
        () => {
          const txt = document.body?.innerText || '';
          return (
            txt.includes('Thiết lập video trực tiếp') ||
            txt.includes('Set up live video') ||
            txt.includes('Phần mềm phát trực tiếp') ||
            txt.includes('Streaming software') ||
            txt.includes('Khóa luồng') ||
            txt.includes('Stream key')
          );
        },
        { timeout: 15000 }
      )
      .catch(() => {});

    // Step 1: If on the landing page (/live/producer), click "Thiết lập video trực tiếp" / "Set up live video"
    const setupSelectors = [
      'div[role="button"]:has-text("Thiết lập video trực tiếp")',
      'button:has-text("Thiết lập video trực tiếp")',
      'a:has-text("Thiết lập video trực tiếp")',
      'div[role="button"]:has-text("Set up live video")',
      'button:has-text("Set up live video")',
      'a:has-text("Set up live video")'
    ];
    for (const sel of setupSelectors) {
      const btn = page.locator(sel).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click({ timeout: 5000 }).catch(() => {});
        // Wait for redirect to /live/producer/<id> and source cards to appear
        await page
          .waitForFunction(
            () => {
              const txt = document.body?.innerText || '';
              return (
                txt.includes('Phần mềm phát trực tiếp') ||
                txt.includes('Streaming software') ||
                txt.includes('Khóa luồng') ||
                txt.includes('Stream key')
              );
            },
            { timeout: 15000 }
          )
          .catch(() => {});
        await page.waitForTimeout(1000);
        break;
      }
    }

    // Step 2: Switch from Webcam to "Phần mềm phát trực tiếp" / "Streaming software"
    for (let attempt = 0; attempt < 5; attempt++) {
      const switched = await page.evaluate(() => {
        const txt = document.body?.innerText || '';
        const inputs = Array.from(document.querySelectorAll('input'));
        const hasKeyInput = inputs.some((i) => {
          const v = i.value || '';
          const a = (i.getAttribute('aria-label') || '').toLowerCase();
          return v.startsWith('rtmp') || v.startsWith('FB-') || a.includes('stream key') || a.includes('khóa luồng');
        });
        return hasKeyInput || txt.includes('Khóa luồng') || txt.includes('Stream key');
      });
      if (switched) return true;

      const labelLoc = page.getByText(/Phần mềm phát trực tiếp|Streaming software/i).first();
      if (await labelLoc.isVisible().catch(() => false)) {
        await labelLoc.scrollIntoViewIfNeeded().catch(() => {});
        const box = await labelLoc.boundingBox().catch(() => null);
        if (box) {
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2;
          // Click on the text and also on the icon area right above the text inside the card
          await page.mouse.click(cx, cy);
          await page.waitForTimeout(400);
          await page.mouse.click(cx, Math.max(10, cy - 35));
        } else {
          await labelLoc.click({ force: true }).catch(() => {});
        }
      }

      await page.waitForTimeout(1500);
    }

    return false;
  }

  async enablePersistentStreamKey(page) {
    // Expand "Cài đặt nâng cao" / "Advanced settings" if collapsed
    const advBtn = page.getByText(/Cài đặt nâng cao|Advanced settings/i).first();
    if (await advBtn.isVisible().catch(() => false)) {
      const switchVisible = await page
        .getByText(/Khóa luồng ổn định|Khóa luồng cố định|Persistent stream key/i)
        .first()
        .isVisible()
        .catch(() => false);
      if (!switchVisible) {
        await advBtn.click().catch(() => {});
        await page.waitForTimeout(600);
      }
    }

    // Find the switch/checkbox next to "Khóa luồng ổn định" / "Persistent stream key"
    const coords = await page.evaluate(() => {
      const regex = /Khóa luồng ổn định|Khóa luồng cố định|Persistent stream key/i;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (regex.test(node.nodeValue || '')) {
          let row = node.parentElement;
          for (let i = 0; i < 6 && row; i++) {
            const toggle = row.querySelector('input[role="switch"], input[type="checkbox"], [role="switch"]');
            if (toggle) {
              const isChecked =
                toggle.checked === true || toggle.getAttribute('aria-checked') === 'true';
              if (isChecked) return { alreadyOn: true };
              toggle.scrollIntoView({ block: 'center' });
              const rect = toggle.getBoundingClientRect();
              return { alreadyOn: false, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            }
            row = row.parentElement;
          }
        }
      }
      return null;
    });

    if (coords && !coords.alreadyOn && coords.x && coords.y) {
      await page.mouse.click(coords.x, coords.y);
      await page.waitForTimeout(1200);
      return true;
    }
    return Boolean(coords?.alreadyOn);
  }

  async extractStreamCredentials(page) {
    // Wait briefly for stream key input to render
    await page.waitForTimeout(1500);

    const creds = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('input'));
      let streamKey = '';
      let serverUrl = '';

      for (const inp of inputs) {
        const val = (inp.value || '').trim();
        const aria = (inp.getAttribute('aria-label') || '').toLowerCase();
        const placeholder = (inp.getAttribute('placeholder') || '').toLowerCase();

        if (!serverUrl && (val.startsWith('rtmp://') || val.startsWith('rtmps://'))) {
          serverUrl = val;
        }
        if (
          !streamKey &&
          (val.startsWith('FB-') ||
            aria.includes('stream key') ||
            aria.includes('khóa luồng') ||
            placeholder.includes('stream key') ||
            placeholder.includes('khóa luồng'))
        ) {
          if (val && !val.startsWith('rtmp')) {
            streamKey = val;
          }
        }
      }

      // Fallback: look for text containing FB-xxxx if input value was hidden/masked
      if (!streamKey) {
        const codeEls = Array.from(document.querySelectorAll('input[type="password"], input[readonly]'));
        for (const el of codeEls) {
          if (el.value && el.value.includes('FB-')) {
            streamKey = el.value.trim();
            break;
          }
        }
      }

      return { serverUrl, streamKey };
    });

    if (!creds.serverUrl) {
      creds.serverUrl = 'rtmps://live-api-s.facebook.com:443/rtmp/';
    }
    return creds;
  }

  async fillTitleAndDescription(page, title, description) {
    // Title input in Live Producer
    if (title) {
      const titleSelectors = [
        'input[aria-label*="Tiêu đề" i]',
        'input[aria-label*="Title" i]',
        'input[placeholder*="Tiêu đề" i]',
        'input[placeholder*="Title" i]',
        'textarea[aria-label*="Tiêu đề" i]',
        'textarea[aria-label*="Title" i]'
      ];
      for (const sel of titleSelectors) {
        const loc = page.locator(sel).first();
        if (await loc.isVisible().catch(() => false)) {
          await loc.click({ clickCount: 3 }).catch(() => {});
          await loc.fill(title).catch(() => {});
          break;
        }
      }
    }

    // Description input in Live Producer (often a contenteditable div or textarea)
    if (description) {
      const descSelectors = [
        'textarea[aria-label*="Mô tả" i]',
        'textarea[aria-label*="Description" i]',
        'textarea[placeholder*="Mô tả" i]',
        'textarea[placeholder*="Description" i]',
        'div[role="textbox"][aria-label*="Mô tả" i]',
        'div[role="textbox"][aria-label*="Description" i]',
        'div[role="textbox"][contenteditable="true"]'
      ];
      for (const sel of descSelectors) {
        const loc = page.locator(sel).first();
        if (await loc.isVisible().catch(() => false)) {
          await loc.click().catch(() => {});
          await loc.fill(description).catch(async () => {
            await page.keyboard.press('Control+A');
            await page.keyboard.type(description, { delay: 10 });
          });
          break;
        }
      }
    }
  }

  async findGoLiveButton(page) {
    const selectors = [
      'div[role="button"]:has-text("Phát trực tiếp")',
      'button:has-text("Phát trực tiếp")',
      'div[role="button"]:has-text("Go live")',
      'button:has-text("Go live")',
      'div[role="button"][aria-label*="Phát trực tiếp" i]',
      'div[role="button"][aria-label*="Go live" i]'
    ];
    for (const sel of selectors) {
      const loc = page.locator(sel).last();
      if (await loc.isVisible().catch(() => false)) {
        const ariaDisabled = await loc.getAttribute('aria-disabled').catch(() => null);
        const disabledAttr = await loc.getAttribute('disabled').catch(() => null);
        const isDisabled = ariaDisabled === 'true' || disabledAttr !== null;
        return { locator: loc, isDisabled };
      }
    }
    return null;
  }

  async prepareLive(account, { title, description, settings = {} }, onUpdate) {
    const session = await this.launchContext(account, {
      headless: Boolean(settings.headless),
      browserExecutable: settings.browserExecutable || 'auto'
    });

    const page = session.page;
    const targetUrl = account.fbTargetUrl || 'https://www.facebook.com/live/producer';

    onUpdate({ status: 'opening', message: 'Đang mở Live Producer...' });
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(2500);

    if (await this.isLoginRequired(page)) {
      onUpdate({
        status: 'needs_login',
        message: 'Chưa đăng nhập Facebook. Bấm "Đăng nhập" để đăng nhập 1 lần.'
      });
      return;
    }

    onUpdate({ status: 'preparing', message: 'Đang chọn Phần mềm phát trực tiếp...' });
    await this.selectStreamingSoftware(page);

    if (settings.persistentKey !== false) {
      await this.enablePersistentStreamKey(page);
    }

    onUpdate({ status: 'preparing', message: 'Đang điền tiêu đề & mô tả...' });
    await this.fillTitleAndDescription(page, title, description);

    const creds = await this.extractStreamCredentials(page);
    onUpdate({
      status: 'waiting_stream',
      serverUrl: creds.serverUrl,
      streamKey: creds.streamKey,
      streamConnected: false,
      message: creds.streamKey
        ? 'Đã lấy Stream Key. Đang chờ luồng từ PRISM/OBS...'
        : 'Đã mở Live Producer. Nếu chưa thấy Key, kiểm tra trên trình duyệt.'
    });

    // Start polling for Go Live button enabled state
    const pollMs = Number(settings.pollIntervalMs) || 3000;
    session.pollTimer = setInterval(async () => {
      try {
        if (page.isClosed()) {
          clearInterval(session.pollTimer);
          return;
        }
        // Re-try extracting stream key if initially empty
        if (!creds.streamKey) {
          const retryCreds = await this.extractStreamCredentials(page);
          if (retryCreds.streamKey) {
            creds.streamKey = retryCreds.streamKey;
            creds.serverUrl = retryCreds.serverUrl;
            onUpdate({
              serverUrl: creds.serverUrl,
              streamKey: creds.streamKey
            });
          }
        }

        const btn = await this.findGoLiveButton(page);
        if (btn && !btn.isDisabled && !session.streamConnected) {
          session.streamConnected = true;
          onUpdate({
            status: 'ready',
            streamConnected: true,
            message: 'Đã nhận luồng video! Sẵn sàng Phát Live.'
          });
        } else if (btn && btn.isDisabled && session.streamConnected) {
          session.streamConnected = false;
          onUpdate({
            status: 'waiting_stream',
            streamConnected: false,
            message: 'Mất tín hiệu luồng, đang chờ kết nối lại...'
          });
        }
      } catch {
        // Ignore transient evaluation errors during page navigation
      }
    }, pollMs);
  }

  async goLive(accountId, onUpdate) {
    const session = this.sessions.get(accountId);
    if (!session || session.page.isClosed()) {
      throw new Error('Phiên trình duyệt chưa được mở. Hãy bấm "Chuẩn bị Live" trước.');
    }

    const page = session.page;
    const btn = await this.findGoLiveButton(page);
    if (!btn) {
      throw new Error('Không tìm thấy nút Phát trực tiếp (Go live) trên trang.');
    }
    if (btn.isDisabled) {
      throw new Error('Facebook chưa nhận được luồng video (nút Phát trực tiếp vẫn đang bị khóa).');
    }

    if (session.pollTimer) {
      clearInterval(session.pollTimer);
      session.pollTimer = null;
    }

    await btn.locator.click({ timeout: 5000 });
    await page.waitForTimeout(1500);

    // Handle possible confirmation dialog
    const confirmSelectors = [
      'div[role="dialog"] div[role="button"]:has-text("Phát trực tiếp")',
      'div[role="dialog"] button:has-text("Phát trực tiếp")',
      'div[role="dialog"] div[role="button"]:has-text("Go live")',
      'div[role="dialog"] button:has-text("Go live")'
    ];
    for (const sel of confirmSelectors) {
      const c = page.locator(sel).first();
      if (await c.isVisible().catch(() => false)) {
        await c.click().catch(() => {});
        break;
      }
    }

    onUpdate({
      status: 'live',
      message: 'Đang phát trực tiếp (LIVE)!'
    });
  }

  async endLive(accountId, onUpdate) {
    const session = this.sessions.get(accountId);
    if (!session || session.page.isClosed()) {
      onUpdate({ status: 'idle', message: 'Đã dừng.' });
      return;
    }

    const page = session.page;
    if (session.pollTimer) {
      clearInterval(session.pollTimer);
      session.pollTimer = null;
    }

    const endSelectors = [
      'div[role="button"]:has-text("Kết thúc video trực tiếp")',
      'button:has-text("Kết thúc video trực tiếp")',
      'div[role="button"]:has-text("End live video")',
      'button:has-text("End live video")'
    ];
    for (const sel of endSelectors) {
      const loc = page.locator(sel).first();
      if (await loc.isVisible().catch(() => false)) {
        await loc.click().catch(() => {});
        await page.waitForTimeout(1000);
        break;
      }
    }

    const confirmEnd = [
      'div[role="dialog"] div[role="button"]:has-text("Kết thúc")',
      'div[role="dialog"] button:has-text("Kết thúc")',
      'div[role="dialog"] div[role="button"]:has-text("End")',
      'div[role="dialog"] button:has-text("End")'
    ];
    for (const sel of confirmEnd) {
      const loc = page.locator(sel).first();
      if (await loc.isVisible().catch(() => false)) {
        await loc.click().catch(() => {});
        break;
      }
    }

    onUpdate({
      status: 'ended',
      streamConnected: false,
      message: 'Đã kết thúc phiên Live.'
    });
  }

  async closeSession(accountId) {
    const session = this.sessions.get(accountId);
    if (!session) return;
    if (session.pollTimer) clearInterval(session.pollTimer);
    await session.context.close().catch(() => {});
    this.sessions.delete(accountId);
  }

  async scrapeLiveComments(accountId) {
    const session = this.sessions.get(accountId);
    if (!session || session.page.isClosed()) return [];

    try {
      const items = await session.page.evaluate(() => {
        const results = [];
        const seen = new Set();

        const isNoise = (t) => {
          if (!t || t.length > 500) return true;
          if (/^[·•.,\-–—]+$/.test(t)) return true;
          if (/^(vừa xong|just now|now)$/i.test(t)) return true;
          if (/^\d+\s*(giây|phút|giờ|ngày|tuần|s|m|h|d|w)$/i.test(t)) return true;
          if (/^(thích|trả lời|ghim|bỏ ghim|ẩn|xóa|báo cáo|like|reply|pin|unpin|hide|delete|report|xem thêm|see more|viết bình luận\.\.\.|write a comment\.\.\.)$/i.test(t)) return true;
          if (/^(hoạt động trong live|chi tiết bài viết|thông báo|câu hỏi|lựa chọn|game)$/i.test(t)) return true;
          return false;
        };

        // Find comment containers via [role="article"] or by locating "Ghim"/"Trả lời"/"Reply"/"Pin" action bars
        const containers = new Set(document.querySelectorAll('[role="article"]'));
        const actionNodes = document.querySelectorAll('div[role="button"], span[role="button"], button');
        for (const btn of actionNodes) {
          const txt = (btn.innerText || '').trim();
          if (/^(ghim|pin|trả lời|reply)$/i.test(txt)) {
            let p = btn.parentElement;
            for (let i = 0; i < 4 && p; i++) {
              if ((p.innerText || '').trim().length > txt.length + 3) {
                containers.add(p);
                if (i >= 1) break;
              }
              p = p.parentElement;
            }
          }
        }

        for (const el of containers) {
          // Extract leaf-ish text lines from innerText, which preserves visual line order cleanly
          const lines = (el.innerText || '')
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => !isNoise(l));

          if (lines.length >= 2) {
            const author = lines[0];
            // Join remaining non-noise lines in case comment has multiple lines
            const message = lines.slice(1).join(' ');
            if (author && message && author !== message) {
              const key = `${author}::${message}`;
              if (!seen.has(key)) {
                seen.add(key);
                results.push({ author, message });
              }
            }
          }
        }
        return results.slice(-30);
      });

      return items.map((c) => ({
        id: `${c.author}::${c.message}`,
        author: c.author,
        message: c.message,
        createdAt: Date.now()
      }));
    } catch {
      return [];
    }
  }

  async closeAll() {
    for (const accountId of Array.from(this.sessions.keys())) {
      await this.closeSession(accountId);
    }
  }
}

module.exports = { BrowserEngine, resolveExecutable };
