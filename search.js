const fs = require('fs');
const path = require('path');

const MAX_CORPUS_BYTES = 25 * 1024 * 1024;
const MAX_CACHE_BYTES = 25 * 1024 * 1024;
const MAX_SNIPPET_LENGTH = 320;
const SAFE_ID = /^[\w-]+$/;
const transcriptCache = new Map();
let cacheBytes = 0;

async function readJSON(file, fallback) {
  try {
    return JSON.parse(await fs.promises.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function timestampToSeconds(timestamp) {
  return timestamp.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

function cleanText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function normalize(text) {
  return cleanText(text)
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function parseTranscript(markdown) {
  const headerEnd = String(markdown).match(/\n- Duration:[^\n]*\n\n/)?.index;
  if (headerEnd !== undefined) {
    const marker = markdown.slice(headerEnd).match(/^\n- Duration:[^\n]*\n\n/);
    markdown = markdown.slice(headerEnd + marker[0].length);
  }
  const blocks = [];
  const markers = [...String(markdown).matchAll(/\[(\d+:\d{2}(?::\d{2})?)\]\s*/g)];
  for (let i = 0; i < markers.length; i++) {
    const marker = markers[i];
    const text = cleanText(markdown.slice(marker.index + marker[0].length, markers[i + 1]?.index));
    if (!text) continue;
    blocks.push({
      timestamp: marker[1],
      seconds: timestampToSeconds(marker[1]),
      text,
    });
  }
  return blocks;
}

function cacheTranscript(file, signature, blocks, size) {
  const previous = transcriptCache.get(file);
  if (previous) cacheBytes -= previous.size;
  transcriptCache.delete(file);
  transcriptCache.set(file, { signature, blocks, size });
  cacheBytes += size;
  while (cacheBytes > MAX_CACHE_BYTES && transcriptCache.size > 1) {
    const oldestFile = transcriptCache.keys().next().value;
    const oldest = transcriptCache.get(oldestFile);
    transcriptCache.delete(oldestFile);
    cacheBytes -= oldest.size;
  }
}

async function readTranscript(file, stat) {
  const signature = `${stat.mtimeMs}:${stat.size}`;
  const cached = transcriptCache.get(file);
  if (cached?.signature === signature) {
    transcriptCache.delete(file);
    transcriptCache.set(file, cached);
    return cached.blocks;
  }

  const blocks = parseTranscript(await fs.promises.readFile(file, 'utf8'));
  cacheTranscript(file, signature, blocks, stat.size);
  return blocks;
}

function countOccurrences(text, term) {
  let count = 0;
  let position = 0;
  while ((position = text.indexOf(term, position)) !== -1) {
    count++;
    position += term.length;
  }
  return count;
}

function makeSnippet(text, terms) {
  if (text.length <= MAX_SNIPPET_LENGTH) return text;
  const normalizedText = normalize(text);
  const first = Math.min(...terms.map(term => {
    const index = normalizedText.indexOf(term);
    return index === -1 ? normalizedText.length : index;
  }));
  const start = Math.max(0, Math.min(text.length - MAX_SNIPPET_LENGTH, first - 80));
  const snippet = text.slice(start, start + MAX_SNIPPET_LENGTH).trim();
  return `${start ? '…' : ''}${snippet}${start + MAX_SNIPPET_LENGTH < text.length ? '…' : ''}`;
}

function bestMatch(video, blocks, phrase, terms) {
  const title = normalize(video.title);
  let best = null;

  for (const block of blocks) {
    const body = normalize(block.text);
    if (!terms.every(term => body.includes(term))) continue;
    const combined = `${title} ${body}`;

    let score = body.includes(phrase) ? 100 : 0;
    if (title.includes(phrase)) score += 40;
    for (const term of terms) {
      if (title.includes(term)) score += 20;
      if (body.includes(term)) score += 10;
      score += Math.min(10, countOccurrences(combined, term));
    }

    if (!best || score > best.score || (score === best.score && block.seconds < best.seconds)) {
      best = {
        ...block,
        score,
        matchCount: terms.reduce((sum, term) => sum + countOccurrences(combined, term), 0),
      };
    }
  }
  return best;
}

function corpusTooLarge() {
  return Object.assign(
    new Error('Transcript library is too large for on-demand search. Narrow the search to one channel.'),
    { status: 413, code: 'CORPUS_TOO_LARGE' }
  );
}

async function searchCorpus(dataRoot, { query, channelId, limit = 30 }) {
  const phrase = normalize(query);
  const terms = [...new Set(phrase.split(' ').filter(Boolean))];
  if (!terms.length) {
    throw Object.assign(new Error('q must include at least one letter or number'), { status: 400 });
  }
  const channels = (await readJSON(path.join(dataRoot, 'channels.json'), []))
    .filter(channel => SAFE_ID.test(channel.id) && (!channelId || channel.id === channelId));
  const results = [];
  let corpusBytes = 0;
  let inspected = 0;

  for (const channel of channels) {
    const videos = await readJSON(path.join(dataRoot, channel.id, 'videos.json'), []);
    for (const video of videos) {
      if (!video.transcript || !SAFE_ID.test(video.id)) continue;
      const file = path.join(dataRoot, channel.id, 'transcripts', `${video.id}.md`);
      let stat;
      try {
        stat = await fs.promises.stat(file);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      corpusBytes += stat.size;
      if (corpusBytes > MAX_CORPUS_BYTES) throw corpusTooLarge();

      const match = bestMatch(video, await readTranscript(file, stat), phrase, terms);
      if (++inspected % 20 === 0) await new Promise(resolve => setImmediate(resolve));
      if (!match) continue;
      results.push({
        channelId: channel.id,
        channelTitle: channel.title || channel.id,
        videoId: video.id,
        title: video.title || video.id,
        published: video.published || '',
        duration: video.duration || '',
        timestamp: match.timestamp,
        seconds: match.seconds,
        snippet: makeSnippet(match.text, terms),
        matchCount: match.matchCount,
        score: match.score,
      });
    }
  }

  results.sort((a, b) =>
    b.score - a.score || a.title.localeCompare(b.title) || a.videoId.localeCompare(b.videoId));
  const total = results.length;
  const visible = results.slice(0, limit).map(({ score, ...result }) => result);
  return { query: cleanText(query), total, truncated: total > visible.length, results: visible };
}

module.exports = { parseTranscript, searchCorpus, timestampToSeconds };
