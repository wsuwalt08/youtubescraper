const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseTranscript, searchCorpus, timestampToSeconds } = require('./search');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ytr-search-'));

function writeChannel(id, title, videos) {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'transcripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'videos.json'), JSON.stringify(videos, null, 2));
  return dir;
}

function writeTranscript(channelId, videoId, body) {
  fs.writeFileSync(
    path.join(root, channelId, 'transcripts', `${videoId}.md`),
    `# Video title\n\n- Video: https://www.youtube.com/watch?v=${videoId}\n- Published: today\n- Duration: 2:00\n\n${body}\n`
  );
}

(async () => {
try {
  assert.equal(timestampToSeconds('0:00'), 0);
  assert.equal(timestampToSeconds('12:34'), 754);
  assert.equal(timestampToSeconds('1:02:03'), 3723);

  assert.deepEqual(parseTranscript('[0:00] First block\n\n[1:02] Second block'), [
    { timestamp: '0:00', seconds: 0, text: 'First block' },
    { timestamp: '1:02', seconds: 62, text: 'Second block' },
  ]);
  assert.deepEqual(parseTranscript(
    '# Meeting at [9:59]\n\n- Video: https://youtube.test\n- Published: today\n- Duration: 2:00\n\n[0:10] Actual transcript'
  ), [{ timestamp: '0:10', seconds: 10, text: 'Actual transcript' }]);

  const first = 'UCfirst00000000000000000';
  const second = 'UCsecond0000000000000000';
  writeChannel(first, 'First Channel', [
    { id: 'videoone001', title: 'Automation basics', published: 'today', duration: '2:00', transcript: true },
    { id: 'titleonly03', title: 'Automation only in title', transcript: true },
    { id: 'missing0001', title: 'Missing file', transcript: true },
  ]);
  writeChannel(second, 'Second Channel', [
    { id: 'videotwo002', title: 'Advanced workflows', published: 'yesterday', duration: '3:00', transcript: true },
  ]);
  fs.writeFileSync(path.join(root, 'channels.json'), JSON.stringify([
    { id: first, title: 'First Channel' },
    { id: second, title: 'Second Channel' },
  ]));
  writeTranscript(first, 'videoone001', '[0:00] General introduction\n\n[1:05] Build an automation system with reliable tools.');
  writeTranscript(first, 'titleonly03', '[0:00] General introduction without the requested subject.');
  writeTranscript(second, 'videotwo002', '[0:15] Automation can improve a research workflow.');

  await assert.rejects(
    () => searchCorpus(root, { query: '!!', limit: 30 }),
    error => error.status === 400
  );

  let result = await searchCorpus(root, { query: 'AUTOMATION', limit: 30 });
  assert.equal(result.total, 2);
  assert.equal(result.results.length, 2);
  assert.equal(result.results[0].videoId, 'videoone001');
  assert.equal(result.results[0].timestamp, '1:05');
  assert.equal(result.results[0].seconds, 65);
  assert.match(result.results[0].snippet, /automation system/i);

  result = await searchCorpus(root, { query: 'automation reliable', limit: 30 });
  assert.equal(result.total, 1);
  assert.equal(result.results[0].channelTitle, 'First Channel');

  result = await searchCorpus(root, { query: 'automation', channelId: second, limit: 30 });
  assert.equal(result.total, 1);
  assert.equal(result.results[0].videoId, 'videotwo002');

  result = await searchCorpus(root, { query: 'automation', limit: 1 });
  assert.equal(result.total, 2);
  assert.equal(result.results.length, 1);
  assert.equal(result.truncated, true);

  // Cached transcript parsing must refresh when a file changes.
  writeTranscript(second, 'videotwo002', '[2:10] A completely different topic.');
  result = await searchCorpus(root, { query: 'automation', limit: 30 });
  assert.equal(result.total, 1);

  console.log('ok — transcript search checks passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
})().catch(error => {
  console.error(error);
  process.exit(1);
});
