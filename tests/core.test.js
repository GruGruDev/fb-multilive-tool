const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { parseStreamUrl } = require('../src/graphApi');
const { resolveExecutable } = require('../src/browserEngine');
const { buildTeeOutput, resolveFfmpegPath, resolveMediamtxPath } = require('../src/rtmpRelay');

test('parseStreamUrl splits RTMPS URL into serverUrl and streamKey', () => {
  const input = 'rtmps://live-api-s.facebook.com:443/rtmp/FB-1234567890-0-AbCdEfGhIj';
  const res = parseStreamUrl(input);
  assert.equal(res.serverUrl, 'rtmps://live-api-s.facebook.com:443/rtmp/');
  assert.equal(res.streamKey, 'FB-1234567890-0-AbCdEfGhIj');
});

test('parseStreamUrl handles empty input safely', () => {
  assert.deepEqual(parseStreamUrl(''), { serverUrl: '', streamKey: '' });
  assert.deepEqual(parseStreamUrl(null), { serverUrl: '', streamKey: '' });
});

test('resolveExecutable returns undefined when preference is playwright', () => {
  assert.equal(resolveExecutable('playwright'), undefined);
});

test('buildTeeOutput formats multiple RTMPS targets with onfail=ignore', () => {
  const out = buildTeeOutput([
    'rtmps://live-api-s.facebook.com:443/rtmp/KEY1',
    'rtmps://live-api-s.facebook.com:443/rtmp/KEY2'
  ]);
  assert.equal(
    out,
    '[f=flv:onfail=ignore]rtmps://live-api-s.facebook.com:443/rtmp/KEY1|[f=flv:onfail=ignore]rtmps://live-api-s.facebook.com:443/rtmp/KEY2'
  );
});

test('ffmpeg-static and mediamtx binaries are installed', () => {
  const ff = resolveFfmpegPath();
  const mtx = resolveMediamtxPath();
  assert.ok(fs.existsSync(ff), `FFmpeg binary missing at ${ff}`);
  assert.ok(fs.existsSync(mtx), `MediaMTX binary missing at ${mtx}`);
});
