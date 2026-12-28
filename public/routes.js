// Adressen der Ansichten. Neue Pfade auch in server/app.js freigeben.
//   /  /tag/2027-01-05  /gruppe/3  /jahr/3/7 (Gruppe, Person)  /einstellungen

const id = (s) => (/^\d+$/.test(s ?? '') ? Number(s) : null);

export function parsePath(path) {
  const [, view, a, b] = path.split('/');
  switch (view) {
    case 'tag': return { tab: 'today', day: /^\d{4}-\d\d-\d\d$/.test(a ?? '') ? a : null };
    case 'gruppe': return { tab: 'group', group: id(a) };
    case 'jahr': return { tab: 'year', group: id(a), person: id(b) };
    case 'einstellungen': return { tab: 'settings' };
    default: return { tab: 'today', day: null };
  }
}

export function toPath({ tab, day, group, person }) {
  switch (tab) {
    case 'group': return `/gruppe/${group}`;
    case 'year': return `/jahr/${group}/${person}`;
    case 'settings': return '/einstellungen';
    default: return day ? `/tag/${day}` : '/';
  }
}
