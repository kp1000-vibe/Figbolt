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
const NAME_WORD = "[A-Z][A-Za-z0-9&'.-]*";
const COMPANY = `(${NAME_WORD}(?:\\s(?:${NAME_WORD}|of|and|&)){0,3})`;

const COMPANY_CUES = [
  new RegExp(`\\b(?:I'm|I am|we're|we are|I work|I run|I lead|I head)\\b[^.?!]{0,40}?\\b(?:at|from|with|for)\\s+${COMPANY}`),
  new RegExp(`\\bhere at\\s+${COMPANY}`),
  new RegExp(`\\b(?:our company|our firm|our team),?\\s+${COMPANY}`),
];

/** Words that follow "at/from" but are not companies. */
const NOT_COMPANY = /^(The|This|That|Our|My|Your|Home|Work|Night|Noon|Lunch|Least|First|Last|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|I|We)$/;

const GENERIC_SPEAKER = /^(speaker|spk|unknown|participant|guest)\b/i;

export function guessCustomer(utterances: Utterance[]): LocalCustomerGuess {
  const theirs = utterances.filter((u) => u.isCustomer !== false);

  let companyName = '';
  for (const u of theirs) {
    for (const cue of COMPANY_CUES) {
      const m = cue.exec(u.text);
      const candidate = m?.[1]?.replace(/[.,]+$/, '').trim();
      if (candidate && !NOT_COMPANY.test(candidate.split(/\s/)[0]!)) {
        companyName = candidate;
        break;
      }
    }
    if (companyName) break;
  }

  const emails = [...new Set(theirs.flatMap((u) => u.text.match(EMAIL) ?? []).map((e) => e.toLowerCase()))];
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
    return { name, title: '', email };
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
