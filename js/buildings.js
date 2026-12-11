// Pure adapters for the Registrar's building tables and for building names.

export function pickHoursTerm(hours, current, warn = console.warn) {
  const want = (current?.termName ?? '').toLowerCase().replace(/\s+/g, '-');
  const terms = Object.entries(hours?.terms ?? {});
  const exact = terms.find(([slug]) => slug.startsWith(want));
  if (exact) return exact;
  // Borrowing a different term's table invents door hours. Missing data is
  // represented as unknown instead.
  warn(`Vacant: no published hours for ${current?.termName}; all buildings will read unknown.`);
  return [null, null];
}

export function hoursFor(hoursTerm, code, day) {
  const record = hoursTerm?.buildings?.[code];
  if (!record) return undefined;
  return record.hours[day];
}

export function shortName(name) {
  const value = String(name ?? '');
  const cut = value.indexOf(' - ');
  if (!(value.length > 24 && cut > 0)) return value;
  const tail = value.slice(cut + 3);
  // "Physical Activity and Education Services - PAES": the tail is initials.
  return /^[A-Z0-9]+$/.test(tail) ? value.slice(0, cut) : tail;
}

// What people call the building: "Enarson", "Smith Lab", "Hagerty Hall".
export function spoken(name) {
  return shortName(name)
    .replace(/ Classroom Building$/, '')
    .replace(/ Building$/, '')
    .replace(/ Laborator(y|ies)$/, ' Lab')
    .replace(/ Systems Engineering$/, ' Systems')
    .replace(/^Eighteenth Ave, 209 W$/, '18th Ave');
}
