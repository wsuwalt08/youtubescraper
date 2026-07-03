// Stub: no LLM configured yet. When you have an Anthropic API key, implement this
// with `npm install @anthropic-ai/sdk`, read ANTHROPIC_API_KEY from the env, and
// return summary markdown for the given transcript. The server route already exists.
async function summarize(_transcriptMarkdown, _meta) {
  throw Object.assign(
    new Error('Summarization not configured. Set ANTHROPIC_API_KEY and implement summarize.js.'),
    { status: 501 }
  );
}

module.exports = { summarize };
