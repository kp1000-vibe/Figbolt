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

/**
 * A voice memo is one person describing a conversation afterwards, so the
 * customer appears in the third person: "met Dana Whitfield, the operations
 * director at Acme Corp". The name must follow a lead-in word, or "Call with
 * Dana" would make a person called Call.
 */
const PERSON = "([A-Z][a-z]+(?:\\s[A-Z][a-z'-]+)?)";
const NARRATED = new RegExp(
  `\\b(?:[Ww]ith|[Mm]et|[Cc]alled|[Ss]aw|[Ee]mailed|[Vv]isited|to|and)\\s+${PERSON}` +
    `(?:,?\\s+(?:who is\\s+|who's\\s+|is\\s+)?(?:the|their|a|an)\\s+([a-z][a-zA-Z&/ -]{2,50}?))?` +
    `,?\\s+(?:from|at|of|with)\\s+${COMPANY}`,
  'g',
);
/** "Saw Maria Lopez about the furnace": first and last name, after a meeting verb. */
const HOMEOWNER = /\b(?:[Ww]ith|[Mm]et|[Cc]alled|[Ss]aw|[Vv]isited|[Qq]uoted)\s+([A-Z][a-z]+\s[A-Z][a-z'-]+)\b(?!\s+(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Inc|LLC|Ltd|Co)\b)/;

function guessNarrated(utterances: Utterance[]): LocalCustomerGuess {
  let companyName = '';
  const people: LocalCustomerGuess['people'] = [];
  for (const u of utterances) {
    for (const m of u.text.matchAll(NARRATED)) {
      const name = m[1]!;
      const company = m[3]!.replace(/[.,]+$/, '').replace(/\s+(?:of|and|&)$/, '').trim();
      const first = company.split(/\s/)[0] ?? '';
      if (NOT_COMPANY.test(name.split(' ')[0]!) || NOT_COMPANY.test(first) || /'s$/.test(first)) continue;
      if (!companyName) companyName = company;
      if (company === companyName && !people.some((p) => p.name === name) && people.length < 5) {
        const title = (m[2] ?? '').trim();
        people.push({ name, title: title ? title.charAt(0).toUpperCase() + title.slice(1) : '', email: '' });
      }
    }
  }

  // No company named: a homeowner, met by their full name.
  if (!companyName) {
    const m = utterances.map((u) => HOMEOWNER.exec(u.text)).find(Boolean);
    if (m) people.push({ name: m[1]!, title: '', email: '' });
  }

  const emails = [...new Set(utterances.flatMap((u) => u.text.match(EMAIL) ?? []).map((e) => e.toLowerCase()))];
  const work = emails.find((e) => !FREE_MAIL.test(e));
  for (const person of people) {
    person.email = emails.find((e) => e.startsWith(person.name.split(' ')[0]!.toLowerCase())) ?? '';
  }

  const found = [companyName, work].filter(Boolean).length + (people.length > 0 ? 1 : 0);
  return {
    companyName,
    companyDomain: work ? work.split('@')[1]! : '',
    people,
    dealName: companyName ? `${companyName} opportunity` : '',
    dealValue: dealValueOf(utterances),
    confidence: found === 0 ? 0.1 : Math.min(0.75, 0.35 + found * 0.15),
  };
}

function dealValueOf(utterances: Utterance[]): number {
  const money = /\$\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|thousand|million)?\b/i;
  for (const u of utterances) {
    const m = money.exec(u.text);
    if (!m) continue;
    const base = Number(m[1]!.replace(/,/g, ''));
    const unit = (m[2] ?? '').toLowerCase();
    return Math.round(base * (unit === 'k' || unit === 'thousand' ? 1_000 : unit === 'm' || unit === 'million' ? 1_000_000 : 1));
  }
  return 0;
}

export function guessCustomer(utterances: Utterance[], options: { narrated?: boolean } = {}): LocalCustomerGuess {
  if (options.narrated) return guessNarrated(utterances);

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

  const dealValue = dealValueOf(utterances);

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
