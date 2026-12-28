import { html, render, useEffect, useRef, useState } from '/vendor/preact-htm.js';
import { parsePath, toPath } from '/routes.js';
import { addDays, daysBetween, firstDay, stats } from '/stats.js';

/* ---------- Helfer ---------- */

const date = (day) => new Date(day + 'T12:00:00Z');
const formatter = (options) => {
  const f = new Intl.DateTimeFormat('de-DE', { ...options, timeZone: 'UTC' });
  return (day) => f.format(date(day));
};
const longDate = formatter({ weekday: 'long', day: 'numeric', month: 'long' });
const dayMonth = formatter({ day: 'numeric', month: 'long' });
const shortDate = formatter({ day: 'numeric', month: 'short' });
const weekday = formatter({ weekday: 'short' });
const number = (n) => n.toLocaleString('de-DE');
const plural = (n, one, many) => `${number(n)} ${n === 1 ? one : many}`;

const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function api(method, path, body, options) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method, ...options,
      headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw Object.assign(new Error('Keine Verbindung. Prüf dein Internet und versuch es noch einmal.'), { offline: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Da ist etwas schiefgegangen.'), { status: res.status });
  return data;
}

/* ---------- Push ---------- */

async function pushSubscription() {
  if (!canPush) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

async function enablePush(vapidKey) {
  // Die Erlaubnis muss direkt auf das Antippen folgen, sonst lehnt iOS ab.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Mitteilungen sind blockiert. Erlaube sie in den Einstellungen deines Geräts für diese App.');
  }
  const registration = await navigator.serviceWorker.ready;
  const key = Uint8Array.from(atob(vapidKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const old = await registration.pushManager.getSubscription();
  if (old) await old.unsubscribe();
  let sub;
  try {
    sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch {
    throw new Error('Mitteilungen ließen sich nicht einschalten. Versuch es später noch einmal.');
  }
  return api('POST', '/push', { sub: sub.toJSON() });
}

async function disablePush() {
  const sub = await pushSubscription();
  if (!sub) return null;
  const state = await api('DELETE', '/push', { endpoint: sub.endpoint });
  await sub.unsubscribe();
  return state;
}

/* ---------- Kleine Bausteine ---------- */

const Check = () => html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12.8l4.8 4.8L19.5 7" /></svg>`;
const COLORS = 8;

const Avatar = ({ member, index }) => html`
  <span class=${`avatar c${index % COLORS}`} aria-hidden="true">${[...member.name][0].toLocaleUpperCase('de')}</span>`;

/** Knopf, der während der Aktion sperrt und Fehler direkt darunter zeigt. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true);
    setError('');
    try { return await fn(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return { busy, error, run };
}
const ErrorText = ({ children }) => children ? html`<p class="error" role="alert">${children}</p>` : null;

/* ---------- Anmeldung ---------- */

function Welcome({ onState }) {
  const [mode, setMode] = useState('new');
  const [invite, setInvite] = useState(null);
  const [inviteError, setInviteError] = useState('');
  const [found, setFound] = useState(false);
  const { busy, error, run } = useAction();

  useEffect(() => {
    const code = location.pathname.match(/^\/join\/([^/]+)/)?.[1];
    if (code) api('GET', `/invite/${code}`).then(setInvite, (err) => setInviteError(err.message));
  }, []);

  const submit = (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (invite) data.code = invite.code;
    run(async () => {
      const state = await api('POST', mode === 'new' ? '/register' : '/login', data);
      onState(state, mode === 'login' && invite && !state.groups.some((g) => g.code === invite.code) ? invite : null);
    });
  };
  const isNew = mode === 'new';

  return html`
    <main class="welcome">
      <header class="hero">
        <div class="hero-circle"><strong>365</strong><span>Tage</span></div>
        <h1>Liegestütze 2027</h1>
        <p>Jeden Tag welche machen, abhaken, dranbleiben. Wie viele, entscheidest du. Deine Gruppe sieht mit.</p>
      </header>
      <form class="card" onSubmit=${submit}>
        <div class="segmented" role="group" aria-label="Neu oder schon angemeldet">
          <button type="button" aria-pressed=${isNew} onClick=${() => setMode('new')}>Neu dabei</button>
          <button type="button" aria-pressed=${!isNew} onClick=${() => setMode('login')}>Schon dabei</button>
        </div>
        ${invite && html`<p class="invite">Einladung in die Gruppe <strong>${invite.name}</strong>, ${plural(invite.members, 'Person ist', 'Personen sind')} schon dabei.</p>`}
        <${ErrorText}>${inviteError}<//>
        <label>Dein Name
          <input name="name" required minlength="2" maxlength="24" autocomplete="username" autocapitalize="words" />
        </label>
        <label>Passwort
          <input name="password" type="password" required minlength=${isNew ? 8 : 1}
            autocomplete=${isNew ? 'new-password' : 'current-password'} />
          ${isNew && html`<small>Mindestens 8 Zeichen</small>`}
        </label>
        ${isNew && !invite && (found
          ? html`<label key="group">Name der neuen Gruppe
              <input name="groupName" required minlength="2" maxlength="40" autocomplete="off" /></label>`
          : html`<label key="code">Einladungscode
              <input name="code" class="code-input" required autocomplete="off" autocapitalize="characters" spellcheck="false" /></label>`)}
        <${ErrorText}>${error}<//>
        <button class="primary" disabled=${busy}>${isNew ? (found && !invite ? 'Gruppe gründen' : 'Mitmachen') : 'Anmelden'}</button>
        ${isNew && !invite && html`<button type="button" class="link" onClick=${() => setFound(!found)}>
          ${found ? 'Ich habe einen Einladungscode' : 'Kein Code? Neue Gruppe gründen'}</button>`}
        ${!isNew && html`<p class="muted">Passwort vergessen? Der Admin deiner Gruppe kann dir einen Link für ein neues schicken.</p>`}
      </form>
    </main>`;
}

/* ---------- Neues Passwort ---------- */

function ResetPassword({ token, onState, onCancel }) {
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState('');
  const { busy, error, run } = useAction();
  useEffect(() => {
    api('POST', '/reset/check', { token }).then((r) => setName(r.name), (err) => setInvalid(err.message));
  }, []);
  const submit = (event) => {
    event.preventDefault();
    const { password } = Object.fromEntries(new FormData(event.currentTarget));
    run(async () => onState(await api('POST', '/reset', { token, password })));
  };
  return html`<main class="welcome">
    <form class="card" onSubmit=${submit}>
      <h1>Neues Passwort</h1>
      ${invalid && html`<${ErrorText}>${invalid}<//><button type="button" class="secondary" onClick=${onCancel}>Zur App</button>`}
      ${name && html`
        <p>Hallo ${name}, wähle dein neues Passwort. Auf allen anderen Geräten und in der App vom Home-Bildschirm meldest du dich danach damit neu an.</p>
        <input name="username" autocomplete="username" value=${name} readonly hidden />
        <label>Neues Passwort
          <input name="password" type="password" required minlength="8" maxlength="200" autocomplete="new-password" />
          <small>Mindestens 8 Zeichen</small></label>
        <${ErrorText}>${error}<//>
        <button class="primary" disabled=${busy}>Speichern und anmelden</button>`}
    </form></main>`;
}

/* ---------- Heute ---------- */

function Court({ state, day, entry, save, saving }) {
  const done = !!entry;
  const count = entry?.[0] ?? null;
  const [draft, setDraft] = useState(null);
  const lastCount = useRef(null);
  if (count) lastCount.current = count;
  const isToday = day === state.today;
  const set = (value) => save(day, true, Math.min(9999, Math.max(1, value)));

  const commit = () => {
    if (draft === null) return;
    const value = parseInt(draft, 10);
    if (value > 0) set(value);
    else if (done) save(day, true, null);
    setDraft(null);
  };

  return html`
    <section class=${`court ${done ? 'is-done' : ''}`} aria-label=${longDate(day)}>
      <p class="court-status">${done ? (isToday ? 'Für heute geschafft' : 'Geschafft')
        : isToday ? 'Heute noch offen' : 'Nicht eingetragen'}</p>
      <button class="circle" aria-pressed=${done} onClick=${() => save(day, !done, done ? null : lastCount.current)}
        aria-label=${done ? 'Geschafft. Antippen, um den Haken zu entfernen' : 'Als geschafft abhaken'}>
        <${Check} />
        <span>${done ? '' : 'Abhaken'}</span>
      </button>
      <div class="count">
        <button class="round" aria-label="Eine weniger" disabled=${!count || count < 2} onClick=${() => set(count - 1)}>−</button>
        <label><input inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="–" autocomplete="off"
            value=${draft ?? count ?? ''}
            onFocus=${(e) => e.target.select()}
            onInput=${(e) => { const v = e.target.value.replace(/\D/g, ''); e.target.value = v; setDraft(v); }}
            onBlur=${commit}
            onKeyDown=${(e) => e.key === 'Enter' && e.target.blur()} />
          <span>Liegestütze</span></label>
        <button class="round" aria-label="Eine mehr" onClick=${() => set((count ?? 0) + 1)}>+</button>
      </div>
      <div class="quick" role="group" aria-label="Schnell dazuzählen">
        ${[5, 10, 20, 50].map((n) => html`<button onClick=${() => set((count ?? 0) + n)}>+${n}</button>`)}
      </div>
      <p class="court-note" role="status">${saving === 'failed'
        ? html`Noch nicht gespeichert. <button class="link" onClick=${() => save.retry()}>Erneut versuchen</button>`
        : isToday ? 'Mehrere Runden am Tag? Zähl sie einfach dazu.'
        : 'Nachträge sind für die Gruppe als solche markiert.'}</p>
    </section>`;
}

function Week({ state, me, day, setDay }) {
  const last = state.today < state.end ? state.today : state.end;
  const list = Array.from({ length: 7 }, (_, i) => addDays(last, i - 6)).filter((d) => d >= state.start);
  if (!list.includes(day)) list.unshift(day);
  return html`<nav class="week" aria-label="Tag auswählen">${list.map((d) => {
    const done = !!me.entries[d];
    return html`<button key=${d} aria-current=${d === day ? 'date' : undefined} onClick=${() => setDay(d)}
      aria-label=${`${longDate(d)}, ${done ? 'geschafft' : d === state.today ? 'noch offen' : 'nicht eingetragen'}`}>
      <span>${d === state.today ? 'Heute' : d < addDays(last, -6) ? shortDate(d).split(' ')[1] : weekday(d)}</span>
      <strong>${Number(d.slice(8))}</strong>
      <i class=${done ? 'dot on' : 'dot'}></i>
    </button>`;
  })}</nav>`;
}

/** Auswahl der angezeigten Gruppe. Mit onAdd auch bei nur einer Gruppe sichtbar. */
function GroupPicker({ state, setGroup, onAdd }) {
  if (state.groups.length < 2 && !onAdd) return null;
  return html`<div class="chips group-chips" role="group" aria-label="Gruppe auswählen">
    ${state.groups.length > 1 && state.groups.map((g) => html`
      <button key=${g.id} aria-pressed=${g.id === state.group.id} onClick=${() => setGroup(g.id)}>${g.name}</button>`)}
    ${onAdd && html`<button class="add" onClick=${onAdd}>+ Weitere Gruppe</button>`}
  </div>`;
}

function GroupToday({ state, day }) {
  const done = state.members.filter((m) => m.entries[day]).length;
  const all = done === state.members.length;
  const label = day === state.today ? 'heute' : `am ${dayMonth(day)}`;
  return html`<section class="card">
    <h2>${state.group.name}</h2>
    <p class="muted">${all && done > 1 ? `Alle ${done} haben es ${label} geschafft.` : `${done} von ${state.members.length} ${label} geschafft.`}</p>
    <ul class="people">${state.members.map((m, i) => {
      const entry = m.entries[day];
      return html`<li key=${m.id}>
        <${Avatar} member=${m} index=${i} />
        <span class="name">${m.name}${m.id === state.me && html` <em>Du</em>`}</span>
        ${entry
          ? html`<span class="result">${entry[0] ? html`<strong>${number(entry[0])}</strong>` : ''}<span class="tick" role="img" aria-label="geschafft"><${Check} /></span></span>`
          : html`<span class="result muted">${day === state.today ? 'noch offen' : 'fehlt'}</span>`}
      </li>`;
    })}</ul>
  </section>`;
}

/** Offene Schritte zum Einrichten. Erledigte verschwinden. */
function Setup({ state, setState, openSettings }) {
  const { busy, error, run } = useAction();
  const steps = [];
  if (!isInstalled && isIos) {
    steps.push(html`<li><div><strong>App auf den Home-Bildschirm legen</strong>
      <ol><li>In Safari auf „Teilen“ tippen (bei neueren iPhones hinter den drei Punkten)</li>
      <li>„Zum Home-Bildschirm“ wählen</li>
      <li>App von dort öffnen und mit Name und Passwort anmelden</li></ol></div></li>`);
  }
  if (!state.hasPush && !state.telegram?.linked && !(isIos && !isInstalled)) {
    steps.push(html`<li><div><strong>Erinnerungen einschalten</strong>
      <p>Du bekommst eine Mitteilung, wenn dein Haken abends noch fehlt.</p>
      <${ErrorText}>${error}<//></div>
      ${canPush ? html`<button class="secondary" disabled=${busy} onClick=${() => run(async () => setState(await enablePush(state.vapidKey)))}>Einschalten</button>`
        : html`<button class="secondary" onClick=${openSettings}>Einrichten</button>`}</li>`);
  }
  if (state.members.length === 1) {
    steps.push(html`<li><div><strong>Leute einladen</strong><p>Noch bist du allein in „${state.group.name}“.</p></div>
      <${ShareButton} group=${state.group} /></li>`);
  }
  if (!steps.length) return null;
  return html`<section class="card"><h2>Noch einrichten</h2><ul class="setup">${steps}</ul></section>`;
}

const ShareButton = ({ group, primary }) => html`<${ShareLink} url=${group.url} label="Einladen" primary=${primary}
  text=${`Mach mit bei „${group.name}“: jeden Tag Liegestütze, das ganze Jahr 2027.`} />`;

function ShareLink({ url, text, label, primary }) {
  const [copied, setCopied] = useState(false);
  const share = async () => {
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ text, url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      }
    } catch { /* Teilen abgebrochen, der Link steht auch als Text da */ }
  };
  return html`<button class=${primary ? 'primary' : 'secondary'} onClick=${share}>${copied ? 'Link kopiert' : label}</button>`;
}

function Countdown({ state }) {
  const n = daysBetween(state.today, state.start);
  return html`<section class="court countdown">
    <p class="court-status">Gleich geht’s los</p>
    <div class="circle static"><strong>${n}</strong><span>${n === 1 ? 'Tag' : 'Tage'}</span></div>
    <p class="countdown-text">Am ${dayMonth(state.start)} setzt du hier deinen ersten Haken.</p>
  </section>`;
}

function Today(props) {
  const { state, me, day, setDay } = props;
  const before = state.today < state.start;
  const total = daysBetween(state.start, state.end) + 1;
  return html`
    <div class="day-head">
      <h1>${before ? longDate(state.today) : longDate(day)}</h1>
      ${!before && html`<p class="muted">Tag ${daysBetween(state.start, day) + 1} von ${total}</p>`}
    </div>
    <div class="columns">
      <div>${before ? html`<${Countdown} state=${state} />` : html`
        <${Week} state=${state} me=${me} day=${day} setDay=${setDay} />
        <${Court} key=${day} state=${state} day=${day} entry=${me.entries[day]} save=${props.save} saving=${props.saving} />`}
      </div>
      <div><${Setup} ...${props} />
        <${GroupPicker} ...${props} />
        ${before ? html`<section class="card"><h2>${state.group.name}</h2>
          <ul class="people">${state.members.map((m, i) => html`<li key=${m.id}><${Avatar} member=${m} index=${i} />
            <span class="name">${m.name}${m.id === state.me && html` <em>Du</em>`}</span></li>`)}</ul></section>`
        : html`<${GroupToday} state=${state} day=${day} />`}</div>
    </div>`;
}

/* ---------- Gruppe ---------- */

function Group({ state, showYear, setGroup, openSettings }) {
  const last = state.today < state.end ? state.today : state.end;
  const recent = Array.from({ length: 14 }, (_, i) => addDays(last, i - 13));
  const rows = state.members
    .map((member, index) => ({ member, index, first: firstDay(member, state.start), ...stats(member, state) }))
    .sort((a, b) => b.streak - a.streak || b.done - a.done || a.index - b.index);
  const total = rows.reduce((sum, r) => sum + r.total, 0);
  return html`
    <${GroupPicker} state=${state} setGroup=${setGroup} onAdd=${openSettings} />
    <div class="day-head"><h1>${state.group.name}</h1>
      <p class="muted">${plural(state.members.length, 'Person', 'Personen')}${total ? `, zusammen ${plural(total, 'Liegestütz', 'Liegestütze')}` : ''}</p></div>
    <ul class="board">${rows.map(({ member, index, first, streak, done, missed, total }) => html`
      <li class="card" key=${member.id}>
        <button class="board-main" onClick=${() => showYear(member.id)} aria-label=${`Jahr von ${member.name} ansehen`}>
          <${Avatar} member=${member} index=${index} />
          <span class="name">${member.name}${member.id === state.me && html` <em>Du</em>`}${member.id === state.group.admin && html` <em>Admin</em>`}
            <small>${number(done)} geschafft, ${number(missed.length)} verpasst${total ? `, ${number(total)}\u00a0Stück` : ''}</small></span>
          <span class="streak"><strong>${streak}</strong><small>${streak === 1 ? 'Tag' : 'Tage'} Serie</small></span>
        </button>
        <div class="recent" aria-hidden="true">${recent.map((d) => html`<i class=${cellClass(member, d, state, first)}></i>`)}</div>
      </li>`)}</ul>
    ${state.today >= state.start && html`<p class="hint">Die Kästchen zeigen die letzten 14 Tage, rechts ist heute.</p>`}
    <section class="card invite-card">
      <h2>Leute einladen</h2>
      <p class="muted">Schick den Link herum oder gib den Code weiter.</p>
      <p class="code" aria-label="Einladungscode">${state.group.code}</p>
      <${ShareButton} group=${state.group} primary />
      <p class="url">${state.group.url}</p>
    </section>`;
}

/* ---------- Jahr ---------- */

function cellClass(member, day, state, first) {
  const entry = member.entries[day];
  if (entry) return entry[1] ? 'cell late' : 'cell done';
  if (day === state.today && day >= state.start && day <= state.end) return 'cell today';
  if (day > state.today || day < first || day > state.end) return 'cell';
  return 'cell missed';
}

const MONTHS = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat('de-DE', { month: 'short', timeZone: 'UTC' })
  .format(new Date(Date.UTC(2027, i, 1))).slice(0, 3));

function Planner({ member, state, summary }) {
  const first = firstDay(member, state.start);
  const rows = [];
  for (let month = state.start.slice(0, 7); month <= state.end.slice(0, 7); month = addDays(month + '-28', 7).slice(0, 7)) {
    const length = Number(addDays(addDays(month + '-28', 7).slice(0, 7) + '-01', -1).slice(8));
    rows.push(html`<b>${MONTHS[Number(month.slice(5)) - 1]}</b>
      ${Array.from({ length: 31 }, (_, i) => {
        if (i >= length) return html`<i></i>`;
        const day = `${month}-${String(i + 1).padStart(2, '0')}`;
        const entry = member.entries[day];
        return html`<i class=${cellClass(member, day, state, first)} title=${`${shortDate(day)}${entry?.[0] ? `: ${entry[0]}` : ''}`}></i>`;
      })}`);
  }
  return html`<div class="planner" role="img" aria-label=${summary}>
    <b></b>${Array.from({ length: 31 }, (_, i) => html`<u>${(i + 1) % 5 === 0 || i === 0 ? i + 1 : ''}</u>`)}${rows}</div>`;
}

function Year({ state, person, setPerson, openDay }) {
  const member = state.members.find((m) => m.id === person) ?? state.members.find((m) => m.id === state.me);
  const isMe = member.id === state.me;
  const s = stats(member, state);
  const figures = [
    [s.streak, 'Tage in Serie'], [s.longest, 'längste Serie'],
    [s.total, 'Liegestütze'], [s.best, 'bester Tag'],
  ];
  return html`
    <div class="day-head"><h1>${isMe ? 'Dein Jahr' : `Das Jahr von ${member.name}`}</h1>
      <p class="muted">${plural(s.done, 'Tag', 'Tage')} geschafft, ${number(s.missed.length)} verpasst</p></div>
    ${state.members.length > 1 && html`<div class="chips" role="group" aria-label="Person auswählen">${state.members.map((m, i) => html`
      <button key=${m.id} aria-pressed=${m.id === member.id} onClick=${() => setPerson(m.id)}><${Avatar} member=${m} index=${i} />${m.name}</button>`)}</div>`}
    <section class="card">
      <${Planner} member=${member} state=${state} summary=${`Jahresplan: ${s.done} Tage geschafft, ${s.missed.length} verpasst`} />
      <ul class="legend">
        <li><i class="cell done"></i>geschafft</li><li><i class="cell late"></i>nachgetragen</li>
        <li><i class="cell missed"></i>verpasst</li><li><i class="cell today"></i>heute offen</li></ul>
    </section>
    <dl class="figures">${figures.map(([n, label]) => html`<div><dt>${label}</dt><dd>${number(n)}</dd></div>`)}</dl>
    ${isMe && s.missed.length > 0 && html`<section class="card"><h2>Vergessen einzutragen?</h2>
      <p class="muted">Tippe auf einen Tag, um ihn nachzutragen.</p>
      <div class="missed-days">${s.missed.slice().reverse().map((d) => html`<button class="secondary" onClick=${() => openDay(d)}>${shortDate(d)}</button>`)}</div></section>`}`;
}

/* ---------- Einstellungen ---------- */

const Switch = ({ label, hint, checked, disabled, onChange }) => html`<label class="switch">
  <span>${label}${hint && html`<small>${hint}</small>`}</span>
  <input type="checkbox" role="switch" checked=${checked} disabled=${disabled} onChange=${(e) => { const on = e.target.checked; e.target.checked = checked; onChange(on); }} /></label>`;

function CopyLink({ url, label, name }) {
  const [result, setResult] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setResult('Kopiert'); } catch { setResult('Kopieren ging nicht'); }
    setTimeout(() => setResult(''), 2500);
  };
  return html`<button class="link" aria-label=${result ? undefined : `${label} für ${name}`} onClick=${copy}>
    <span role="status">${result || label}</span></button>`;
}

function MyGroups({ state, setState, setGroup, openGroup }) {
  const [creating, setCreating] = useState(false);
  const [leaving, setLeaving] = useState(null);
  const { busy, error, run } = useAction();
  const add = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    run(async () => {
      const next = creating ? await api('POST', '/groups', { name: form.value.value })
        : await api('POST', '/groups/join', { code: form.value.value });
      form.reset();
      setCreating(false);
      setState(next);
      setGroup(next.groups.at(-1).id);
    });
  };
  const leave = (id) => run(async () => { setState(await api('DELETE', `/groups/${id}`)); setLeaving(null); });
  return html`<section class="card"><h2>Deine Gruppen</h2>
    <p class="muted">Dein Haken zählt in allen Gruppen. Die Leute sehen nur die Gruppe, in der sie selbst sind.</p>
    <ul class="people">${state.groups.map((g) => html`<li key=${g.id} class="my-group">
      <button class="name" onClick=${() => openGroup(g.id)}><span>${g.name}<small>${plural(g.members.length, 'Person', 'Personen')}</small></span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg></button>
      <${CopyLink} url=${g.url} label="Einladungslink kopieren" name=${g.name} />
      ${state.groups.length > 1 && (leaving === g.id
        ? html`<button class="danger" disabled=${busy} onClick=${() => leave(g.id)}>Wirklich verlassen</button>
            <button class="link" onClick=${() => setLeaving(null)}>Nein</button>`
        : html`<button class="link" aria-label=${`${g.name} verlassen`} onClick=${() => setLeaving(g.id)}>Verlassen</button>`)}
    </li>`)}</ul>
    <form class="inline" onSubmit=${add}>
      ${creating
        ? html`<input key="name" name="value" aria-label="Name der neuen Gruppe" placeholder="Gruppenname" required minlength="2" maxlength="40" autocomplete="off" />`
        : html`<input key="code" name="value" class="code-input" aria-label="Einladungscode" placeholder="Einladungscode" required autocomplete="off" autocapitalize="characters" spellcheck="false" />`}
      <button class="secondary" disabled=${busy}>${creating ? 'Gründen' : 'Beitreten'}</button></form>
    <${ErrorText}>${error}<//>
    <button class="link" onClick=${() => setCreating(!creating)}>${creating ? 'Mit Einladungscode beitreten' : 'Neue Gruppe gründen'}</button>
  </section>`;
}

/** Nur für Admins sichtbar, zeigt die Leute aus allen Gruppen, die man verwaltet. */
function MemberPasswords({ state }) {
  const [link, setLink] = useState(null); // { id, url }
  const { busy, error, run } = useAction();
  const managed = new Set(state.groups.filter((g) => g.admin === state.me).flatMap((g) => g.members));
  const others = state.everyone.filter((m) => m.id !== state.me && managed.has(m.id));
  if (!others.length) return null;
  return html`<section class="card"><h2>Passwort vergessen?</h2>
    <p class="muted">Als Admin kannst du anderen einen Link für ein neues Passwort schicken. Er gilt 24 Stunden und nur einmal. Schick ihn nur der Person selbst, denn wer ihn öffnet, kommt in ihr Konto. Hat sie Erinnerungen an, bekommt sie einen Hinweis.</p>
    <ul class="people">${others.map((m) => html`<li key=${m.id} class="member-reset">
      <${Avatar} member=${m} index=${state.everyone.indexOf(m)} />
      <span class="name">${m.name}</span>
      ${link?.id === m.id
        ? html`<${ShareLink} url=${link.url} label="Link teilen" primary text=${`Hallo ${m.name}, hier kannst du dein neues Passwort für die Liegestütze-Challenge setzen:`} />
            <p class="url">${link.url}</p>`
        : html`<button class="secondary" disabled=${busy} aria-label=${`Passwort-Link für ${m.name} erstellen`}
            onClick=${() => run(async () => setLink({ id: m.id, ...await api('POST', `/members/${m.id}/reset-link`) }))}>Link erstellen</button>`}
    </li>`)}</ul>
    <${ErrorText}>${error}<//></section>`;
}

function Settings({ state, setState, setGroup, openGroup, me, signOut }) {
  const [thisDevice, setThisDevice] = useState(false);
  const [telegramUrl, setTelegramUrl] = useState('');
  const [tested, setTested] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const push = useAction(), prefs = useAction(), account = useAction();
  const reachable = state.hasPush || state.telegram?.linked;

  useEffect(() => {
    pushSubscription().then((sub) => setThisDevice(!!sub && Notification.permission === 'granted' && state.hasPush));
  }, [state.hasPush]);
  useEffect(() => {
    if (state.telegram && !state.telegram.linked) api('POST', '/telegram/link').then((r) => setTelegramUrl(r.url), () => {});
  }, [state.telegram?.linked]);

  const togglePush = (on) => push.run(async () => {
    const next = on ? await enablePush(state.vapidKey) : await disablePush();
    if (next) setState(next);
    setThisDevice(on);
  });
  const savePrefs = (change) => prefs.run(async () => setState(await api('PUT', '/prefs', { ...state.prefs, ...change })));

  return html`
    <div class="day-head"><h1>Einstellungen</h1><p class="muted">Angemeldet als ${me.name}</p></div>
    <section class="card"><h2>Erinnerungen</h2>
      ${canPush ? html`<${Switch} label="Mitteilungen auf diesem Gerät" checked=${thisDevice} disabled=${push.busy} onChange=${togglePush} />`
        : html`<p class="muted">${isIos && !isInstalled
          ? 'Auf dem iPhone gehen Mitteilungen nur in der App vom Home-Bildschirm. In Safari: „Teilen“, dann „Zum Home-Bildschirm“.'
          : 'Dieser Browser unterstützt keine Mitteilungen.'}</p>`}
      ${state.telegram && (state.telegram.linked
        ? html`<${Switch} label="Nachrichten über Telegram" checked=${true} disabled=${push.busy}
            onChange=${() => push.run(async () => setState(await api('DELETE', '/telegram')))} />`
        : telegramUrl && html`<div class="row"><span>Telegram<small>Öffnet den Bot, dort auf „Start“ tippen</small></span>
            <a class="secondary" href=${telegramUrl} target="_blank" rel="noopener">Mit Telegram verbinden</a></div>`)}
      <${ErrorText}>${push.error}<//>
      ${reachable && html`
        <label class="row"><span>Uhrzeit<small>Nur, wenn der Haken noch fehlt</small></span>
          <input type="time" required value=${state.prefs.remindAt} onChange=${(e) => e.target.value && savePrefs({ remindAt: e.target.value })} /></label>
        <${Switch} label="Letzte Chance" hint="Noch einmal um 22:30 Uhr" checked=${state.prefs.lastCall} onChange=${(v) => savePrefs({ lastCall: v })} />
        <${Switch} label="Am Morgen danach" hint="Um 9 Uhr, wenn der Vortag fehlt" checked=${state.prefs.morningAfter} onChange=${(v) => savePrefs({ morningAfter: v })} />
        <${ErrorText}>${prefs.error}<//>
        <button class="secondary" disabled=${prefs.busy} onClick=${() => prefs.run(async () => { setTested(false); await api('POST', '/notify/test'); setTested(true); })}>Testnachricht schicken</button>
        ${tested && html`<p class="muted" role="status">Verschickt. Sie sollte in ein paar Sekunden da sein.</p>`}`}
    </section>
    <${MyGroups} state=${state} setState=${setState} setGroup=${setGroup} openGroup=${openGroup} />
    <${MemberPasswords} state=${state} />
    <section class="card"><h2>Konto</h2>
      <div class="buttons">
        <button class="secondary" disabled=${account.busy} onClick=${() => account.run(() => signOut('POST', '/logout'))}>Abmelden</button>
        ${confirm ? html`<button class="danger" disabled=${account.busy} onClick=${() => account.run(() => signOut('DELETE', '/account'))}>Endgültig löschen</button>
            <button class="link" onClick=${() => setConfirm(false)}>Abbrechen</button>`
          : html`<button class="link" onClick=${() => setConfirm(true)}>Konto löschen</button>`}
      </div>
      ${confirm && html`<p class="error">Damit sind alle deine Einträge weg, auch für die Gruppe.</p>`}
      <${ErrorText}>${account.error}<//></section>`;
}

/* ---------- App ---------- */

const TABS = [
  ['today', 'Heute', html`<circle cx="12" cy="12" r="8.5" /><path d="M8 12.3l2.8 2.8L16 9.6" />`],
  ['group', 'Gruppe', html`<circle cx="9" cy="8.5" r="3.5" /><path d="M2.5 19.5c.6-3.6 3-5.5 6.5-5.5s5.9 1.9 6.5 5.5M15.5 5.3a3.5 3.5 0 010 6.4M18 14.5c2 .7 3.2 2.4 3.5 5" />`],
  ['year', 'Jahr', html`<rect x="3.5" y="5" width="17" height="15" rx="1.5" /><path d="M3.5 10h17M8 3v4M16 3v4M9 10v10M15 10v10" />`],
];

// Änderungen, die noch nicht auf dem Server sind: { [tag]: { done, count } }
let pending = {};
let sendTimer;
let loadedVersion;

function withPending(state) {
  if (!state || !Object.keys(pending).length) return state;
  return { ...state, members: state.members.map((m) => {
    if (m.id !== state.me) return m;
    const entries = { ...m.entries };
    for (const [day, { done, count }] of Object.entries(pending)) {
      if (done) entries[day] = [count, entries[day]?.[1] ?? (day < state.today ? 1 : 0)];
      else delete entries[day];
    }
    return { ...m, entries };
  }) };
}

function App() {
  const [state, setServerState] = useState(undefined); // undefined: lädt, null: abgemeldet
  const [loadError, setLoadError] = useState('');
  const [route, setRoute] = useState(() => parsePath(location.pathname)); // die Adresse bestimmt die Ansicht
  const { tab } = route;
  const [saving, setSaving] = useState('');
  const [groupId, setGroupId] = useState(() => { try { return Number(localStorage.getItem('gruppe')); } catch { return 0; } });
  const [invite, setInvite] = useState(null);
  const inviteAction = useAction();
  const [resetToken, setResetToken] = useState(location.pathname === '/reset' ? location.hash.slice(1) : null);
  const [, rerender] = useState(0);
  const version = useRef(0); // verwirft Antworten, die älter sind als die letzte Änderung
  const signedIn = useRef(false);
  signedIn.current = !!state;

  const setState = (next) => { version.current++; setServerState(next); setLoadError(''); };

  const navigate = (path) => {
    const next = parsePath(path);
    if (path !== location.pathname) {
      history.replaceState({ scroll: scrollY }, ''); // für den Rückweg merken
      history.pushState(null, '', path);
    }
    setRoute(next);
    if (next.tab !== tab) scrollTo(0, 0);
  };
  const rememberGroup = (id) => {
    setGroupId(id);
    try { localStorage.setItem('gruppe', id); } catch { /* dann eben nur bis zum Schließen */ }
  };

  // Die tatsächlich gezeigte Ansicht. Weicht die Adresse ab (/gruppe ohne Nummer, unbekannte
  // Person, ungültiger Tag, Einladungslink), wird sie ohne neuen Verlaufseintrag berichtigt.
  const shown = useRef(null);
  shown.current = null;
  useEffect(() => {
    if (!shown.current) return;
    const { path, group } = shown.current;
    if (path !== location.pathname) history.replaceState(history.state, '', path);
    if (route.group && route.group === group && group !== groupId) rememberGroup(group);
  });
  useEffect(() => {
    history.scrollRestoration = 'manual';
    const onPop = (event) => {
      setRoute(parsePath(location.pathname));
      requestAnimationFrame(() => requestAnimationFrame(() => scrollTo(0, event.state?.scroll ?? 0)));
    };
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  const refresh = async (returning) => {
    const v = version.current;
    try {
      const next = await api('GET', '/state');
      // Nach einem Update beim Zurückkehren neu laden, damit Oberfläche und Server zusammenpassen.
      loadedVersion ??= next.version;
      if (returning === true && next.version !== loadedVersion && !Object.keys(pending).length) return location.reload();
      if (v === version.current) setState(next);
    } catch (err) {
      if (err.status === 401) setState(null);
      else setLoadError(err.message);
    }
  };

  const flush = async (options) => {
    clearTimeout(sendTimer);
    for (const [d, change] of Object.entries(pending)) {
      try {
        const next = await api('PUT', `/entries/${d}`, change, options);
        if (pending[d] === change) delete pending[d]; // inzwischen erneut geändert? dann behalten
        setState(next);
        setSaving('');
      } catch (err) {
        if (err.status === 401) { pending = {}; setState(null); return; }
        setSaving('failed');
      }
    }
  };
  const save = (d, done, count) => {
    version.current++;
    pending[d] = { done, count };
    rerender((n) => n + 1);
    clearTimeout(sendTimer);
    sendTimer = setTimeout(flush, 400);
  };
  save.retry = () => flush();

  useEffect(() => {
    const code = location.pathname.match(/^\/join\/([^/]+)/)?.[1];
    refresh().then(async () => {
      if (!signedIn.current) return;
      if (code) setInvite(await api('GET', `/invite/${code}`).catch(() => null));
      // Push-Adressen können sich ändern, darum beim Start abgleichen.
      const sub = await pushSubscription().catch(() => null);
      if (sub && Notification.permission === 'granted') api('POST', '/push', { sub: sub.toJSON() }).then(setState, () => {});
    });
    const onVisible = (event) => {
      if (document.visibilityState === 'hidden') { if (Object.keys(pending).length) flush({ keepalive: true }); return; }
      if (Object.keys(pending).length) flush();
      else if (signedIn.current) refresh(event?.type === 'visibilitychange');
    };
    const onOnline = () => onVisible();
    const onMessage = (e) => e.data?.open && navigate(e.data.open);
    document.addEventListener('visibilitychange', onVisible);
    addEventListener('online', onOnline);
    navigator.serviceWorker?.addEventListener('message', onMessage);
    const timer = setInterval(() => document.visibilityState === 'visible' && onVisible(), 30_000);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('online', onOnline);
      navigator.serviceWorker?.removeEventListener('message', onMessage);
    };
  }, []);

  if (resetToken !== null) {
    const leave = () => { history.replaceState(null, '', '/'); setResetToken(null); };
    return html`<${ResetPassword} token=${resetToken} onCancel=${leave} onState=${(next) => { pending = {}; leave(); setState(next); }} />`;
  }
  if (state === undefined) {
    return html`<div class="loading">${loadError
      ? html`<p>${loadError}</p><button class="secondary" onClick=${refresh}>Erneut versuchen</button>`
      : html`<div class="loader" role="status" aria-label="Lädt"></div>`}</div>`;
  }
  if (state === null) {
    return html`<${Welcome} onState=${(next, otherGroup) => { setState(next); setInvite(otherGroup); scrollTo(0, 0); }} />`;
  }

  const all = withPending(state);
  const group = all.groups.find((g) => g.id === route.group) ?? all.groups.find((g) => g.id === groupId) ?? all.groups[0];
  // Die Ansichten arbeiten mit der gewählten Gruppe, `everyone` sind die Leute aus allen Gruppen.
  const view = { ...all, group, everyone: all.members, members: group.members.map((id) => all.members.find((m) => m.id === id)) };
  const me = view.members.find((m) => m.id === view.me);
  const latest = view.today < view.end ? view.today : view.end;
  const person = group.members.includes(route.person) ? route.person : view.me;
  const day = route.day && route.day >= view.start && route.day < latest ? route.day : null; // null: immer der heutige Tag
  shown.current = { path: toPath({ tab, day, group: group.id, person }), group: group.id };

  const openDay = (d) => navigate(toPath({ tab: 'today', day: d === latest ? null : d }));
  const openGroup = (id) => navigate(toPath({ tab: 'group', group: id }));
  const openYear = (id) => navigate(toPath({ tab: 'year', group: group.id, person: id }));
  const props = {
    state: view, me, setState, save, saving,
    setGroup: (id) => (tab === 'group' ? openGroup(id) : rememberGroup(id)),
    day: day ?? latest, setDay: openDay, openDay,
    person, setPerson: openYear, showYear: openYear, openGroup,
    openSettings: () => navigate('/einstellungen'),
    signOut: async (method, path) => {
      const sub = await pushSubscription().catch(() => null);
      if (sub) await disablePush().catch(() => {});
      await api(method, path);
      pending = {};
      history.replaceState(null, '', '/');
      setRoute(parsePath('/'));
      setState(null);
    },
  };
  const View = { today: Today, group: Group, year: Year, settings: Settings }[tab];

  return html`
    <header class="bar">
      <span class="brand">Liegestütze <b>${view.start.slice(0, 4)}</b></span>
      <nav class="tabs" aria-label="Bereiche">${TABS.map(([id, label, icon]) => html`
        <button key=${id} aria-current=${tab === id ? 'page' : undefined} onClick=${() => navigate(toPath({ tab: id, group: group.id, person: view.me }))}>
          <svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>${label}</button>`)}</nav>
      <button class="me" aria-label="Einstellungen" aria-current=${tab === 'settings' ? 'page' : undefined} onClick=${props.openSettings}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.7" /><circle cx="8" cy="17" r="2.7" /></svg></button>
    </header>
    <main class=${`view view-${tab}`}>
      ${invite && !view.groups.some((g) => g.code === invite.code) && html`<section class="card"><h2>Bei „${invite.name}“ mitmachen?</h2>
        <p class="muted">Deine bisherigen Gruppen bleiben, und dein Haken zählt überall. Die neue Gruppe sieht auch deine bisherigen Einträge.</p>
        <${ErrorText}>${inviteAction.error}<//>
        <div class="buttons"><button class="primary" disabled=${inviteAction.busy} onClick=${() => inviteAction.run(async () => { const next = await api('POST', '/groups/join', { code: invite.code }); setState(next); setInvite(null); props.setGroup(next.groups.at(-1).id); })}>Beitreten</button>
        <button class="link" onClick=${() => setInvite(null)}>Nein danke</button></div></section>`}
      <${View} ...${props} />
    </main>`;
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
render(html`<${App} />`, document.getElementById('app'));
