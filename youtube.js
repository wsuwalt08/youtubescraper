// The only file that talks to YouTube. Uses youtubei.js (Innertube) — no API key needed.
const { Innertube } = require('youtubei.js');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  'Chrome/120.0.0.0 Safari/537.36';
const ANDROID_UA =
  'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip';
const ANDROID_VERSION = '20.10.38';

function noCaptionsError() {
  const error = new Error('no transcript available');
  error.code = 'NO_CAPTIONS';
  return error;
}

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

function textOf(value) {
  if (typeof value === 'string') return value;
  return value?.text || '';
}

function normalizeVideo(video) {
  const id = video.video_id ?? video.id ?? video.content_id;
  if (!id) return null;

  const metadataParts =
    video.metadata?.metadata?.metadata_rows?.[0]?.metadata_parts || [];
  const published = metadataParts
    .map(part => textOf(part.text))
    .find(text => text && !/\bviews?$/i.test(text));
  const duration = video.content_image?.overlays
    ?.flatMap(overlay => overlay.badges || [])
    .map(badge => badge.text)
    .find(text => /^\d+:\d{2}(?::\d{2})?$/.test(text));

  return {
    id,
    title: textOf(video.title) || textOf(video.metadata?.title),
    published: textOf(video.published) || published || '',
    duration: textOf(video.duration) || duration || '',
  };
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
      const video = normalizeVideo(v);
      if (video) out.push(video);
    }
    if (!feed.has_continuation) break;
    feed = await feed.getContinuation();
  }
  return out;
}

async function fetchCaptionTranscript(videoId, fetchImpl = fetch) {
  const page = await fetchImpl(`https://www.youtube.com/watch?v=${videoId}`, {
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!page.ok) throw new Error(`YouTube watch page returned HTTP ${page.status}`);

  const html = await page.text();
  const apiKey = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/)?.[1];
  if (!apiKey) throw new Error('YouTube API key was not found in the watch page');

  const player = await fetchImpl(
    `https://www.youtube.com/youtubei/v1/player?key=${apiKey}&prettyPrint=false`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': ANDROID_UA,
        'X-YouTube-Client-Name': '3',
        'X-YouTube-Client-Version': ANDROID_VERSION,
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: ANDROID_VERSION,
            hl: 'en',
            gl: 'US',
          },
        },
        videoId,
      }),
    }
  );
  if (!player.ok) throw new Error(`YouTube player API returned HTTP ${player.status}`);

  const playerData = await player.json();
  const tracks =
    playerData.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const track =
    tracks.find(t => t.languageCode === 'en' && t.kind !== 'asr') ||
    tracks.find(t => t.languageCode === 'en') ||
    tracks[0];
  if (!track) throw noCaptionsError();

  const captionUrl =
    track.baseUrl.replace(/&fmt=[^&]*/g, '') + '&fmt=json3';
  const captions = await fetchImpl(captionUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      Referer: 'https://www.youtube.com/',
    },
  });
  if (!captions.ok) {
    throw new Error(`YouTube captions returned HTTP ${captions.status}`);
  }

  const body = await captions.text();
  if (!body) throw new Error('YouTube returned an empty caption track');

  let data;
  try {
    data = JSON.parse(body);
  } catch {
    throw new Error('YouTube returned captions in an unexpected format');
  }

  const segments = (data.events || [])
    .filter(event => event.segs)
    .map(event => ({
      start_ms: Number(event.tStartMs || 0),
      snippet: {
        text: event.segs.map(segment => segment.utf8 || '').join(''),
      },
    }));

  return formatSegments(segments);
}

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
}

function formatSegments(segs) {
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

// Transcript as markdown-ish text with a [m:ss] marker each minute for citability.
// Throws if the video has no captions.
async function fetchTranscript(videoId) {
  return fetchCaptionTranscript(videoId);
}

module.exports = {
  resolveChannel,
  listVideos,
  fetchTranscript,
  fetchCaptionTranscript,
  normalizeVideo,
};
