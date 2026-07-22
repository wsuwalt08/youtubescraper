const express = require('express');
const fs = require('fs');
const path = require('path');
const { summarize } = require('./summarize');
const { searchCorpus } = require('./search');

const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');

const readJSON = (p, fallback) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
};
const writeJSON = (p, obj) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
};

const channelsFile = () => path.join(DATA, 'channels.json');
const videosFile = id => path.join(DATA, id, 'videos.json');
const transcriptFile = (id, vid) => path.join(DATA, id, 'transcripts', vid + '.md');

// ids come from URLs — keep them out of path traversal
const SAFE_ID = /^[\w-]+$/;

function createApp(yt) {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public')));

  app.param('id', (req, res, next, id) =>
    SAFE_ID.test(id) ? next() : res.status(400).json({ error: 'bad channel id' }));
  app.param('videoId', (req, res, next, vid) =>
    SAFE_ID.test(vid) ? next() : res.status(400).json({ error: 'bad video id' }));

  const jobs = {}; // channelId -> { running, done, total, errors }

  app.get('/api/channels', (req, res) => res.json(readJSON(channelsFile(), [])));

  app.get('/api/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const channelId = typeof req.query.channelId === 'string' ? req.query.channelId : '';
    const rawLimit = req.query.limit;
    if (query.length < 2 || query.length > 200) {
      return res.status(400).json({ error: 'q must be between 2 and 200 characters' });
    }
    if (channelId && !SAFE_ID.test(channelId)) {
      return res.status(400).json({ error: 'bad channel id' });
    }
    if (rawLimit !== undefined && (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit))) {
      return res.status(400).json({ error: 'limit must be an integer between 1 and 100' });
    }
    const limit = rawLimit === undefined ? 30 : Number(rawLimit);
    if (limit < 1 || limit > 100) {
      return res.status(400).json({ error: 'limit must be an integer between 1 and 100' });
    }
    try {
      res.json(await searchCorpus(DATA, { query, channelId: channelId || undefined, limit }));
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message });
    }
  });

  // Scan (or rescan) a channel: resolve URL, enumerate all uploads, persist metadata.
  app.post('/api/channels', async (req, res) => {
    const { url } = req.body || {};
    if (!url) return res.status(400).json({ error: 'url required' });
    try {
      const ch = await yt.resolveChannel(url);
      const fresh = await yt.listVideos(ch.id);
      const existing = readJSON(videosFile(ch.id), []);
      const done = new Set(existing.filter(v => v.transcript).map(v => v.id));
      const videos = fresh.map(v => ({ ...v, transcript: done.has(v.id) }));
      writeJSON(videosFile(ch.id), videos);

      const channels = readJSON(channelsFile(), []).filter(c => c.id !== ch.id);
      channels.unshift({ ...ch, url, videoCount: videos.length, scannedAt: new Date().toISOString() });
      writeJSON(channelsFile(), channels);
      res.json(channels[0]);
    } catch (e) {
      res.status(502).json({ error: e.message });
    }
  });

  app.get('/api/channels/:id/videos', (req, res) =>
    res.json(readJSON(videosFile(req.params.id), [])));

  // Kick off (idempotent) sequential transcript fetch for every video that lacks one.
  app.post('/api/channels/:id/transcripts', (req, res) => {
    const id = req.params.id;
    const videos = readJSON(videosFile(id), []);
    if (!videos.length) return res.status(404).json({ error: 'channel not scanned' });
    if (jobs[id]?.running) return res.json(jobs[id]);

    const pending = videos.filter(v => !v.transcript && !v.noTranscript);
    const job = jobs[id] = { running: pending.length > 0, done: 0, total: pending.length, errors: [] };
    (async () => {
      for (const v of pending) {
        try {
          const text = await yt.fetchTranscript(v.id);
          const p = transcriptFile(id, v.id);
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p,
            `# ${v.title}\n\n- Video: https://www.youtube.com/watch?v=${v.id}\n- Published: ${v.published || '?'}\n- Duration: ${v.duration || '?'}\n\n${text}\n`);
          v.transcript = true;
        } catch (e) {
          // Only a confirmed absence of captions is permanent. Network,
          // rate-limit, and parser failures stay pending so the user can retry.
          if (e.code === 'NO_CAPTIONS') v.noTranscript = true;
          else delete v.noTranscript;
          job.errors.push({ id: v.id, title: v.title, error: e.message, code: e.code || 'FETCH_FAILED' });
        }
        job.done++;
        writeJSON(videosFile(id), videos);
        await new Promise(r => setTimeout(r, 500)); // be polite to YouTube
      }
      job.running = false;
    })();
    res.json(job);
  });

  app.get('/api/channels/:id/progress', (req, res) =>
    res.json(jobs[req.params.id] || { running: false, done: 0, total: 0, errors: [] }));

  app.get('/api/channels/:id/videos/:videoId/transcript', (req, res) => {
    const p = transcriptFile(req.params.id, req.params.videoId);
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'no transcript' });
    res.type('text/markdown; charset=utf-8').send(fs.readFileSync(p, 'utf8'));
  });

  // Everything as one markdown file — ready to drop into an LLM or notes app.
  app.get('/api/channels/:id/export', (req, res) => {
    const id = req.params.id;
    const dir = path.join(DATA, id, 'transcripts');
    const videos = readJSON(videosFile(id), []);
    const parts = videos
      .filter(v => v.transcript && fs.existsSync(transcriptFile(id, v.id)))
      .map(v => fs.readFileSync(transcriptFile(id, v.id), 'utf8'));
    if (!parts.length) return res.status(404).json({ error: 'no transcripts yet' });
    res.type('text/markdown; charset=utf-8')
      .set('Content-Disposition', `attachment; filename="${id}-transcripts.md"`)
      .send(parts.join('\n\n---\n\n'));
  });

  app.post('/api/channels/:id/videos/:videoId/summarize', async (req, res) => {
    const p = transcriptFile(req.params.id, req.params.videoId);
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'fetch the transcript first' });
    try {
      res.json({ summary: await summarize(fs.readFileSync(p, 'utf8'), { videoId: req.params.videoId }) });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message });
    }
  });

  return app;
}

if (require.main === module) {
  const app = createApp(require('./youtube'));
  const port = process.env.PORT || 3100;
  app.listen(port, () => console.log(`yt-research → http://localhost:${port}`));
}

module.exports = createApp;
