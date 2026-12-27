// Legt den Stack in Portainer an oder aktualisiert ihn. Läuft in GitHub Actions, ohne Abhängigkeiten.
import { readFileSync } from 'node:fs';

const env = process.env;
for (const key of ['PORTAINER_URL', 'PORTAINER_TOKEN', 'PUBLIC_URL', 'IMAGE', 'TAG']) {
  if (!env[key]) { console.error(`${key} fehlt.`); process.exit(1); }
}
const base = env.PORTAINER_URL.replace(/\/+$/, '') + '/api';
const name = env.STACK_NAME || 'pushups';
const stackFileContent = readFileSync(new URL(env.STACK_FILE || 'stack.yml', import.meta.url), 'utf8');

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method, headers: { 'X-API-Key': env.PORTAINER_TOKEN, 'content-type': 'application/json' },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(300_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return JSON.parse(text);
}

async function endpointId() {
  if (env.PORTAINER_ENDPOINT_ID) return Number(env.PORTAINER_ENDPOINT_ID);
  const list = await call('GET', '/endpoints');
  if (list.length === 1) return list[0].Id;
  throw new Error('Setze PORTAINER_ENDPOINT_ID auf eine dieser Umgebungen: '
    + (list.map((e) => `${e.Id} (${e.Name})`).join(', ') || 'keine gefunden'));
}

try {
  const endpoint = await endpointId();
  const stack = (await call('GET', '/stacks')).find((s) => s.Name === name && s.EndpointId === endpoint);

  // In Portainer gesetzte Variablen bleiben erhalten, die aus GitHub haben Vorrang.
  const vars = Object.fromEntries((stack?.Env ?? []).map((v) => [v.name, v.value]));
  for (const key of ['IMAGE', 'TAG', 'PUBLIC_URL', 'PORT', 'TELEGRAM_BOT_TOKEN']) if (env[key]) vars[key] = env[key];
  const Env = Object.entries(vars).map(([key, value]) => ({ name: key, value }));

  let result = stack
    ? await call('PUT', `/stacks/${stack.Id}?endpointId=${endpoint}`, { stackFileContent, env: Env, prune: true, pullImage: true })
    : await call('POST', `/stacks/create/standalone/string?endpointId=${endpoint}`, { name, stackFileContent, env: Env });

  // Neuere Portainer-Versionen antworten sofort und deployen im Hintergrund (Status 3).
  // Darum auf das Ergebnis warten, sonst wäre die CI auch bei einem Fehler grün.
  const DEPLOYING = 3, FAILED = 4;
  const deadline = Date.now() + 5 * 60_000;
  const { Id } = result;
  do {
    await new Promise((r) => setTimeout(r, 1000));
    result = await call('GET', `/stacks/${Id}`);
    if (Date.now() > deadline) throw new Error('Portainer ist nach 5 Minuten noch nicht fertig.');
  } while (result.Status === DEPLOYING);
  if (result.Status === FAILED) throw new Error(result.DeploymentStatus?.at(-1)?.Message || 'Siehe Portainer.');

  console.log(`Stack „${name}“ ${stack ? 'aktualisiert' : 'angelegt'}: ${env.IMAGE}:${env.TAG}`);
} catch (err) {
  console.error('Deployment fehlgeschlagen.', err.message, err.cause?.message ?? '');
  process.exit(1);
}
