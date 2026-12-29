const GRAPH_API_BASE = 'https://graph.facebook.com/v21.0';

/**
 * Split a full RTMPS URL like rtmps://live-api-s.facebook.com:443/rtmp/FB-12345...
 * into { serverUrl, streamKey }.
 */
function parseStreamUrl(fullUrl) {
  if (!fullUrl || typeof fullUrl !== 'string') {
    return { serverUrl: '', streamKey: '' };
  }
  const marker = '/rtmp/';
  const idx = fullUrl.indexOf(marker);
  if (idx !== -1) {
    return {
      serverUrl: fullUrl.slice(0, idx + marker.length),
      streamKey: fullUrl.slice(idx + marker.length)
    };
  }
  const lastSlash = fullUrl.lastIndexOf('/');
  if (lastSlash !== -1) {
    return {
      serverUrl: fullUrl.slice(0, lastSlash + 1),
      streamKey: fullUrl.slice(lastSlash + 1)
    };
  }
  return { serverUrl: fullUrl, streamKey: '' };
}

async function graphRequest(endpoint, options = {}) {
  const url = `${GRAPH_API_BASE}${endpoint}`;
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const msg = data?.error?.message || `HTTP ${res.status} ${res.statusText}`;
    const err = new Error(msg);
    err.code = data?.error?.code;
    err.subcode = data?.error?.error_subcode;
    throw err;
  }
  return data;
}

/**
 * Verify Page ID and Page Access Token.
 */
async function verifyPageToken(pageId, accessToken) {
  const params = new URLSearchParams({
    fields: 'id,name,picture{url}',
    access_token: accessToken
  });
  return graphRequest(`/${encodeURIComponent(pageId)}?${params.toString()}`);
}

/**
 * Create a Facebook Live Video in UNPUBLISHED state so it waits for RTMP ingest.
 */
async function createLiveVideo(pageId, accessToken, { title = '', description = '', status = 'UNPUBLISHED' } = {}) {
  const body = new URLSearchParams({
    status,
    title,
    description,
    access_token: accessToken
  });
  const data = await graphRequest(`/${encodeURIComponent(pageId)}/live_videos`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  const rawUrl = data.secure_stream_url || data.stream_url || '';
  const { serverUrl, streamKey } = parseStreamUrl(rawUrl);

  return {
    liveVideoId: data.id,
    secureStreamUrl: rawUrl,
    serverUrl,
    streamKey,
    permalinkUrl: data.permalink_url ? `https://www.facebook.com${data.permalink_url}` : ''
  };
}

/**
 * Check Live Video status and whether an RTMP ingest stream is connected.
 */
async function getLiveVideoStatus(liveVideoId, accessToken) {
  const params = new URLSearchParams({
    fields: 'id,status,ingest_streams,permalink_url,live_views',
    access_token: accessToken
  });
  const data = await graphRequest(`/${encodeURIComponent(liveVideoId)}?${params.toString()}`);
  const ingestStreams = Array.isArray(data.ingest_streams) ? data.ingest_streams : [];
  const hasStream = ingestStreams.some(
    (s) => s.is_master || s.stream_health === 'OK' || s.video_bitrate > 0 || s.status === 'LIVE'
  ) || data.status === 'LIVE' || data.status === 'LIVE_STOPPED';

  return {
    id: data.id,
    fbStatus: data.status, // UNPUBLISHED | LIVE_NOW | LIVE | LIVE_STOPPED | VOD
    hasStream: ingestStreams.length > 0 || data.status === 'LIVE',
    ingestHealthy: hasStream,
    liveViews: data.live_views || 0,
    permalinkUrl: data.permalink_url ? `https://www.facebook.com${data.permalink_url}` : ''
  };
}

/**
 * Transition an UNPUBLISHED live video to LIVE_NOW.
 */
async function goLiveNow(liveVideoId, accessToken, { title, description } = {}) {
  const body = new URLSearchParams({
    status: 'LIVE_NOW',
    access_token: accessToken
  });
  if (title !== undefined) body.set('title', title);
  if (description !== undefined) body.set('description', description);

  return graphRequest(`/${encodeURIComponent(liveVideoId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
}

/**
 * End an active live video.
 */
async function endLiveVideo(liveVideoId, accessToken) {
  const body = new URLSearchParams({
    end_live_video: 'true',
    access_token: accessToken
  });
  return graphRequest(`/${encodeURIComponent(liveVideoId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
}

async function getLiveComments(liveVideoId, accessToken, limit = 30) {
  const params = new URLSearchParams({
    fields: 'id,from{name},message,created_time',
    order: 'reverse_chronological',
    limit: String(limit),
    access_token: accessToken
  });
  const data = await graphRequest(`/${encodeURIComponent(liveVideoId)}/comments?${params.toString()}`);
  const items = Array.isArray(data.data) ? data.data : [];
  return items.map((c) => ({
    id: c.id,
    author: c.from?.name || 'Khách hàng',
    message: c.message || '',
    createdAt: c.created_time ? new Date(c.created_time).getTime() : Date.now()
  }));
}

module.exports = {
  parseStreamUrl,
  verifyPageToken,
  createLiveVideo,
  getLiveVideoStatus,
  goLiveNow,
  endLiveVideo,
  getLiveComments
};
