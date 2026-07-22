const assert = require('assert');
const { fetchCaptionTranscript, normalizeVideo } = require('./youtube');

(async () => {
  const lockupVideo = normalizeVideo({
    type: 'LockupView',
    content_id: 'HGCHgD4uGgY',
    metadata: {
      title: { text: '8 Claude Loops to Build 10x Faster' },
      metadata: {
        metadata_rows: [{
          metadata_parts: [
            { text: { text: '2.8K views' } },
            { text: { text: '7 hours ago' } },
          ],
        }],
      },
    },
    content_image: {
      overlays: [{
        type: 'ThumbnailBottomOverlayView',
        badges: [{ text: '17:11' }],
      }],
    },
  });
  assert.deepEqual(lockupVideo, {
    id: 'HGCHgD4uGgY',
    title: '8 Claude Loops to Build 10x Faster',
    published: '7 hours ago',
    duration: '17:11',
  });

  const calls = [];
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });

    if (String(url).includes('/watch?')) {
      return new Response(
        '<script>"INNERTUBE_API_KEY":"test-key"</script>',
        { status: 200 }
      );
    }

    if (String(url).includes('/youtubei/v1/player')) {
      return Response.json({
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [
              {
                baseUrl: 'https://captions.test/timedtext?fmt=srv3',
                languageCode: 'en',
                name: { simpleText: 'English' },
              },
            ],
          },
        },
      });
    }

    if (String(url).startsWith('https://captions.test/timedtext')) {
      return Response.json({
        events: [
          {
            tStartMs: 0,
            dDurationMs: 1000,
            segs: [{ utf8: 'Hello ' }, { utf8: 'world' }],
          },
          {
            tStartMs: 61_000,
            dDurationMs: 1000,
            segs: [{ utf8: 'Later' }],
          },
        ],
      });
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const text = await fetchCaptionTranscript('aircAruvnKk', fakeFetch);

  assert.equal(text, '[0:00] Hello world\n\n[1:01] Later');
  assert.equal(calls.length, 3);
  assert.match(calls[1].url, /youtubei\/v1\/player\?key=test-key/);
  assert.match(calls[2].url, /fmt=json3/);
  assert.equal(calls[2].options.headers.Referer, 'https://www.youtube.com/');

  const noCaptionFetch = async (url) => {
    if (String(url).includes('/watch?')) {
      return new Response('"INNERTUBE_API_KEY":"test-key"', { status: 200 });
    }
    return Response.json({
      captions: {
        playerCaptionsTracklistRenderer: { captionTracks: [] },
      },
    });
  };
  await assert.rejects(
    () => fetchCaptionTranscript('bbbbbbbbbbb', noCaptionFetch),
    error => error.code === 'NO_CAPTIONS'
  );

  console.log('ok — caption transcript checks passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
