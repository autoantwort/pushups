# Liegestütze 2027

Eine Web-App für den iPhone-Home-Bildschirm: Jeden Tag Liegestütze machen, abhaken, optional die Anzahl eintragen. Die Gruppe sieht mit. Wer abends noch keinen Haken hat, bekommt eine Erinnerung.

## Lokal starten

```sh
npm install
npm start        # http://localhost:3000
npm test
```

Vor dem 1. Januar 2027 zeigt die App einen Countdown. Zum Ausprobieren: `CHALLENGE_START=2026-12-01 npm start`

## Deployment

Jeder Push auf `main` testet, baut das Image (`ghcr.io/autoantwort/pushups`), löst den Container-Webhook in Portainer aus und prüft, ob die neue Version online ist.

Einmalig eingerichtet wird:

1. **Portainer:** Stack mit dem Inhalt von `deploy/stack.yml` anlegen, dann beim Container den Webhook einschalten.
2. **Reverse-Proxy:** Die Domain per HTTPS auf Port 3000 leiten. Ohne HTTPS gibt es auf dem iPhone keine Mitteilungen. Sind Port 80 und 443 frei, übernimmt das `deploy/stack-https.yml` mit einem eigenen Caddy.
3. **GitHub:** Secret `PORTAINER_WEBHOOK` (Webhook-URL) und Variable `PUBLIC_URL` (Adresse der App).

Der Webhook tauscht nur das Image. Änderungen an der Compose-Datei müssen in Portainer von Hand übernommen werden.

## Telegram (optional)

Bei [@BotFather](https://t.me/BotFather) mit `/newbot` einen Bot anlegen und den Token in Portainer beim Stack als Variable `TELEGRAM_BOT_TOKEN` eintragen. Danach erscheint in den Einstellungen der App „Mit Telegram verbinden“.

## Betrieb

- **Passwort vergessen:** Der Admin der Gruppe (wer sie gegründet hat) erstellt in den Einstellungen einen Link für die Person. Hat der Admin selbst sein Passwort vergessen: in der Konsole des Containers `node scripts/reset-password.js "Name"`
- **Daten:** eine SQLite-Datenbank im Volume `data`. Darin liegt auch der Schlüssel für die Mitteilungen. Geht das Volume verloren, sind alle Einträge weg, also regelmäßig sichern.
- **Zeitzone:** Der Tag wechselt um Mitternacht deutscher Zeit (`TIME_ZONE`).
