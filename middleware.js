// Whole site behind one password (env SITE_PASSWORD), as HTTP Basic auth: the browser asks once and then sends it
// with every request, including the model files, the module imports and /api/nb3. Any user name works.
export default function middleware(request) {
  const pw = process.env.SITE_PASSWORD;
  if (!pw) return new Response('SITE_PASSWORD ist auf Vercel nicht gesetzt.', { status: 500 });
  const [scheme, b64] = (request.headers.get('authorization') ?? '').split(' ');
  if (scheme === 'Basic' && b64) {
    const given = atob(b64).split(':').slice(1).join(':');
    if (given === pw) return; // nothing returned: the request goes on to the file or function
  }
  return new Response('Passwort nötig.', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Licht", charset="UTF-8"' } });
}
