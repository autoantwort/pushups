// Reine Rechenlogik, von Browser und Server gemeinsam genutzt.
// Tage sind immer Strings im Format JJJJ-MM-TT und damit direkt vergleichbar.

export function addDays(day, n) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
}

/** Erster Tag, der für jemanden zählt: Beitritt, oder früher, falls schon Früheres eingetragen ist. */
export function firstDay({ joined, entries }, start) {
  let first = joined > start ? joined : start;
  for (const day in entries) if (day >= start && day < first) first = day;
  return first;
}

/** entries: { [tag]: [anzahl | null, nachgetragen (0/1)] } */
export function stats(member, { start, end, today }) {
  const { entries } = member;
  const first = firstDay(member, start);
  const last = today < end ? today : end;
  let done = 0, total = 0, best = 0, run = 0, longest = 0;
  const missed = [];
  for (let day = first; day <= last; day = addDays(day, 1)) {
    const entry = entries[day];
    if (entry) {
      done++;
      run++;
      total += entry[0] ?? 0;
      best = Math.max(best, entry[0] ?? 0);
      longest = Math.max(longest, run);
    } else if (day !== today) {
      // Der heutige Tag ist noch offen und unterbricht die Serie nicht.
      missed.push(day);
      run = 0;
    }
  }
  return { done, total, best, longest, streak: run, missed };
}
