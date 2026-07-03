// Self-check: full API flow with a fake YouTube layer (no network).
// Run: npm test
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ytr-test-'));
const createApp = require('./server');

const fakeYt = {
  resolveChannel: async url => {
    if (!url.includes('youtube.com')) throw new Error('Not a channel URL: ' + url);
    return { id: 'UCfake000000000000000000', title: 'Fake Channel' };
  },
  listVideos: async () => [
    { id: 'aaaaaaaaaaa', title: 'Has captions', published: '1 day ago', duration: '1:00' },
    { id: 'bbbbbbbbbbb', title: 'No captions', published: '2 days ago', duration: '2:00' },
  ],
  fetchTranscript: async id => {
    if (id === 'bbbbbbbbbbb') throw new Error('no transcript available');
    return '[0:00] hello world transcript';
  },
};

const server = createApp(fakeYt).listen(0, async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, p, body) => {
    const r = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() };
  };

  try {
    // scan
    let r = await api('POST', '/api/channels', { url: 'https://www.youtube.com/@fake' });
    assert.equal(r.status, 200);
    assert.equal(r.body.videoCount, 2);
    const ch = r.body.id;

    r = await api('POST', '/api/channels', { url: 'not-a-url' });
    assert.equal(r.status, 502);

    r = await api('GET', `/api/channels/${ch}/videos`);
    assert.equal(r.body.length, 2);
    assert.equal(r.body[0].transcript, false);

    // transcripts
    r = await api('POST', `/api/channels/${ch}/transcripts`);
    assert.equal(r.body.total, 2);
    while ((await api('GET', `/api/channels/${ch}/progress`)).body.running)
      await new Promise(res => setTimeout(res, 50));
    r = await api('GET', `/api/channels/${ch}/progress`);
    assert.equal(r.body.done, 2);
    assert.equal(r.body.errors.length, 1); // the captionless one

    r = await api('GET', `/api/channels/${ch}/videos/aaaaaaaaaaa/transcript`);
    assert.equal(r.status, 200);
    assert.ok(r.body.includes('hello world transcript'));
    r = await api('GET', `/api/channels/${ch}/videos/bbbbbbbbbbb/transcript`);
    assert.equal(r.status, 404);

    // persistence flags survived
    r = await api('GET', `/api/channels/${ch}/videos`);
    assert.equal(r.body.find(v => v.id === 'aaaaaaaaaaa').transcript, true);
    assert.equal(r.body.find(v => v.id === 'bbbbbbbbbbb').noTranscript, true);

    // export + stub + traversal guard
    r = await api('GET', `/api/channels/${ch}/export`);
    assert.equal(r.status, 200);
    r = await api('POST', `/api/channels/${ch}/videos/aaaaaaaaaaa/summarize`);
    assert.equal(r.status, 501);
    r = await api('GET', `/api/channels/..%2F..%2Fetc/videos`);
    assert.equal(r.status, 400);

    console.log('ok — all checks passed');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.close();
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  }
});
