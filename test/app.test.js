import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../server/app.js';
import { createClock } from '../server/clock.js';
import { openDb } from '../server/db.js';
import { createNotifier, createScheduler, isValidSubscription } from '../server/notify.js';
import { parsePath, toPath } from '../public/routes.js';
import { addDays, stats } from '../public/stats.js';

const challenge = { start: '2027-01-01', end: '2027-12-31' };

function subscription(id = 'a') {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint: `https://web.push.apple.com/${id}`, keys: {
    p256dh: ecdh.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } };
}

async function setup(t, time) {
  const ctx = { now: new Date(time), sent: [], pushError: null };
  const db = openDb(':memory:');
  const clock = createClock({ now: () => ctx.now });
  const notifier = createNotifier({ db, publicUrl: 'https://example.com', telegram: null, sendPush: async (sub, body) => {
    if (ctx.pushError) throw ctx.pushError;
    ctx.sent.push(JSON.parse(body));
  } });
  const app = createApp({ db, clock, challenge, publicUrl: 'http://x', notifier, telegram: null });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const client = () => {
    let cookie = '';
    return async (method, path, body = {}) => {
      const res = await fetch(`http://localhost:${server.address().port}/api${path}`, {
        method, headers: { cookie, 'content-type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body),
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, ...(await res.json()) };
    };
  };
  return Object.assign(ctx, { origin: `http://localhost:${server.address().port}`, db, client, tick: createScheduler({ db, clock, notifier, challenge }).tick });
}
const mine = (state) => state.members.find((m) => m.id === state.me);

test('Serie: heute offen unterbricht nicht, ein verpasster Tag schon', () => {
  const s = (entries, today, joined = '2026-12-20') => stats({ joined, entries }, { ...challenge, today });
  const e = { '2027-01-01': [10, 0], '2027-01-03': [null, 0], '2027-01-04': [30, 1] };
  assert.deepEqual(s(e, '2027-01-05'), { done: 3, total: 40, best: 30, longest: 2, streak: 2, missed: ['2027-01-02'] });
  assert.equal(s(e, '2027-01-06').streak, 0);
  assert.deepEqual(s({}, '2026-12-27').missed, []);
  assert.deepEqual(s({}, '2027-03-10', '2027-03-09').missed, ['2027-03-09']);
  assert.equal(s({}, '2028-02-01').missed.length, 365);
  assert.equal(addDays('2027-03-28', 1), '2027-03-29');
});

test('Gruppe: gründen, beitreten, abhaken, gegenseitig sehen', async (t) => {
  const ctx = await setup(t, '2027-01-03T10:00:00Z');
  const anna = ctx.client(), ben = ctx.client();
  assert.equal((await anna('GET', '/state')).status, 401);
  let a = await anna('POST', '/register', { name: 'Anna', password: 'geheim123', groupName: 'Die Fünf' });
  assert.equal(a.status, 201);
  assert.equal((await ben('POST', '/register', { name: 'anna', password: 'geheim123', code: a.groups[0].code })).status, 409);
  assert.equal((await ben('POST', '/register', { name: 'Ben', password: 'geheim123', code: 'FALSCH' })).status, 404);
  await ben('POST', '/register', { name: 'Ben', password: 'geheim123', code: a.groups[0].code.toLowerCase() });

  assert.equal((await anna('PUT', '/entries/2027-01-03', { done: true })).status, 200);
  await anna('PUT', '/entries/2027-01-03', { done: true, count: 25 });
  await anna('PUT', '/entries/2027-01-02', { done: true, count: 5 });
  const b = await ben('GET', '/state');
  assert.deepEqual(b.members[0].entries, { '2027-01-02': [5, 1], '2027-01-03': [25, 0] });
  assert.ok(!JSON.stringify(b).includes('password'));

  for (const [day, body] of [['2027-01-04', { done: true }], ['2026-12-31', { done: true }], ['2027-02-30', { done: true }],
    ['2027-01-03', { done: true, count: -1 }], ['2027-01-03', { done: true, count: 1.5 }], ['2027-01-03', {}]]) {
    assert.equal((await anna('PUT', `/entries/${day}`, body)).status, 400);
  }
  a = await anna('PUT', '/entries/2027-01-03', { done: false });
  assert.deepEqual(Object.keys(mine(a).entries), ['2027-01-02']);
});

test('Anmelden, falsches Passwort, abmelden, Konto löschen', async (t) => {
  const ctx = await setup(t, '2027-01-03T10:00:00Z');
  const c = ctx.client(), other = ctx.client();
  await c('POST', '/register', { name: 'Änne', password: 'geheim123', groupName: 'Team' });
  assert.equal((await other('POST', '/login', { name: 'Änne', password: 'falsch' })).status, 401);
  assert.equal((await other('POST', '/login', { name: 'änne', password: 'geheim123' })).status, 200);
  await c('POST', '/logout');
  assert.equal((await c('GET', '/state')).status, 401);
  await other('DELETE', '/account');
  assert.equal(ctx.db.prepare('SELECT count(*) n FROM groups').get().n, 0);
});

test('Admin: Link für neues Passwort, einmalig, befristet, nur für die eigene Gruppe', async (t) => {
  const ctx = await setup(t, '2027-01-03T10:00:00Z');
  const anna = ctx.client(), ben = ctx.client(), fremd = ctx.client(), handy = ctx.client();
  const a = await anna('POST', '/register', { name: 'Anna', password: 'geheim123', groupName: 'Team' });
  const b = await ben('POST', '/register', { name: 'Ben', password: 'geheim123', code: a.groups[0].code });
  const f = await fremd('POST', '/register', { name: 'Fremd', password: 'geheim123', groupName: 'Andere' });
  assert.equal(b.groups[0].admin, a.me);
  const link = async (c, id) => {
    const r = await c('POST', `/members/${id}/reset-link`);
    return { status: r.status, token: r.url?.split('#')[1] };
  };
  assert.equal((await link(ben, a.me)).status, 403);
  assert.equal((await link(fremd, b.me)).status, 403);
  assert.equal((await link(anna, f.me)).status, 403);
  assert.equal((await link(anna, a.me)).status, 400);
  assert.equal((await link(ctx.client(), b.me)).status, 401);

  const old = await link(anna, b.me), { token } = await link(anna, b.me);
  assert.equal((await handy('POST', '/reset/check', { token: old.token })).status, 404, 'neuer Link ersetzt den alten');
  assert.equal((await handy('POST', '/reset/check', { token })).name, 'Ben');
  assert.equal((await handy('POST', '/reset', { token, password: 'kurz' })).status, 400);
  const both = await Promise.all([1, 2].map(() => handy('POST', '/reset', { token, password: 'neuesPasswort' })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 404], 'nur einmal gültig');
  assert.equal((await ben('GET', '/state')).status, 401, 'alte Anmeldung beendet');
  assert.equal((await ben('POST', '/login', { name: 'Ben', password: 'geheim123' })).status, 401);
  assert.equal((await ben('POST', '/login', { name: 'Ben', password: 'neuesPasswort' })).status, 200);

  const late = await link(anna, b.me);
  ctx.now = new Date('2027-01-04T10:00:01Z');
  assert.equal((await handy('POST', '/reset', { token: late.token, password: 'neuesPasswort2' })).status, 404, 'abgelaufen');

  const left = await link(anna, b.me);
  await ben('POST', '/groups/join', { code: f.groups[0].code });
  assert.equal((await handy('POST', '/reset/check', { token: left.token })).name, 'Ben');
  await ben('DELETE', `/groups/${a.groups[0].id}`);
  assert.equal((await handy('POST', '/reset/check', { token: left.token })).status, 404, 'nach dem Austritt ungültig');
  await fremd('DELETE', '/account');
  assert.equal((await ben('GET', '/state')).groups[0].admin, b.me, 'Admin geht über');
});

test('Mehrere Gruppen: Haken zählt überall, Fremde sehen sich nicht', async (t) => {
  const ctx = await setup(t, '2027-01-03T10:00:00Z');
  const anna = ctx.client(), ben = ctx.client(), cem = ctx.client();
  const reg = (c, name, extra) => c('POST', '/register', { name, password: 'geheim123', ...extra });
  const names = (state) => state.members.map((m) => m.name);
  const b = await reg(ben, 'Ben', { groupName: 'Uni' });
  const c = await reg(cem, 'Cem', { groupName: 'Verein' });
  let a = await reg(anna, 'Anna', { code: b.groups[0].code });
  a = await anna('POST', '/groups/join', { code: c.groups[0].code });
  assert.deepEqual(a.groups.map((g) => g.name), ['Uni', 'Verein']);
  assert.deepEqual(a.groups.map((g) => g.members), [[b.me, a.me], [c.me, a.me]]);
  assert.deepEqual(names(a), ['Ben', 'Cem', 'Anna']);
  assert.equal((await anna('POST', '/groups/join', { code: c.groups[0].code })).status, 409);

  await anna('PUT', '/entries/2027-01-03', { done: true, count: 12 });
  for (const [client, other, hidden] of [[ben, 'Ben', 'Verein'], [cem, 'Cem', 'Uni']]) {
    const state = await client('GET', '/state');
    assert.deepEqual(names(state), [other, 'Anna']);
    assert.deepEqual(state.members[1].entries, { '2027-01-03': [12, 0] });
    assert.ok(!JSON.stringify(state).includes(hidden));
  }

  a = await anna('POST', '/groups', { name: 'Familie' });
  assert.equal(a.groups[2].admin, a.me);
  assert.equal((await anna('DELETE', `/groups/${c.groups[0].id}`)).groups.length, 2);
  assert.deepEqual(names(await cem('GET', '/state')), ['Cem']);
  assert.equal((await anna('DELETE', `/groups/${c.groups[0].id}`)).status, 404);
  assert.equal((await cem('DELETE', `/groups/${c.groups[0].id}`)).status, 409, 'letzte Gruppe bleibt');
});

test('Erinnerungen: nur wenn offen, zur richtigen Zeit, nie doppelt', async (t) => {
  const ctx = await setup(t, '2027-01-03T17:59:00Z'); // 18:59 in Berlin
  const c = ctx.client();
  await c('POST', '/register', { name: 'Anna', password: 'geheim123', groupName: 'Team' });
  assert.equal((await c('POST', '/push', { sub: subscription() })).status, 200);
  const at = async (time) => { ctx.now = new Date(time); ctx.sent = []; await ctx.tick(); return ctx.sent.map((m) => m.title); };

  assert.deepEqual(await at('2027-01-03T17:59:00Z'), []);
  ctx.pushError = Object.assign(new Error('kaputt'), { statusCode: 500 });
  assert.deepEqual(await at('2027-01-03T18:00:00Z'), []);
  ctx.pushError = null;
  assert.equal((await at('2027-01-03T18:01:00Z')).length, 1, 'nach Fehler erneut');
  assert.deepEqual(await at('2027-01-03T18:02:00Z'), [], 'nicht doppelt');
  assert.deepEqual(await at('2027-01-03T21:30:00Z'), ['Letzte Chance für heute']);
  assert.deepEqual(await at('2027-01-04T08:00:00Z'), ['Gestern ist noch offen']);
  await c('PUT', '/entries/2027-01-04', { done: true });
  assert.deepEqual(await at('2027-01-04T18:00:00Z'), []);
  // Sommerzeit: 19 Uhr in Berlin ist 17 Uhr UTC
  assert.equal((await at('2027-07-01T17:00:00Z')).length, 1);
  assert.deepEqual(await at('2028-01-02T18:00:00Z'), [], 'nach der Challenge ist Ruhe');

  ctx.pushError = Object.assign(new Error('weg'), { statusCode: 410 });
  await at('2027-07-02T17:00:00Z');
  assert.equal((await c('GET', '/state')).hasPush, false, 'abgelaufene Adresse wird entfernt');
});

test('Adressen: hin und zurück, vom Server ausgeliefert', async (t) => {
  const ctx = await setup(t, '2027-01-03T10:00:00Z');
  for (const path of ['/', '/tag/2027-01-05', '/gruppe/3', '/jahr/3/7', '/einstellungen']) {
    assert.equal(toPath(parsePath(path)), path);
  }
  for (const path of ['/', '/tag/2027-01-05', '/gruppe', '/gruppe/3', '/jahr', '/jahr/3/7', '/einstellungen', '/join/X', '/reset']) {
    const res = await fetch(ctx.origin + path);
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), /<div id="app">/, path);
  }
  assert.deepEqual(parsePath('/tag/quatsch'), { tab: 'today', day: null });
  assert.equal((await fetch(ctx.origin + '/gibtsnicht')).status, 404);
});

test('Push-Adressen: nur echte Push-Dienste', () => {
  const sub = subscription();
  assert.ok(isValidSubscription(sub));
  for (const endpoint of ['https://localhost/x', 'http://web.push.apple.com/x', 'https://push.apple.com.evil.de/x', 'https://169.254.169.254/']) {
    assert.ok(!isValidSubscription({ ...sub, endpoint }), endpoint);
  }
});
