import { generateVAPIDKeys, sendNotification } from 'web-push';
import { addDays, stats } from '../public/stats.js';
import { getMeta } from './db.js';

// Nur echte Push-Dienste zulassen, sonst könnte man den Server beliebige Adressen aufrufen lassen.
const PUSH_HOSTS = [
  /(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/,
];

export function isValidSubscription(sub) {
  try {
    const url = new URL(sub.endpoint);
    return url.protocol === 'https:' && !url.port && sub.endpoint.length < 2000
      && PUSH_HOSTS.some((h) => h.test(url.hostname))
      && typeof sub.keys.p256dh === 'string' && typeof sub.keys.auth === 'string'
      && Buffer.from(sub.keys.p256dh, 'base64url').length === 65
      && Buffer.from(sub.keys.auth, 'base64url').length >= 16;
  } catch {
    return false;
  }
}

export function createNotifier({ db, publicUrl, telegram, sendPush = sendNotification }) {
  const vapid = getMeta(db, 'vapid', () => generateVAPIDKeys());
  const vapidDetails = {
    ...vapid,
    subject: publicUrl.startsWith('https://') ? publicUrl : 'mailto:push@example.com',
  };

  async function push(userId, message) {
    const subs = db.prepare('SELECT * FROM push_subs WHERE user_id = ?').all(userId);
    const results = await Promise.all(subs.map(async ({ endpoint, sub }) => {
      try {
        await sendPush(JSON.parse(sub), JSON.stringify(message), {
          vapidDetails, TTL: 3 * 3600, urgency: 'high', timeout: 10_000,
        });
        return true;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint);
        } else {
          console.error('Push fehlgeschlagen:', err.statusCode ?? '', err.body || err.message);
        }
        return false;
      }
    }));
    return results.some(Boolean);
  }

  async function telegramSend(user, message) {
    if (!telegram || !user.telegram_chat) return false;
    return telegram.send(user.telegram_chat, `${message.title}\n${message.body}\n\n${publicUrl}`);
  }

  return {
    vapidPublicKey: vapid.publicKey,
    push,
    /** Schickt über alle eingerichteten Wege. true, sobald einer geklappt hat. */
    async send(user, message) {
      const sent = await Promise.all([push(user.id, message), telegramSend(user, message)]);
      return sent.some(Boolean);
    },
  };
}

export const LAST_CALL = '22:30';
export const MORNING = '09:00';
const WINDOW_MIN = 60; // so lange nach der Uhrzeit wird noch nachgeholt (z. B. nach Neustart)

const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const days = (n) => (n === 1 ? '1 Tag' : `${n} Tage`);

/** Welche Erinnerungen sind für diese Person jetzt gerade fällig? */
export function dueReminders(user, entries, { start, end, day, time }) {
  const due = [];
  const at = (t) => minutes(time) >= minutes(t) && minutes(time) < minutes(t) + WINDOW_MIN;
  const member = { joined: user.joined, entries };
  const s = stats(member, { start, end, today: day });
  const streak = s.streak ? `Deine Serie: ${days(s.streak)}.` : 'Heute startet deine neue Serie.';

  if (day >= start && day <= end && !entries[day]) {
    if (at(user.remind_at)) {
      due.push({ kind: `abend@${user.remind_at}`, day, message: {
        title: 'Heute fehlen noch deine Liegestütze', body: streak, url: '/',
      } });
    }
    if (user.last_call && minutes(LAST_CALL) - minutes(user.remind_at) >= 30 && at(LAST_CALL)) {
      due.push({ kind: 'letzte', day, message: {
        title: 'Letzte Chance für heute', body: `Um Mitternacht ist der Tag vorbei. ${streak}`, url: '/',
      } });
    }
  }
  const yesterday = addDays(day, -1);
  if (user.morning_after && at(MORNING) && s.missed.includes(yesterday) && yesterday <= end) {
    due.push({ kind: 'morgen', day: yesterday, message: {
      title: 'Gestern ist noch offen',
      body: 'Gemacht und nur vergessen einzutragen? Dann trag es nach.', url: `/?tag=${yesterday}`,
    } });
  }
  return due;
}

export function createScheduler({ db, clock, notifier, challenge }) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const now = clock.local();
      const users = db.prepare(`SELECT * FROM users u WHERE telegram_chat IS NOT NULL
        OR EXISTS (SELECT 1 FROM push_subs p WHERE p.user_id = u.id)`).all();
      await Promise.all(users.map(async (user) => {
        const entries = loadEntries(db, user.id);
        for (const { kind, day, message } of dueReminders(user, entries, { ...challenge, ...now })) {
          const key = [user.id, day, kind];
          if (db.prepare('SELECT 1 FROM reminders_sent WHERE user_id=? AND day=? AND kind=?').get(...key)) continue;
          // Erst nach Erfolg merken: schlägt der Versand fehl, versucht es der nächste Durchlauf erneut.
          if (await notifier.send(user, message)) {
            db.prepare('INSERT OR IGNORE INTO reminders_sent SELECT id, ?, ? FROM users WHERE id = ?').run(day, kind, user.id);
          }
        }
      }));
    } catch (err) {
      console.error('Erinnerungen:', err);
    } finally {
      running = false;
    }
  }
  return { tick, start: () => setInterval(tick, 30_000) };
}

export function loadEntries(db, userId) {
  const entries = {};
  for (const e of db.prepare('SELECT day, count, late FROM entries WHERE user_id = ?').all(userId)) {
    entries[e.day] = [e.count, e.late];
  }
  return entries;
}
