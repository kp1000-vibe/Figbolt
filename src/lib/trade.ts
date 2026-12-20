import { businessType } from './business-types';

/**
 * What a trade business needs to know about a job, beyond a generic CRM: the
 * property, the equipment and its age, whether something is urgent right now,
 * and the maintenance plan. Kept as ordinary customer facts, so each one has
 * its source sentence and its history.
 */

export const TRADE_FACTS = {
  urgent_issue: 'Urgent problem',
  property_address: 'Property address',
  equipment: 'Equipment',
  equipment_year: 'Installed',
  maintenance_plan: 'Maintenance plan',
  access_notes: 'Access and pets',
} as const;
export type TradeFactKey = keyof typeof TRADE_FACTS;

/** Set on the urgent fact once someone has dealt with it. */
export const HANDLED = 'Handled';
/** An urgent call older than this is history, not today's work. */
export const URGENT_DAYS = 14;
/** From this age, equipment is worth a replacement conversation. */
export const AGEING_YEARS = 10;

export function isTradeFact(key: string): key is TradeFactKey {
  return Object.hasOwn(TRADE_FACTS, key);
}

export function isTrade(businessKey: string | null | undefined): boolean {
  return businessType(businessKey).group === 'Home and trade services';
}

const BRANDS =
  'Trane|Carrier|Lennox|Goodman|Rheem|Ruud|Bryant|York|Daikin|Mitsubishi|Bosch|American Standard|Bradford White|Navien|Rinnai|Square D|Siemens|Eaton|Generac|Kohler|Tesla';
const UNITS =
  'furnace|air conditioner|AC unit|AC|heat pump|mini[- ]split|boiler|water heater|electrical panel|breaker panel|panel|generator|EV charger|sump pump|sewer line|septic tank|shingle roof|tile roof|metal roof|roof|irrigation system|sprinkler system|thermostat';
const EQUIPMENT = new RegExp(`\\b(?:(${BRANDS})\\s+)?(${UNITS})\\b`, 'gi');

const URGENT: [RegExp, string][] = [
  [/\b(?:smell(?:s|ing)?(?: of)? gas|gas (?:smell|leak))\b/i, 'Gas smell'],
  [/\b(?:burning smell|spark(?:s|ing)\b)/i, 'Sparks or burning smell'],
  [/\b(?:burst pipe|pipe (?:has )?burst)\b/i, 'Burst pipe'],
  [/\b(?:flooding|flooded|sewage|backed up)\b/i, 'Flooding or backed-up drain'],
  [/\bno heat\b|\b(?:furnace|heater|heat|boiler) (?:is |has )?(?:out|died|not working|stopped working)\b/i, 'No heat'],
  [/\bno (?:cooling|cold air|a\/?c)\b|\b(?:a\/?c|air conditioner) (?:is |has )?(?:out|died|not cooling|not working|stopped working)\b/i, 'No cooling'],
  [/\bno hot water\b/i, 'No hot water'],
  [/\bno (?:running )?water\b/i, 'No water'],
  [/\bno power\b|\blost power\b/i, 'No power'],
  [/\b(?:is|are|it's|been|active|actively|bad|still) (?:a )?leak(?:ing)?\b|\bleaking\b/i, 'Active leak'],
];
/** "There is no leak", "we fixed the leak": the opposite of urgent. */
const NOT_URGENT = /\b(?:no leaks?|not leaking|isn't leaking|stopped leaking|fixed|repaired|used to|last (?:year|winter|summer)|if (?:it|there))\b/i;

const ADDRESS =
  /\b\d{1,5}\s+(?:[NSEW]\.?\s+)?(?:[A-Z][a-z]+\s+){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Court|Ct|Boulevard|Blvd|Way|Place|Pl|Circle|Cir|Terrace|Ter)\b/;

const WORDS: Record<string, number> = {
  five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
};
const AGE = new RegExp(`\\b(\\d{1,2}|${Object.keys(WORDS).join('|')})[\\s-]+years?[\\s-]+old\\b`, 'i');
const INSTALLED = /\b(?:installed|put in|replaced|dates from|from|since)\s+(?:back\s+)?(?:in\s+)?((?:19|20)\d{2})\b/i;

const PLAN = /\b(?:maintenance|service)\s+(?:plan|agreement|contract|membership)\b/i;
/** Pets, parking, gates. Never a gate code or where a key is hidden. */
const ACCESS = /\b(?:dogs?|cats?|park(?:ing)?|side (?:door|gate)|back gate|basement|attic|crawl ?space)\b/i;
const SECRET = /\b(?:code|key|lockbox|password|alarm)\b/i;

export type TradeFact = { key: TradeFactKey; label: string; valueText: string; quote: string; confidence: number };

/** Trade details stated in some sentences, with the sentence each came from. */
export function extractTradeFacts(sentences: string[], now = new Date()): TradeFact[] {
  const found = new Map<TradeFactKey, TradeFact>();
  const units: string[] = [];
  const put = (key: TradeFactKey, valueText: string, quote: string, confidence = 0.75) => {
    if (!found.has(key)) found.set(key, { key, label: TRADE_FACTS[key], valueText, quote: quote.trim(), confidence });
  };

  for (const sentence of sentences) {
    let mentions = false;
    for (const m of sentence.matchAll(EQUIPMENT)) {
      mentions = true;
      const unit = /^(?:ac|ac unit|air conditioner)$/i.test(m[2]!) ? 'AC' : /^ev/i.test(m[2]!) ? 'EV charger' : m[2]!.toLowerCase();
      const brand = m[1] ? BRANDS.split('|').find((b) => b.toLowerCase() === m[1]!.toLowerCase()) : undefined;
      const name = brand ? `${brand} ${unit}` : unit.charAt(0).toUpperCase() + unit.slice(1);
      if (!units.some((u) => u.toLowerCase().endsWith(unit.toLowerCase()))) units.push(name);
      put('equipment', name, sentence);
    }

    const age = AGE.exec(sentence)?.[1]?.toLowerCase();
    const year = INSTALLED.exec(sentence)?.[1];
    // "From 2019" alone could be anything; it counts only beside equipment.
    if (mentions && year && Number(year) <= now.getFullYear()) put('equipment_year', year, sentence);
    else if (age && (mentions || units.length > 0)) {
      put('equipment_year', String(now.getFullYear() - (WORDS[age] ?? Number(age))), sentence, 0.65);
    }

    if (!NOT_URGENT.test(sentence)) {
      const hit = URGENT.find(([re]) => re.test(sentence));
      if (hit) put('urgent_issue', hit[1], sentence, 0.8);
    }

    const address = ADDRESS.exec(sentence)?.[0];
    if (address) put('property_address', address, sentence, 0.85);

    if (PLAN.test(sentence)) {
      const value = /\b(?:not interested|don't want|doesn't want|no thanks|cancel)/i.test(sentence)
        ? 'Declined'
        : /\b(?:interested|want|wants|sign(?:ed)? up|asked|ask|tell me|quote|would like)\b/i.test(sentence)
          ? 'Wants one'
          : /\b(?:on|has|have|already|member|renew)\b/i.test(sentence)
            ? 'On a plan'
            : null;
      if (value) put('maintenance_plan', value, sentence);
    }

    if (ACCESS.test(sentence) && !SECRET.test(sentence) && sentence.length <= 160) put('access_notes', sentence.trim(), sentence, 0.6);
  }

  const equipment = found.get('equipment');
  if (equipment && units.length > 1) equipment.valueText = units.slice(0, 5).join(', ');
  return [...found.values()];
}

/** Keep what was already known: a visit about the AC does not erase the furnace. */
export function mergeEquipment(known: string | null | undefined, next: string): string {
  const out = (known ?? '').split(/\s*,\s*/).filter(Boolean);
  for (const item of next.split(/\s*,\s*/).filter(Boolean)) {
    const generic = item.split(' ').slice(-1)[0]!.toLowerCase();
    const at = out.findIndex((o) => o.toLowerCase() === item.toLowerCase() || o.toLowerCase().endsWith(generic));
    if (at === -1) out.push(item);
    // "Trane furnace" says more than "Furnace".
    else if (item.length > out[at]!.length) out[at] = item;
  }
  return out.slice(0, 8).join(', ');
}
