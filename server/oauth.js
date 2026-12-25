import { createHash, randomBytes } from 'node:crypto';
import { getSetting, q, seal, setSetting, unseal } from './db.js';

const TOKEN_URL = process.env.MAILROOM_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const waiting = new Map(); // state -> { verifier, redirect, at }
const tokens = new Map();  // account id -> { token, until }

export const oauthReady = () => !!getSetting('oauth');
export function saveOauthClient(id, secret) { setSetting('oauth', seal({ id: id.trim(), secret: secret.trim() })); }
const client = () => { const c = getSetting('oauth'); if (!c) throw new Error('Google sign-in is not set up yet.'); return unseal(c); };

export function startUrl(redirect, hint) {
  const state = randomBytes(24).toString('base64url'), verifier = randomBytes(48).toString('base64url');
  for (const [k, v] of waiting) if (Date.now() - v.at > 600_000) waiting.delete(k);
  waiting.set(state, { verifier, redirect, at: Date.now() });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: client().id, redirect_uri: redirect, response_type: 'code', scope: 'https://mail.google.com/ openid email',
    access_type: 'offline', prompt: 'consent select_account', state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), ...(hint ? { login_hint: hint } : {}),
  });
}
async function post(params) {
  const { id, secret } = client();
  const r = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ client_id: id, client_secret: secret, ...params }), signal: AbortSignal.timeout(20_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.error === 'invalid_grant' ? 'Google sign-in has expired for this account. Sign in again.' : `Google sign-in failed: ${j.error_description || j.error || r.status}`);
    e.needsLogin = j.error === 'invalid_grant' || j.error === 'invalid_client';
    throw e;
  }
  return j;
}
export async function finish(state, code) {
  const w = waiting.get(state);
  waiting.delete(state);
  if (!w || Date.now() - w.at > 600_000) throw new Error('This sign-in link is no longer valid. Start again from Mailroom.');
  const t = await post({ grant_type: 'authorization_code', code, redirect_uri: w.redirect, code_verifier: w.verifier });
  if (!t.scope?.split(' ').includes('https://mail.google.com/')) throw new Error('Gmail access was not ticked on the Google page. Try again and tick it.');
  if (!t.refresh_token) throw new Error('Google did not send a lasting sign-in. Try again.');
  // Straight from Google over TLS, so the ID token's contents can be trusted.
  const { email } = JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url').toString());
  return { email, refresh: t.refresh_token, access: t.access_token };
}
export async function accessTokenFor(account) {
  const c = tokens.get(account.id);
  if (c && c.until > Date.now()) return c.token;
  const t = await post({ grant_type: 'refresh_token', refresh_token: unseal(account.secret).refresh });
  tokens.set(account.id, { token: t.access_token, until: Date.now() + (t.expires_in - 120) * 1000 });
  return t.access_token;
}
export const forgetToken = (id) => tokens.delete(id);
export const accountExists = (email) => q('SELECT * FROM accounts WHERE email = ?').get(email);
