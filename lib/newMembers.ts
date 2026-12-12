// New vs. established members (Dec 2026) — "this only pertains to
// members who have been fully initiated since the beginning of the
// semester." The Chapter Standards Checklist's per-member items (B1-B4,
// B6, C3/C4/C6, G3) are judged on members who were already initiated
// when the term started, so anyone who crossed *during* that term is
// left out of those reports by default (see the bylaws' proration rule
// for newly initiated members — initiated after a term's midpoint owes
// nothing for that term).
//
// Derived from Member.crossingTerm ("Fall 2026", "Spring 2024", ...)
// rather than stored, so it rolls over on its own: Fall 2026's new
// class counts as fully initiated for Spring 2027 with nobody touching
// anything. The Roster still lists everyone — it only shows a badge.

const SEASON_ORDER: Record<string, number> = {
  winter: 0,
  spring: 1,
  summer: 2,
  fall: 3,
  autumn: 3,
};

// "Fall 2026" -> a sortable number, or null when the label isn't a
// recognizable season + year (blank, a typo, a free-text note). Year
// can be 4-digit or 2-digit ("Fall '26", "Fall 26").
export function termOrdinal(label: string | null | undefined): number | null {
  if (!label) return null;
  const match = /^\s*(winter|spring|summer|fall|autumn)\b[\s,'’-]*(\d{2}|\d{4})\s*$/i.exec(label);
  if (!match) return null;
  const season = SEASON_ORDER[match[1].toLowerCase()];
  let year = Number(match[2]);
  if (match[2].length === 2) year += 2000;
  return year * 4 + season;
}

// True when the member crossed in `termLabel` or later, i.e. she wasn't
// fully initiated yet when that term began. A blank or unrecognizable
// crossing term counts as established — every older roster entry was
// added before this distinction existed, and quietly dropping someone
// from a standards report is the worse mistake.
export function isNewMember(crossingTerm: string | null | undefined, termLabel: string): boolean {
  const crossed = termOrdinal(crossingTerm);
  const term = termOrdinal(termLabel);
  if (crossed === null || term === null) return false;
  return crossed >= term;
}

export function excludeNewMembers<T extends { crossingTerm: string | null }>(
  members: T[],
  termLabel: string
): T[] {
  return members.filter((m) => !isNewMember(m.crossingTerm, termLabel));
}

// Export routes take `?includeNew=1` to put new members back in;
// anything else (including no param) leaves them out.
export function includeNewFromUrl(url: URL): boolean {
  const v = url.searchParams.get("includeNew");
  return v === "1" || v === "true";
}

// Crossing-term choices for /signup (Dec 2026) — a fixed Fall/Spring +
// year pair instead of free text, so every new sign-up lands in the
// exact "Fall 2026" shape termOrdinal() above reads. Years run from
// CROSSING_FIRST_YEAR through the current year, newest first.
export const CROSSING_SEASONS = ["Fall", "Spring"] as const;
const CROSSING_FIRST_YEAR = 2010;

export function crossingYears(now: Date = new Date()): number[] {
  const years: number[] = [];
  for (let y = now.getFullYear(); y >= CROSSING_FIRST_YEAR; y--) years.push(y);
  return years;
}

export function isValidCrossingTerm(value: string): boolean {
  const match = /^(Fall|Spring) (\d{4})$/.exec(value);
  if (!match) return false;
  return crossingYears().includes(Number(match[2]));
}
