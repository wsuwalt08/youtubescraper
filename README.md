# yt-research

Point it at a YouTube channel, inventory every upload, pull transcripts for all
of them, and export the lot as one markdown file for research. No YouTube API
key needed (uses [youtubei.js](https://github.com/LuanRT/YouTube.js)).

## Run

```bash
npm install
npm start        # → http://localhost:3100
```

Runs on port 3100 by default (3000 tends to be taken by other local apps);
set `PORT` to override.

Paste a channel URL (`youtube.com/@handle`, `/channel/UC…`, `/c/…`), hit
**Scan channel**, then **Fetch all transcripts**. Videos without captions are
marked `—` and skipped. **Export .md** downloads every transcript as a single
markdown file, ready to drop into notes or an LLM.

Use **Search every transcript** to find passages across the whole local library,
or scope a search to one channel. Results link to the exact timestamp on
YouTube. Searches require at least two characters and return the 30 highest
ranked matching videos.

Everything persists as plain files under `data/` (gitignored):

```
data/channels.json                    scanned channels
data/<channelId>/videos.json          video inventory + transcript status
data/<channelId>/transcripts/<id>.md  one markdown file per video
```

## Test

```bash
npm test         # API self-check with a fake YouTube layer, no network
```

## Ponytail

This project follows the [ponytail](https://github.com/DietrichGebert/ponytail)
minimalism ruleset. To enable the plugin in your own Claude Code, run these as
two separate prompts:

```
/plugin marketplace add DietrichGebert/ponytail
/plugin install ponytail@ponytail
```

## Summarization (not wired up yet)

`summarize.js` is a stub. When you have an Anthropic API key:
`npm install @anthropic-ai/sdk`, set `ANTHROPIC_API_KEY`, and implement
`summarize(transcriptMarkdown, meta)` there — the
`POST /api/channels/:id/videos/:videoId/summarize` route already exists.
