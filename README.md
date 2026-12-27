# Liegestütze 2027

Eine Web-App für den iPhone-Home-Bildschirm: Jeden Tag Liegestütze machen, abhaken, optional die Anzahl eintragen. Die Gruppe sieht mit. Wer abends noch keinen Haken hat, bekommt eine Erinnerung.

## Lokal starten

```sh
npm install
npm start        # http://localhost:3000
npm test
```

Vor dem 1. Januar 2027 zeigt die App einen Countdown. Zum Ausprobieren: `CHALLENGE_START=2026-12-01 npm start`

## Automatisches Deployment einrichten

Jeder Push auf `main` testet, baut das Image (`ghcr.io/<owner>/<repo>`) und aktualisiert den Stack `pushups` in Portainer. Beim ersten Mal wird der Stack angelegt.

**1. Domain:** Den DNS-Eintrag auf den Docker-Server zeigen lassen. HTTPS ist Pflicht, ohne gibt es auf dem iPhone keine Mitteilungen.

- Läuft dort schon ein Reverse-Proxy, leitet er die Domain auf Port 3000 weiter (`deploy/stack.yml`, Standard).
- Sind Port 80 und 443 frei, `STACK_FILE` auf `stack-https.yml` setzen. Dann holt Caddy das Zertifikat selbst.

**2. Portainer:** Unter *My account → Access tokens* einen Token erstellen.

**3. GitHub:** Im Repository unter *Settings → Secrets and variables → Actions* eintragen:

| Art | Name | Wert |
|---|---|---|
| Secret | `PORTAINER_TOKEN` | Token aus Schritt 2 |
| Variable | `PORTAINER_URL` | z. B. `https://portainer.example.com` |
| Variable | `PUBLIC_URL` | z. B. `https://pushups.example.com` |
| Variable | `PORTAINER_ENDPOINT_ID` | nur bei mehreren Umgebungen in Portainer |
| Variable | `STACK_FILE` | nur für die Caddy-Variante: `stack-https.yml` |
| Variable | `PORT` | nur, wenn 3000 belegt ist |
| Secret | `TELEGRAM_BOT_TOKEN` | nur für Telegram, siehe unten |

**4. Zugriff auf das Image:** Images aus privaten Repositories sind privat. Entweder das Paket auf GitHub öffentlich machen oder in Portainer unter *Registries* `ghcr.io` mit einem GitHub-Token (`read:packages`) hinterlegen. Bis dahin schlägt der erste Deploy-Lauf fehl, danach einfach neu starten.

## Telegram (optional)

Bei [@BotFather](https://t.me/BotFather) mit `/newbot` einen Bot anlegen und den Token als `TELEGRAM_BOT_TOKEN` eintragen. Danach erscheint in den Einstellungen der App „Mit Telegram verbinden“.

## Betrieb

- **Passwort vergessen:** in der Konsole des Containers `node scripts/reset-password.js "Name"`
- **Daten:** eine SQLite-Datenbank im Volume `data`. Darin liegt auch der Schlüssel für die Mitteilungen. Geht das Volume verloren, sind alle Einträge weg, also regelmäßig sichern.
- **Zeitzone:** Der Tag wechselt um Mitternacht deutscher Zeit (`TIME_ZONE`).
