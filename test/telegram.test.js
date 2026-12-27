import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../server/db.js';
import { createTelegram } from '../server/telegram.js';

test('Telegram: verknüpfen, senden, blockierter Bot', async (t) => {
  const sent = [];
  let updates = [], blocked = false;
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    const method = url.split('/').pop();
    const reply = (json) => ({ json: async () => json });
    if (method === 'getMe') return reply({ ok: true, result: { username: 'testbot' } });
    if (method === 'getUpdates') {
      if (!updates.length) return new Promise(() => {}); // wartet wie echtes Long Polling
      return reply({ ok: true, result: updates.splice(0) });
    }
    if (blocked) return reply({ ok: false, error_code: 403, description: 'blocked' });
    sent.push(JSON.parse(body));
    return reply({ ok: true, result: {} });
  });
  const db = openDb(':memory:');
  db.exec("INSERT INTO groups (id,name,code) VALUES (1,'T','X'); INSERT INTO users (id,group_id,name,name_key,password,joined) VALUES (7,1,'A','a','x','2027-01-01')");
  const telegram = await createTelegram({ token: 't', db });
  const chat = () => db.prepare('SELECT telegram_chat c FROM users').get().c;

  const link = telegram.linkFor(7);
  assert.match(link, /^https:\/\/t\.me\/testbot\?start=[\w-]+$/);
  const from = (text, id) => ({ update_id: id, message: { chat: { id: 99, type: 'private' }, text } });
  updates = [from('/start falsch', 1), from(`/start ${link.split('=')[1]}`, 2)];
  telegram.poll();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(chat(), '99');
  assert.equal(sent.length, 2);
  assert.equal(await telegram.send('99', 'Hallo'), true);
  blocked = true;
  assert.equal(await telegram.send('99', 'Hallo'), false);
  assert.equal(chat(), null);
});
