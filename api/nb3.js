// Nano Banana 3 via Vercel AI Gateway, so the key stays on the server (env AI_GATEWAY_API_KEY).
// Body: { content: [...] } = the user message parts (text / image_url). The page is behind the password middleware.
export async function POST(request) {
  const { content } = await request.json().catch(() => ({}));
  if (!Array.isArray(content) || !content.length || content.length > 4) return Response.json({ error: { message: 'bad request' } }, { status: 400 });
  const r = await fetch('https://ai-gateway.vercel.sh/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.AI_GATEWAY_API_KEY}` },
    body: JSON.stringify({ model: 'google/gemini-nano-banana-3', modalities: ['text', 'image'], messages: [{ role: 'user', content }] }),
  });
  // streamed through: a 2K PNG as base64 can exceed the 4.5 MB limit of a buffered function response
  return new Response(r.body, { status: r.status, headers: { 'Content-Type': r.headers.get('Content-Type') ?? 'application/json' } });
}
