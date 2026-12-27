import { createApp } from './app.js';
import { createClock } from './clock.js';
import { openDb } from './db.js';
import { createNotifier, createScheduler } from './notify.js';
import { createTelegram } from './telegram.js';

const env = process.env;
const port = Number(env.PORT || 3000);
const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, '');
const challenge = { start: env.CHALLENGE_START || '2027-01-01', end: env.CHALLENGE_END || '2027-12-31' };

const db = openDb(env.DB_FILE || 'data/pushups.db');
const clock = createClock({ timeZone: env.TIME_ZONE || 'Europe/Berlin' });

let telegram = null;
if (env.TELEGRAM_BOT_TOKEN) {
  try {
    telegram = await createTelegram({ token: env.TELEGRAM_BOT_TOKEN, db });
    telegram.poll();
  } catch (err) {
    console.error('Telegram ist aus, der Bot ist nicht erreichbar:', err.message);
  }
}

const notifier = createNotifier({ db, publicUrl, telegram });
createScheduler({ db, clock, notifier, challenge }).start();

const server = createApp({ db, clock, challenge, publicUrl, notifier, telegram })
  .listen(port, () => console.log(`Läuft auf ${publicUrl} (Port ${port})`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
