// Aufruf: npm run reset-password -- "Name"
import { randomBytes } from 'node:crypto';
import { hashPassword, nameKey } from '../server/auth.js';
import { openDb } from '../server/db.js';

const name = process.argv[2];
if (!name) { console.error('Aufruf: npm run reset-password -- "Name"'); process.exit(1); }
const db = openDb(process.env.DB_FILE || 'data/pushups.db');
const user = db.prepare('SELECT id, name FROM users WHERE name_key = ?').get(nameKey(name));
if (!user) { console.error(`„${name}“ gibt es nicht.`); process.exit(1); }
const password = randomBytes(9).toString('base64url');
db.prepare('UPDATE users SET password = ? WHERE id = ?').run(await hashPassword(password), user.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
console.log(`Neues Passwort für ${user.name}: ${password}`);
