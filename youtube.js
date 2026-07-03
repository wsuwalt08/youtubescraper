// The only file that talks to YouTube. Uses youtubei.js (Innertube) — no API key needed.
const { Innertube } = require('youtubei.js');

let yt;
async function client() {
  // retrieve_player: false — player JS is only needed for stream URLs, not metadata/transcripts
  return (yt ??= await Innertube.create({ retrieve_player: false }));
}

// Accepts @handle, /channel/UC…, /c/…, /user/… URLs. Returns { id, title }.
async function resolveChannel(url) {
  const c = await client();
  const endpoint = await c.resolveURL(url);
  const browseId = endpoint?.payload?.browseId;
  if (!browseId || !browseId.startsWith('UC')) throw new Error(`Not a channel URL: ${url}`);
  const ch = await c.getChannel(browseId);
  return { id: browseId, title: ch.metadata?.title || browseId };
}

// All uploads from the channel's Videos tab, oldest data YouTube exposes there.
// ponytail: Videos tab only — Shorts/live/members-only need separate tabs, add if needed.
async function listVideos(channelId) {
  const c = await client();
  const ch = await c.getChannel(channelId);
  let feed = await ch.getVideos();
  const out = [];
  for (;;) {
    for (const v of feed.videos) {
      out.push({
        id: v.video_id ?? v.id,
        title: v.title?.text ?? String(v.title ?? ''),
        published: v.published?.text ?? '',
        duration: v.duration?.text ?? '',
      });
    }
    if (!feed.has_continuation) break;
    feed = await feed.getContinuation();
  }
  return out;
}

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
}

// Transcript as markdown-ish text with a [m:ss] marker each minute for citability.
// Throws if the video has no captions.
async function fetchTranscript(videoId) {
  const c = await client();
  const info = await c.getInfo(videoId);
  const tr = await info.getTranscript();
  const segs = tr?.transcript?.content?.body?.initial_segments || [];
  const lines = [];
  let cur = [], nextMark = 0;
  for (const s of segs) {
    const t = Number(s.start_ms || 0);
    if (t >= nextMark) {
      if (cur.length) lines.push(cur.join(' '));
      cur = [`[${fmt(t)}]`];
      nextMark = t + 60_000;
    }
    const text = (s.snippet?.text ?? '').replace(/\s+/g, ' ').trim();
    if (text) cur.push(text);
  }
  if (cur.length > 1) lines.push(cur.join(' '));
  const text = lines.join('\n\n');
  if (!text) throw new Error('no transcript available');
  return text;
}

module.exports = { resolveChannel, listVideos, fetchTranscript };
