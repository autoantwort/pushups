// Alle Tage und Uhrzeiten beziehen sich auf eine Zeitzone, damit für die ganze
// Gruppe derselbe Tag gilt, egal wo der Server steht.
export function createClock({ timeZone = 'Europe/Berlin', now = () => new Date() } = {}) {
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  return {
    timeZone,
    ms: () => now().getTime(),
    local() {
      const [day, time] = fmt.format(now()).split(' ');
      return { day, time };
    },
  };
}
