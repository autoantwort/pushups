import express from 'express';
import compression from 'compression';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SESSION_DAYS, checkPassword, createLimiter, hashPassword, hashToken, nameKey, newGroupCode, newToken,
} from './auth.js';
import { assignAdmins } from './db.js';
import { isValidSubscription, loadEntries } from './notify.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const VERSION_FILE = new URL('../VERSION', import.meta.url);
const VERSION = existsSync(VERSION_FILE) ? readFileSync(VERSION_FILE, 'utf8').trim() : 'dev';
const MAX_MEMBERS = 50;
const MAX_GROUPS = 20;
const RESET_HOURS = 24;

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ApiError(status, message); };

function text(value, label, min, max) {
  const s = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (s.length < min) fail(400, min > 1 ? `${label}: mindestens ${min} Zeichen.` : `${label} fehlt.`);
  if (s.length > max) fail(400, `${label}: höchstens ${max} Zeichen.`);
  return s;
}

export function createApp({ db, clock, challenge, publicUrl, notifier, telegram }) {
  const app = express();
  app.disable('x-powered-by');
  // Reverse-Proxys im selben Netz (z. B. Caddy) dürfen die echte Client-IP melden.
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.use(compression());
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });

  const secure = publicUrl.startsWith('https://');
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure, path: '/' };
  const setCookie = (res, token) =>
    res.cookie('session', token, { ...cookieOptions, maxAge: SESSION_DAYS * 864e5 });

  function startSession(res, userId) {
    const token = newToken();
    db.prepare('DELETE FROM sessions WHERE seen < ?').run(clock.ms() - SESSION_DAYS * 864e5);
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hashToken(token), userId, clock.ms());
    setCookie(res, token);
  }

  const readToken = (req) => /(?:^|;\s*)session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];

  function requireUser(req, res, next) {
    const token = readToken(req);
    const session = token && db.prepare('SELECT * FROM sessions WHERE token = ?').get(hashToken(token));
    if (!session || session.seen < clock.ms() - SESSION_DAYS * 864e5) fail(401, 'Bitte melde dich an.');
    if (clock.ms() - session.seen > 864e5) {
      // Wer die App nutzt, bleibt angemeldet.
      db.prepare('UPDATE sessions SET seen = ? WHERE token = ?').run(clock.ms(), session.token);
      setCookie(res, token);
    }
    req.user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id);
    next();
  }

  const byIp = createLimiter({ max: 40, windowMs: 15 * 60e3, now: clock.ms });
  const byName = createLimiter({ max: 10, windowMs: 15 * 60e3, now: clock.ms });
  const limitIp = (req, res, next) => {
    if (!byIp(req.ip)) fail(429, 'Zu viele Versuche. Warte bitte ein paar Minuten.');
    next();
  };

  const api = express.Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // JSON-Pflicht verhindert zusammen mit SameSite, dass fremde Seiten Anfragen auslösen.
    if (req.method !== 'GET' && !req.is('application/json')) fail(415, 'Ungültige Anfrage.');
    next();
  });
  api.use(express.json({ limit: '10kb' }));
  api.use((req, res, next) => { req.body ??= {}; next(); });

  const findGroup = (code) => {
    const key = typeof code === 'string' ? code.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
    return db.prepare('SELECT * FROM groups WHERE code = ?').get(key)
      ?? fail(404, 'Diesen Einladungscode gibt es nicht.');
  };
  const memberCount = (id) => db.prepare('SELECT count(*) n FROM memberships WHERE group_id = ?').get(id).n;
  const createGroup = (name) => {
    const { lastInsertRowid } = db.prepare('INSERT INTO groups (name, code) VALUES (?, ?)').run(name, newGroupCode());
    return Number(lastInsertRowid);
  };
  const joinable = (code) => {
    const group = findGroup(code);
    if (memberCount(group.id) >= MAX_MEMBERS) fail(409, 'Diese Gruppe ist voll.');
    return group.id;
  };
  /** Nach jedem Austritt: leere Gruppen löschen, verwaiste an das nächste Mitglied übergeben. */
  const tidyGroups = () => {
    db.prepare('DELETE FROM groups WHERE id NOT IN (SELECT group_id FROM memberships)').run();
    assignAdmins(db);
  };
  const addMember = (userId, groupId) => {
    if (db.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND group_id = ?').get(userId, groupId)) {
      fail(409, 'In dieser Gruppe bist du schon.');
    }
    if (db.prepare('SELECT count(*) n FROM memberships WHERE user_id = ?').get(userId).n >= MAX_GROUPS) {
      fail(409, `Mehr als ${MAX_GROUPS} Gruppen gehen nicht.`);
    }
    db.prepare('INSERT INTO memberships (user_id, group_id) VALUES (?, ?)').run(userId, groupId);
    assignAdmins(db);
  };
  const checkNewPassword = (password) => {
    if (typeof password !== 'string' || password.length < 8) fail(400, 'Passwort: mindestens 8 Zeichen.');
    if (password.length > 200) fail(400, 'Passwort: höchstens 200 Zeichen.');
  };

  function stateFor(id) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    // Nur Leute, mit denen man eine Gruppe teilt. Jede Person kommt einmal vor, auch bei mehreren gemeinsamen Gruppen.
    const members = db.prepare(`SELECT id, name, joined FROM users WHERE id IN (
        SELECT other.user_id FROM memberships mine JOIN memberships other USING (group_id) WHERE mine.user_id = ?
      ) ORDER BY id`).all(user.id).map((m) => ({ ...m, entries: loadEntries(db, m.id) }));
    const memberIds = db.prepare('SELECT user_id FROM memberships WHERE group_id = ? ORDER BY id').pluck();
    const groups = db.prepare(`SELECT g.* FROM memberships m JOIN groups g ON g.id = m.group_id
        WHERE m.user_id = ? ORDER BY m.id`).all(user.id)
      .map((g) => ({
        id: g.id, name: g.name, code: g.code, admin: g.admin_id, url: `${publicUrl}/join/${g.code}`,
        members: memberIds.all(g.id),
      }));
    return {
      ...challenge,
      today: clock.local().day,
      me: user.id,
      version: VERSION,
      groups,
      group: groups[0], // für Apps, die beim Update noch mit der alten Oberfläche offen sind
      members,
      prefs: {
        remindAt: user.remind_at, lastCall: !!user.last_call, morningAfter: !!user.morning_after,
      },
      hasPush: !!db.prepare('SELECT 1 FROM push_subs WHERE user_id = ?').get(user.id),
      telegram: telegram ? { linked: !!user.telegram_chat } : null,
      vapidKey: notifier.vapidPublicKey,
    };
  }

  api.get('/invite/:code', limitIp, (req, res) => {
    const group = findGroup(req.params.code);
    res.json({ name: group.name, code: group.code, members: memberCount(group.id) });
  });

  api.post('/register', limitIp, async (req, res) => {
    const name = text(req.body.name, 'Name', 2, 24);
    const { password } = req.body;
    checkNewPassword(password);
    const groupName = req.body.code ? null : text(req.body.groupName, 'Gruppenname', 2, 40);
    if (req.body.code) joinable(req.body.code);
    const hash = await hashPassword(password);
    const id = db.transaction(() => {
      if (db.prepare('SELECT 1 FROM users WHERE name_key = ?').get(nameKey(name))) {
        fail(409, `„${name}“ ist schon vergeben. Nimm zum Beispiel noch den ersten Buchstaben deines Nachnamens dazu.`);
      }
      const groupId = groupName ? createGroup(groupName) : joinable(req.body.code);
      const userId = Number(db.prepare('INSERT INTO users (name, name_key, password, joined) VALUES (?, ?, ?, ?)')
        .run(name, nameKey(name), hash, clock.local().day).lastInsertRowid);
      addMember(userId, groupId);
      return userId;
    })();
    startSession(res, id);
    res.status(201).json(stateFor(id));
  });

  // Gleicher Rechenaufwand, auch wenn es den Namen nicht gibt.
  const dummyHash = hashPassword(newToken());
  api.post('/login', limitIp, async (req, res) => {
    const name = text(req.body.name, 'Name', 1, 100);
    const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
    if (!byName(nameKey(name))) fail(429, 'Zu viele Versuche. Warte bitte ein paar Minuten.');
    const user = db.prepare('SELECT * FROM users WHERE name_key = ?').get(nameKey(name));
    const ok = await checkPassword(password, user?.password ?? await dummyHash);
    if (!user || !ok) fail(401, 'Name oder Passwort stimmt nicht.');
    startSession(res, user.id);
    res.json(stateFor(user.id));
  });

  api.post('/logout', (req, res) => {
    const token = readToken(req);
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(hashToken(token));
    res.clearCookie('session', cookieOptions).json({});
  });

  const findReset = (token) =>
    db.prepare(`SELECT u.id, u.name FROM password_resets r JOIN users u ON u.id = r.user_id
      WHERE r.token = ? AND r.expires > ?`).get(hashToken(String(token)), clock.ms())
      ?? fail(404, 'Dieser Link ist abgelaufen oder wurde schon benutzt. Lass dir einen neuen schicken.');

  api.post('/reset/check', limitIp, (req, res) => res.json({ name: findReset(req.body.token).name }));

  api.post('/reset', limitIp, async (req, res) => {
    const { token, password } = req.body;
    checkNewPassword(password);
    findReset(token);
    const hash = await hashPassword(password);
    const id = db.transaction(() => {
      const user = findReset(token); // erneut prüfen: der Link gilt nur einmal
      db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, user.id);
      return user.id;
    })();
    startSession(res, id);
    res.json(stateFor(id));
  });

  api.use(requireUser);

  api.get('/state', (req, res) => res.json(stateFor(req.user.id)));

  api.put('/entries/:day', (req, res) => {
    const { day } = req.params;
    const { done, count = null } = req.body;
    const today = clock.local().day;
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(Date.parse(day))
      || new Date(day).toISOString().slice(0, 10) !== day) fail(400, 'Ungültiger Tag.');
    if (day < challenge.start || day > challenge.end) fail(400, 'Dieser Tag gehört nicht zur Challenge.');
    if (day > today) fail(400, 'Dieser Tag kommt erst noch.');
    if (typeof done !== 'boolean') fail(400, 'Ungültige Anfrage.');
    if (count !== null && (!Number.isInteger(count) || count < 1 || count > 9999)) {
      fail(400, 'Die Anzahl muss zwischen 1 und 9999 liegen.');
    }
    if (done) {
      db.prepare(`INSERT INTO entries (user_id, day, count, late) VALUES (?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET count = excluded.count`).run(req.user.id, day, count, day < today ? 1 : 0);
    } else {
      db.prepare('DELETE FROM entries WHERE user_id = ? AND day = ?').run(req.user.id, day);
    }
    res.json(stateFor(req.user.id));
  });

  api.post('/members/:id/reset-link', (req, res) => {
    const member = db.prepare(`SELECT u.* FROM users u JOIN memberships m ON m.user_id = u.id
      JOIN groups g ON g.id = m.group_id WHERE u.id = ? AND g.admin_id = ?`).get(req.params.id, req.user.id);
    if (!member) fail(403, 'Das kann nur ein Admin der Gruppe.');
    if (member.id === req.user.id) fail(400, 'Für dich selbst geht das nicht.');
    const token = newToken();
    db.prepare('INSERT OR REPLACE INTO password_resets (user_id, token, expires) VALUES (?, ?, ?)')
      .run(member.id, hashToken(token), clock.ms() + RESET_HOURS * 3600e3);
    // Hinter dem # bleibt der Schlüssel im Browser und landet nicht in Server-Logs.
    // Die Person soll mitbekommen, wenn jemand einen Zugang zu ihrem Konto erstellt.
    notifier.send(member, {
      title: 'Link für ein neues Passwort',
      body: `${req.user.name} hat ihn für dich erstellt. Nicht darum gebeten? Dann frag nach.`, url: '/',
    }).catch((err) => console.error('Hinweis zum Passwort-Link:', err));
    res.json({ url: `${publicUrl}/reset#${token}` });
  });

  api.post('/groups', (req, res) => {
    const name = text(req.body.name, 'Gruppenname', 2, 40);
    db.transaction(() => addMember(req.user.id, createGroup(name)))();
    res.status(201).json(stateFor(req.user.id));
  });

  api.post('/groups/join', limitIp, (req, res) => {
    db.transaction(() => addMember(req.user.id, joinable(req.body.code)))();
    res.json(stateFor(req.user.id));
  });

  api.delete('/groups/:id', (req, res) => {
    db.transaction(() => {
      if (db.prepare('SELECT count(*) n FROM memberships WHERE user_id = ?').get(req.user.id).n < 2) {
        fail(409, 'Das ist deine einzige Gruppe. Tritt erst einer anderen bei oder gründe eine.');
      }
      const { changes } = db.prepare('DELETE FROM memberships WHERE user_id = ? AND group_id = ?').run(req.user.id, req.params.id);
      if (!changes) fail(404, 'In dieser Gruppe bist du nicht.');
      // Offene Passwort-Links könnten vom Admin dieser Gruppe stammen.
      db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(req.user.id);
      tidyGroups();
    })();
    res.json(stateFor(req.user.id));
  });

  api.put('/prefs', (req, res) => {
    const { remindAt, lastCall, morningAfter } = req.body;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(remindAt)) fail(400, 'Ungültige Uhrzeit.');
    db.prepare('UPDATE users SET remind_at = ?, last_call = ?, morning_after = ? WHERE id = ?')
      .run(remindAt, lastCall ? 1 : 0, morningAfter ? 1 : 0, req.user.id);
    res.json(stateFor(req.user.id));
  });

  api.post('/push', (req, res) => {
    const { sub } = req.body;
    if (!isValidSubscription(sub)) fail(400, 'Dieser Browser wird für Mitteilungen nicht unterstützt.');
    db.prepare(`INSERT INTO push_subs (endpoint, user_id, sub) VALUES (?, ?, ?)
      ON CONFLICT DO UPDATE SET user_id = excluded.user_id, sub = excluded.sub`)
      .run(sub.endpoint, req.user.id, JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys }));
    res.json(stateFor(req.user.id));
  });

  api.delete('/push', (req, res) => {
    db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').run(String(req.body.endpoint), req.user.id);
    res.json(stateFor(req.user.id));
  });

  const testLimit = createLimiter({ max: 5, windowMs: 10 * 60e3, now: clock.ms });
  api.post('/notify/test', async (req, res) => {
    if (!testLimit(req.user.id)) fail(429, 'Genug getestet. Warte bitte ein paar Minuten.');
    const ok = await notifier.send(req.user, {
      title: 'Klappt!', body: 'So sehen deine Erinnerungen aus.', url: '/',
    });
    if (!ok) fail(502, 'Die Testnachricht konnte nicht zugestellt werden. Schalte die Erinnerungen einmal aus und wieder ein.');
    res.json({});
  });

  api.post('/telegram/link', (req, res) => {
    if (!telegram) fail(404, 'Telegram ist nicht eingerichtet.');
    res.json({ url: telegram.linkFor(req.user.id) });
  });
  api.delete('/telegram', (req, res) => {
    db.prepare('UPDATE users SET telegram_chat = NULL WHERE id = ?').run(req.user.id);
    res.json(stateFor(req.user.id));
  });

  api.delete('/account', (req, res) => {
    db.transaction(() => {
      db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
      tidyGroups();
    })();
    res.clearCookie('session', cookieOptions).json({});
  });

  api.use(() => fail(404, 'Nicht gefunden.'));
  app.use('/api', api);

  app.get('/healthz', (req, res) => res.set('Cache-Control', 'no-store').send(VERSION));
  app.use(express.static(PUBLIC, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.get(['/join/:code', '/reset', '/tag/:day', '/gruppe{/:id}', '/jahr{/:group}{/:person}', '/einstellungen'], (req, res) => res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: PUBLIC }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? 500;
    if (status >= 500 && !(err instanceof ApiError)) console.error(err);
    const message = err instanceof ApiError ? err.message
      : status < 500 ? 'Ungültige Anfrage.' : 'Da ist etwas schiefgegangen. Versuch es gleich noch einmal.';
    res.status(status).json({ error: message });
  });
  return app;
}
