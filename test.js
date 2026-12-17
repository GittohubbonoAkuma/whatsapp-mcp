import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openStore } from './store.js';
import { toRow } from './whatsapp.js';
import { createApp, CLAUDE_CALLBACK } from './server.js';

const PICKED = '1@g.us', OTHER = '2@g.us';

test('sign-in, group limits and tools over real HTTP', async t => {
  const store = openStore(':memory:');
  store.allow(PICKED, 'Picked');
  const row = (group, id, text, ts) => ({ group, id, sender: 'Ana', text, ts, from_me: false });
  store.save(row(PICKED, 'a', 'lunch at 100% noon', 1000));
  store.save(row(PICKED, 'b', 'see you', 2000));
  store.save(row(OTHER, 'c', 'secret', 1500));
  const wa = { isOpen: () => true };
  const app = createApp({ store, wa, publicUrl: 'http://localhost', password: 'pw' });
  const http = app.listen(0, '127.0.0.1');
  await new Promise(r => http.once('listening', r));
  t.after(() => { http.close(); http.closeAllConnections(); store.close(); });
  const base = `http://127.0.0.1:${http.address().port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', body: new URLSearchParams(body), redirect: 'manual' });
  const register = uri => fetch(`${base}/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [uri], token_endpoint_auth_method: 'none' }),
  });

  const noToken = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noToken.status, 401);
  assert.match(noToken.headers.get('www-authenticate'), /resource_metadata=/);
  assert.equal((await register('https://evil.example/cb')).status, 400);
  const { client_id } = await (await register(CLAUDE_CALLBACK)).json();

  const verifier = 'v'.repeat(50);
  const params = {
    client_id, redirect_uri: CLAUDE_CALLBACK, response_type: 'code', state: '"><script>',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  };
  const page = await (await fetch(`${base}/authorize?${new URLSearchParams(params)}`)).text();
  assert.ok(page.includes('type="password"') && !page.includes('"><script>'));
  assert.equal((await post('/authorize', { ...params, password: 'nope' })).status, 401);
  const getCode = async () => {
    const location = new URL((await post('/authorize', { ...params, password: 'pw' })).headers.get('location'));
    assert.equal(location.origin + location.pathname, CLAUDE_CALLBACK);
    assert.equal(location.searchParams.get('state'), params.state);
    return location.searchParams.get('code');
  };
  const exchange = (code, code_verifier) => post('/token', { grant_type: 'authorization_code', client_id, code, code_verifier, redirect_uri: CLAUDE_CALLBACK });
  assert.equal((await exchange(await getCode(), 'w'.repeat(50))).status, 400);
  const code = await getCode();
  const first = await (await exchange(code, verifier)).json();
  assert.equal((await exchange(code, verifier)).status, 400, 'a code works once');
  const refresh = () => post('/token', { grant_type: 'refresh_token', client_id, refresh_token: first.refresh_token });
  const { access_token } = await (await refresh()).json();
  assert.equal((await refresh()).status, 400, 'a refresh token works once');

  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${access_token}` } } }));
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
  };

  assert.deepEqual((await call('list_groups')).groups, [{ id: PICKED, name: 'Picked' }]);
  assert.deepEqual((await call('read_messages', { group: PICKED })).map(m => m.id), ['a', 'b']);
  assert.deepEqual((await call('read_messages', { group: PICKED, before: new Date(2000_000).toISOString() })).map(m => m.id), ['a']);
  assert.ok((await call('read_messages', { group: OTHER })).error);
  assert.deepEqual((await call('search_messages', { query: '100%', group: PICKED })).map(m => m.id), ['a']);
  assert.deepEqual(await call('search_messages', { query: 'secret', group: PICKED }), []);
  assert.ok((await call('search_messages', { query: 'secret', group: OTHER })).error);
  assert.ok((await call('search_messages', { query: 'secret' })).error);

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['list_groups', 'read_messages', 'search_messages']);
});

test('WhatsApp messages become rows; private chats and reactions do not', () => {
  const msg = (message, remoteJid = PICKED) => ({ key: { remoteJid, id: 'x', participant: '555@lid' }, message, messageTimestamp: 5, pushName: 'Ana' });
  assert.deepEqual(toRow(msg({ conversation: 'hi' })), { group: PICKED, id: 'x', sender: 'Ana', text: 'hi', ts: 5, from_me: false });
  assert.equal(toRow(msg({ extendedTextMessage: { text: 'link' } })).text, 'link');
  assert.equal(toRow(msg({ ephemeralMessage: { message: { imageMessage: { caption: 'cat' } } } })).text, '[image] cat');
  assert.equal(toRow(msg({ conversation: 'hi' }, '555@s.whatsapp.net')), undefined);
  assert.equal(toRow(msg({ reactionMessage: { text: '👍' } })), undefined);
});
