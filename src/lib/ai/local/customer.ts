import type { Utterance } from './extract';

/**
 * Offline guess at who a recorded conversation was with.
 *
 * A pocket recorder knows nothing about the other people in the room, so the
 * customer has to come from what was said: their names as speakers, the
 * company they say they are from, an email address read out. This is the
 * no-network fallback; the model does the same job better when one is set.
 */

export type LocalCustomerGuess = {
  companyName: string;
  companyDomain: string;
  people: { name: string; title: string; email: string }[];
  dealName: string;
  dealValue: number;
  confidence: number;
};

const FREE_MAIL = /@(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|me|aol|proton|protonmail)\./i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A dot is allowed inside a word ("Booking.com") but never ends one, so a
// company at the end of a sentence does not swallow the next sentence's start.
const NAME_WORD = "[A-Z][A-Za-z0-9&'-]*(?:\\.[A-Za-z0-9]+)*";
// Later words may also be numbers or start with one: "Studio 54", "Area 9B".
const COMPANY = `(${NAME_WORD}(?:\\s(?:${NAME_WORD}|[0-9][A-Za-z0-9]*|of|and|&)){0,3})`;

const SELF = "(?:I'm|I am|[Ww]e're|[Ww]e are|I work|I run|I lead|I head|I manage|I own)";
const COMPANY_CUES = [
  new RegExp(`\\b${SELF}\\b[^.?!]{0,60}?\\b(?:at|from|with|for)\\s+${COMPANY}`),
  new RegExp(`\\b[Hh]ere at\\s+${COMPANY}`),
  // "I run Juniper Studio", "we founded Acme": the company follows the verb directly.
  new RegExp(`\\b(?:I|[Ww]e) (?:run|own|founded|started|co-founded)\\s+${COMPANY}`),
  new RegExp(`\\b[Oo]ur (?:company|firm|business|practice|agency),?\\s+${COMPANY}`),
];

/** "I'm the operations director at…", "I'm a senior buyer from…", "I lead data at…". */
const TITLE_CUES = [
  /\b(?:I'm|I am)\s+(?:the|a|an|your)\s+([a-zA-Z][a-zA-Z&/ -]{2,60}?)\s+(?:at|from|with|for|of|here)\b/,
  /\bI (?:lead|head|run|manage)\s+([a-zA-Z][a-zA-Z&/ -]{2,40}?)\s+(?:at|for|here)\b/,
  /\b(?:my (?:role|title|job) is|I work as (?:the|a|an))\s+([a-zA-Z][a-zA-Z&/ -]{2,60}?)(?:[.,]|\s+(?:at|for|here)\b|$)/,
];

/** An address is theirs only when they say so; one merely mentioned is not. */
const OWN_EMAIL = /\b(my|our|me|us|I'm|I am)\b/i;

/** Words that follow "at/from" but are not companies. */
const NOT_COMPANY = /^(The|This|That|Our|My|Your|Home|Work|Night|Noon|Lunch|Least|First|Last|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|I|We)$/;

const GENERIC_SPEAKER = /^(speaker|spk|unknown|participant|guest)\b/i;

export function guessCustomer(utterances: Utterance[]): LocalCustomerGuess {
  const theirs = utterances.filter((u) => u.isCustomer !== false);

  let companyName = '';
  for (const u of theirs) {
    for (const cue of COMPANY_CUES) {
      const m = cue.exec(u.text);
      const candidate = m?.[1]?.replace(/[.,]+$/, '').replace(/\s+(?:of|and|&)$/, '').trim();
      // "Monday's meeting": a possessive is a thing they came from, not an employer.
      const first = candidate?.split(/\s/)[0] ?? '';
      if (candidate && !/'s$/.test(first) && !NOT_COMPANY.test(first)) {
        companyName = candidate;
        break;
      }
    }
    if (companyName) break;
  }

  const emails = [
    ...new Set(
      theirs
        .filter((u) => OWN_EMAIL.test(u.text))
        .flatMap((u) => u.text.match(EMAIL) ?? [])
        .map((e) => e.toLowerCase()),
    ),
  ];
  const work = emails.find((e) => !FREE_MAIL.test(e));
  const companyDomain = work ? work.split('@')[1]! : '';

  const names = [
    ...new Set(
      utterances
        .filter((u) => u.isCustomer === true && u.speaker && !GENERIC_SPEAKER.test(u.speaker))
        .map((u) => u.speaker!.trim()),
    ),
  ].slice(0, 5);
  const people = names.map((name) => {
    const first = name.split(/\s+/)[0]!.toLowerCase();
    const email = emails.find((e) => e.startsWith(first)) ?? '';
    return { name, title: titleOf(utterances.filter((u) => u.speaker?.trim() === name)), email };
  });

  let dealValue = 0;
  const money = /\$\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|thousand|million)?\b/i;
  for (const u of utterances) {
    const m = money.exec(u.text);
    if (!m) continue;
    const base = Number(m[1]!.replace(/,/g, ''));
    const unit = (m[2] ?? '').toLowerCase();
    dealValue = Math.round(base * (unit === 'k' || unit === 'thousand' ? 1_000 : unit === 'm' || unit === 'million' ? 1_000_000 : 1));
    break;
  }

  const found = [companyName, companyDomain].filter(Boolean).length + (people.length > 0 ? 1 : 0);
  return {
    companyName,
    companyDomain,
    people,
    dealName: companyName ? `${companyName} opportunity` : '',
    dealValue,
    confidence: found === 0 ? 0.1 : Math.min(0.75, 0.35 + found * 0.15),
  };
}

const NOT_A_TITLE = /^(one|person|guy|bit|little|fan|customer|client|big|huge|new|long|lot)\b/i;

/** The job title a speaker gives for themselves, or ''. */
function titleOf(lines: Utterance[]): string {
  for (const u of lines) {
    for (const [i, cue] of TITLE_CUES.entries()) {
      const raw = cue.exec(u.text)?.[1]?.trim();
      if (!raw || NOT_A_TITLE.test(raw) || raw.split(' ').length > 6) continue;
      // "I lead data at Acme" names the function, not the title.
      const title = i === 1 ? `Head of ${raw}` : raw;
      return (title.charAt(0).toUpperCase() + title.slice(1)).slice(0, 140);
    }
  }
  return '';
}
