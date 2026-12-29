const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PROFILES_DIR = path.join(__dirname, '..', 'profiles');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

const DEFAULT_STORE = {
  settings: {
    defaultTitle: '',
    defaultDescription: '',
    autoGoLive: true,
    apiLiveNowImmediately: true,
    autoStartRelay: true,
    headless: false,
    persistentKey: true,
    pollIntervalMs: 3000,
    rtmpPort: 1935,
    rtmpStreamPath: 'live/prism',
    browserExecutable: 'auto' // 'auto' | 'chrome' | 'edge' | 'playwright'
  },
  presets: [],
  accounts: []
};

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(PROFILES_DIR)) fs.mkdirSync(PROFILES_DIR, { recursive: true });
}

function loadStore() {
  ensureDirs();
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, JSON.stringify(DEFAULT_STORE, null, 2), 'utf8');
    return JSON.parse(JSON.stringify(DEFAULT_STORE));
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      settings: { ...DEFAULT_STORE.settings, ...(parsed.settings || {}) },
      presets: Array.isArray(parsed.presets) ? parsed.presets : [],
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : []
    };
  } catch (err) {
    console.error('Failed to read store.json, using defaults:', err.message);
    return JSON.parse(JSON.stringify(DEFAULT_STORE));
  }
}

function saveStore(store) {
  ensureDirs();
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
}

function getProfileDir(accountId) {
  ensureDirs();
  const safeId = String(accountId).replace(/[^a-zA-Z0-9_-]/g, '_');
  const dir = path.join(PROFILES_DIR, safeId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = {
  loadStore,
  saveStore,
  getProfileDir,
  DATA_DIR,
  PROFILES_DIR
};
