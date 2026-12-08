import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { desktopOAuth } from '../src/desktop-oauth.js';

for (const provider of ['github', 'google']) {
  test(provider + ' desktop callback requires browser state and the desktop verifier', async () => {
    const origin = 'https://example.org';
    const base = origin + '/desktop/' + provider;
    const env = { SESSION_SECRET: 'test-session-secret-at-least-32-characters',
      [provider.toUpperCase() + '_CLIENT_ID']: 'test-client', [provider.toUpperCase() + '_CLIENT_SECRET']: 'test-secret' };
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(32).toString('base64url');
    const request = (url, options) => desktopOAuth(new Request(url, options), env, async (_, options) => {
      assert.equal(options.body.get('code_verifier'), verifier);
      assert.equal(options.body.get('code'), 'consent-code');
      return Response.json({ access_token: 'access' });
    });
    const start = await request(base + '/start?' + new URLSearchParams({ port: '54000', state,
      challenge: createHash('sha256').update(verifier).digest('base64url') }));
    const auth = new URL(start.headers.get('Location'));
    const callback = new URL(auth.searchParams.get('redirect_uri'));
    callback.search = new URLSearchParams({ code: 'consent-code', state: auth.searchParams.get('state') });
    assert.equal((await request(callback)).status, 400);
    const redirect = await request(callback, { headers: { Cookie: start.headers.get('Set-Cookie').split(';')[0] } });
    const local = new URL(redirect.headers.get('Location'));
    assert.equal(local.origin, 'http://127.0.0.1:54000');
    assert.equal(local.searchParams.get('state'), state);
    const exchange = verifier => request(base + '/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: local.searchParams.get('ticket'), verifier }) });
    assert.equal((await exchange(state)).status, 400);
    assert.equal((await (await exchange(verifier)).json()).access_token, 'access');
  });
}
