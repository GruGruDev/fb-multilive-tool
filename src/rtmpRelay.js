const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const EventEmitter = require('events');

const BIN_DIR = path.join(__dirname, '..', 'bin');

function resolveFfmpegPath() {
  try {
    const staticPath = require('ffmpeg-static');
    if (staticPath && fs.existsSync(staticPath)) return staticPath;
  } catch {
    // ignore
  }
  const localBin = path.join(BIN_DIR, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (fs.existsSync(localBin)) return localBin;
  return 'ffmpeg';
}

function resolveMediamtxPath() {
  const localBin = path.join(BIN_DIR, process.platform === 'win32' ? 'mediamtx.exe' : 'mediamtx');
  if (fs.existsSync(localBin)) return localBin;
  return 'mediamtx';
}

function getLanIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

/**
 * Build FFmpeg tee muxer output string with onfail=ignore so one failed
 * destination never kills the remaining streams.
 */
function buildTeeOutput(urls) {
  return urls
    .filter((u) => typeof u === 'string' && u.trim().length > 0)
    .map((u) => `[f=flv:onfail=ignore]${u.trim()}`)
    .join('|');
}

class RtmpRelay extends EventEmitter {
  constructor() {
    super();
    this.mtxProc = null;
    this.ffmpegProc = null;
    this.state = {
      receiverStatus: 'stopped', // stopped | listening | publishing | error
      ffmpegStatus: 'stopped',   // stopped | starting | streaming | error
      rtmpPort: 1935,
      streamPath: 'live/prism',
      targetCount: 0,
      statsText: '',
      lastError: '',
      lanIps: getLanIps(),
      mediamtxInstalled: fs.existsSync(path.join(BIN_DIR, process.platform === 'win32' ? 'mediamtx.exe' : 'mediamtx')),
      ffmpegInstalled: Boolean(resolveFfmpegPath())
    };
  }

  getState() {
    this.state.lanIps = getLanIps();
    this.state.mediamtxInstalled = fs.existsSync(
      path.join(BIN_DIR, process.platform === 'win32' ? 'mediamtx.exe' : 'mediamtx')
    );
    return { ...this.state };
  }

  emitState(patch = {}) {
    Object.assign(this.state, patch);
    this.emit('status', this.getState());
  }

  ensureMediamtxConfig(rtmpPort = 1935) {
    if (!fs.existsSync(BIN_DIR)) fs.mkdirSync(BIN_DIR, { recursive: true });
    const cfgPath = path.join(BIN_DIR, 'mediamtx.yml');
    const yaml = [
      'logLevel: info',
      'rtsp: no',
      'hls: no',
      'webrtc: no',
      'srt: no',
      'rtmp: yes',
      `rtmpAddress: :${rtmpPort}`,
      'paths:',
      '  all_others:',
      ''
    ].join('\n');
    fs.writeFileSync(cfgPath, yaml, 'utf8');
    return cfgPath;
  }

  async startReceiver(rtmpPort = 1935, streamPath = 'live/prism') {
    if (this.mtxProc) {
      return this.getState();
    }

    const mtxPath = resolveMediamtxPath();
    if (mtxPath === 'mediamtx' && !this.state.mediamtxInstalled) {
      throw new Error('Không tìm thấy bin/mediamtx.exe. Vui lòng kiểm tra thư mục bin.');
    }

    const cfgPath = this.ensureMediamtxConfig(rtmpPort);
    this.emitState({
      receiverStatus: 'listening',
      rtmpPort,
      streamPath,
      lastError: ''
    });

    const proc = spawn(mtxPath, [cfgPath], {
      cwd: BIN_DIR,
      windowsHide: true
    });
    this.mtxProc = proc;

    const handleLog = (chunk) => {
      const text = chunk.toString('utf8');
      if (text.includes('is publishing to path')) {
        this.emitState({ receiverStatus: 'publishing' });
        this.emit('publisher:connected');
      } else if (text.includes('closed') && text.includes('RTMP')) {
        if (this.state.receiverStatus === 'publishing') {
          this.emitState({ receiverStatus: 'listening' });
        }
      }
    };

    proc.stdout.on('data', handleLog);
    proc.stderr.on('data', handleLog);

    proc.on('error', (err) => {
      this.mtxProc = null;
      this.emitState({
        receiverStatus: 'error',
        lastError: `Lỗi MediaMTX: ${err.message}`
      });
    });

    proc.on('exit', (code) => {
      this.mtxProc = null;
      if (this.state.receiverStatus !== 'error') {
        this.emitState({
          receiverStatus: 'stopped',
          lastError: code && code !== 0 ? `MediaMTX thoát với mã ${code}` : ''
        });
      }
    });

    return this.getState();
  }

  stopReceiver() {
    this.stopFanout();
    if (this.mtxProc) {
      this.mtxProc.kill('SIGTERM');
      this.mtxProc = null;
    }
    this.emitState({ receiverStatus: 'stopped' });
  }

  startFanout(targetUrls = []) {
    this.stopFanout();

    const cleanUrls = targetUrls.filter((u) => typeof u === 'string' && u.trim().length > 0);
    if (cleanUrls.length === 0) {
      throw new Error('Chưa có Stream URL nào để FFmpeg đẩy luồng.');
    }

    const ffmpegPath = resolveFfmpegPath();
    const inputUrl = `rtmp://127.0.0.1:${this.state.rtmpPort}/${this.state.streamPath}`;
    const teeOutput = buildTeeOutput(cleanUrls);

    const args = [
      '-hide_banner',
      '-loglevel', 'warning',
      '-stats',
      '-fflags', '+genpts',
      '-i', inputUrl,
      '-c:v', 'copy',
      '-c:a', 'copy',
      '-map', '0',
      '-f', 'tee',
      teeOutput
    ];

    this.emitState({
      ffmpegStatus: 'starting',
      targetCount: cleanUrls.length,
      statsText: 'Đang chờ tín hiệu từ MediaMTX...',
      lastError: ''
    });

    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    this.ffmpegProc = proc;

    proc.stderr.on('data', (chunk) => {
      const line = chunk.toString('utf8').trim();
      if (!line) return;
      if (line.includes('frame=') || line.includes('time=')) {
        this.emitState({
          ffmpegStatus: 'streaming',
          statsText: line.split('\n').pop().trim()
        });
      } else if (line.toLowerCase().includes('error') || line.toLowerCase().includes('failed')) {
        this.emitState({ lastError: line });
      }
    });

    proc.on('error', (err) => {
      this.ffmpegProc = null;
      this.emitState({
        ffmpegStatus: 'error',
        lastError: `Lỗi FFmpeg: ${err.message}`
      });
    });

    proc.on('exit', (code) => {
      this.ffmpegProc = null;
      this.emitState({
        ffmpegStatus: 'stopped',
        statsText: '',
        lastError: code && code !== 0 && code !== 255 ? `FFmpeg dừng (mã ${code})` : this.state.lastError
      });
    });

    return this.getState();
  }

  stopFanout() {
    if (this.ffmpegProc) {
      this.ffmpegProc.kill('SIGTERM');
      this.ffmpegProc = null;
    }
    this.emitState({
      ffmpegStatus: 'stopped',
      targetCount: 0,
      statsText: ''
    });
  }

  stopAll() {
    this.stopFanout();
    this.stopReceiver();
  }
}

module.exports = {
  RtmpRelay,
  buildTeeOutput,
  resolveFfmpegPath,
  resolveMediamtxPath,
  getLanIps
};
