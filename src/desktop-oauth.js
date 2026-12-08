import { sealSession, openSession } from './session.js';

const purpose = 'resumis-desktop-oauth';
const ticketPurpose = purpose + '-ticket';
const cookie = '__Host-resumis-desktop';
const keyPattern = /^[\w-]{43}$/;
const tokenUrl = { github: 'https://github.com/login/oauth/access_token', google: 'https://oauth2.googleapis.com/token' };
const authorizeUrl = { github: 'https://github.com/login/oauth/authorize', google: 'https://accounts.google.com/o/oauth2/v2/auth' };
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const redirect = (url, value) => new Response(null, { status: 302, headers: {
  Location: url.toString(), 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
  'Set-Cookie': cookie + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + (value ? 600 : 0),
} });

export async function desktopOAuth(request, env, fetcher) {
  const url = new URL(request.url);
  let route = /^\/desktop\/(github|google)\/(status|start|callback|exchange|refresh)$/.exec(url.pathname);
  if (url.pathname === '/auth/callback' && url.searchParams.get('state')?.startsWith('desktop.')) route = ['', 'github', 'callback'];
  if (!route) return null;
  const [, provider, action] = route;
  const id = env[provider.toUpperCase() + '_CLIENT_ID'];
  const secret = env[provider.toUpperCase() + '_CLIENT_SECRET'];
  if (!id || !secret || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32) return json({ error: 'The publisher has not configured ' + provider + ' sign-in.' }, 503);
  const callback = url.origin + (provider === 'github' ? '/auth/callback' : '/desktop/google/callback');
  const isPost = ['exchange', 'refresh'].includes(action);
  if (request.method !== (isPost ? 'POST' : 'GET')) return json({ error: 'Method not allowed' }, 405);
  if (action === 'status') return json({ ready: true });
  if (action === 'start') {
    const port = Number(url.searchParams.get('port'));
    const state = url.searchParams.get('state');
    const challenge = url.searchParams.get('challenge');
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || !keyPattern.test(state) || !keyPattern.test(challenge)) return json({ error: 'Invalid authorization request' }, 400);
    const nonce = 'desktop.' + crypto.randomUUID();
    const auth = { provider, port, state, challenge, nonce, until: Date.now() + 600000 };
    const target = new URL(authorizeUrl[provider]);
    target.search = new URLSearchParams({ client_id: id, redirect_uri: callback, state: nonce, response_type: 'code',
      code_challenge: challenge, code_challenge_method: 'S256', scope: provider === 'github' ? 'repo' : 'https://www.googleapis.com/auth/drive.file',
      ...(provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : {}) });
    return redirect(target, await sealSession(auth, env.SESSION_SECRET, Date.now(), purpose));
  }
  if (action === 'callback') {
    const value = (request.headers.get('Cookie') || '').split(';').map(c => c.trim()).find(c => c.startsWith(cookie + '='))?.slice(cookie.length + 1);
    const auth = await openSession(value, env.SESSION_SECRET, Date.now(), purpose);
    if (auth.provider !== provider || auth.until < Date.now() || auth.nonce !== url.searchParams.get('state')) return json({ error: 'Authorization expired or invalid' }, 400);
    const target = new URL('http://127.0.0.1:' + auth.port + '/callback');
    target.searchParams.set('state', auth.state);
    const code = url.searchParams.get('code');
    if (!code || url.searchParams.has('error')) target.searchParams.set('error', 'Authorization was declined.');
    else target.searchParams.set('ticket', await sealSession({ code, provider, challenge: auth.challenge, until: Date.now() + 90000 }, env.SESSION_SECRET, Date.now(), ticketPurpose));
    return redirect(target, '');
  }
  if (request.headers.has('Origin') || !request.headers.get('Content-Type')?.startsWith('application/json')) return json({ error: 'Invalid request' }, 400);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const params = new URLSearchParams({ client_id: id, client_secret: secret });
  if (action === 'exchange') {
    const ticket = await openSession(body?.ticket, env.SESSION_SECRET, Date.now(), ticketPurpose);
    if (ticket.provider !== provider || ticket.until < Date.now() || !keyPattern.test(body?.verifier)) return json({ error: 'Invalid ticket' }, 400);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/=+$/, '').replaceAll('+','-').replaceAll('/','_');
    if (challenge !== ticket.challenge) return json({ error: 'Invalid verifier' }, 400);
    for (const [k,v] of Object.entries({ code: ticket.code, code_verifier: body.verifier, redirect_uri: callback, grant_type: 'authorization_code' })) params.set(k,v);
  } else {
    if (typeof body?.refresh_token !== 'string' || !body.refresh_token) return json({ error: 'Missing refresh token' }, 400);
    params.set('grant_type','refresh_token');
    params.set('refresh_token',body.refresh_token);
  }
  const response = await fetcher(tokenUrl[provider], { method: 'POST', headers: { Accept: 'application/json' }, body: params });
  const result = await response.json();
  if (!response.ok || !result.access_token) return json({ error: 'Authorization failed. Connect your account again.' }, 401);
  return json({ access_token: result.access_token, refresh_token: result.refresh_token, expires_in: result.expires_in });
}
