import { randomBytes } from 'node:crypto';

/** Optionaler Telegram-Bot. Fragt neue Nachrichten selbst ab, braucht also keinen Webhook. */
export async function createTelegram({ token, db }) {
  const call = async (method, body, timeout = 10_000) => {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(timeout),
    });
    const json = await res.json();
    if (!json.ok) throw Object.assign(new Error(json.description), { code: json.error_code });
    return json.result;
  };

  const { username } = await call('getMe');
  const pending = new Map(); // Verknüpfungs-Token -> { userId, until }

  async function send(chat, text) {
    try {
      await call('sendMessage', { chat_id: chat, text, link_preview_options: { is_disabled: true } });
      return true;
    } catch (err) {
      // 403: Bot wurde blockiert, Verknüpfung lösen
      if (err.code === 403) db.prepare('UPDATE users SET telegram_chat = NULL WHERE telegram_chat = ?').run(chat);
      else console.error('Telegram fehlgeschlagen:', err.message);
      return false;
    }
  }

  async function handle(message) {
    if (message?.chat?.type !== 'private') return;
    const chat = String(message.chat.id);
    const link = pending.get(message.text?.match(/^\/start (\S+)$/)?.[1]);
    if (link && link.until > Date.now()) {
      db.prepare('UPDATE users SET telegram_chat = ? WHERE id = ?').run(chat, link.userId);
      await send(chat, 'Verbunden! Ich melde mich, wenn deine Liegestütze noch fehlen.');
    } else {
      await send(chat, 'Zum Verbinden öffne in der App die Einstellungen und tippe dort auf „Mit Telegram verbinden“.');
    }
  }

  async function poll() {
    let offset = 0;
    for (;;) {
      try {
        const updates = await call('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] }, 60_000);
        for (const update of updates) {
          offset = update.update_id + 1;
          await handle(update.message);
        }
      } catch (err) {
        console.error('Telegram-Abfrage:', err.message);
        await new Promise((r) => setTimeout(r, 10_000));
      }
    }
  }

  return {
    send, poll,
    linkFor(userId) {
      for (const [key, p] of pending) if (p.until < Date.now() || p.userId === userId) pending.delete(key);
      const key = randomBytes(18).toString('base64url');
      pending.set(key, { userId, until: Date.now() + 3600_000 });
      return `https://t.me/${username}?start=${key}`;
    },
  };
}
