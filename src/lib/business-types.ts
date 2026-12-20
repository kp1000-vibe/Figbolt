/**
 * What kind of business a workspace is, and what that changes.
 *
 * An HVAC company does not have "accounts" and "deals"; it has customers and
 * jobs, it goes out on site visits, and what matters in a conversation is the
 * age of the furnace, whether there is no heat right now, and whether the
 * customer is on a maintenance plan. A consultant has clients and projects.
 * Picking the business type once, in onboarding or Settings, changes:
 *
 *   - the words the app uses (navigation, page titles, buttons)
 *   - the pipeline stages a new workspace starts with
 *   - which sections are shown (a plumber has no use for "Product signals")
 *   - what the AI listens for in conversations, and how follow-ups read
 *   - the starter questions offered to Ask Bolt
 *
 * Pure data, safe on server and client. The stored value is a key below; an
 * unknown or missing key behaves as `other`, which is today's generic CRM.
 */

export type Terms = {
  account: string;
  accounts: string;
  deal: string;
  deals: string;
  meeting: string;
  meetings: string;
  pipeline: string;
};

export type StagePreset = {
  name: string;
  probability: number;
  type: 'open' | 'won' | 'lost';
  color: string;
  entryCriteria: string;
};

export type BusinessType = {
  key: string;
  label: string;
  group: 'Home and trade services' | 'Professional services' | 'Other';
  /** One line shown under the choice in onboarding. */
  blurb: string;
  terms: Terms;
  stages: StagePreset[];
  /** Read by the AI with every conversation it reads, as trusted configuration. */
  aiFocus: string;
  /** Starter questions for Ask Bolt on Home. */
  askExamples: string[];
  /** Sidebar sections that make no sense for this business. */
  hide: string[];
  /** Integrations to suggest first, by provider key. */
  suggested: string[];
  /** Prefills for the company description, used only when it is empty. */
  prefill: { whatWeSell: string; idealCustomer: string };
};

const COLORS = { new: '#8b9bb4', mid: '#5b8def', quote: '#7c6df2', late: '#e0954a', won: '#3fa66b', lost: '#c85a5a' };

const SALES_TERMS: Terms = { account: 'Account', accounts: 'Accounts', deal: 'Deal', deals: 'Deals', meeting: 'Meeting', meetings: 'Meetings', pipeline: 'Pipeline' };
const TRADE_TERMS: Terms = { account: 'Customer', accounts: 'Customers', deal: 'Job', deals: 'Jobs', meeting: 'Visit', meetings: 'Visits', pipeline: 'Jobs board' };
const CLIENT_TERMS: Terms = { account: 'Client', accounts: 'Clients', deal: 'Project', deals: 'Projects', meeting: 'Meeting', meetings: 'Meetings', pipeline: 'Projects board' };

/** The job flow every trade shares: request, visit, quote, yes, booked, done. */
function tradeStages(visit: string, done: string): StagePreset[] {
  return [
    { name: 'New request', probability: 10, type: 'open', color: COLORS.new, entryCriteria: 'A customer has asked for help and given a way to reach them.' },
    { name: `${visit} booked`, probability: 30, type: 'open', color: COLORS.mid, entryCriteria: 'A date and address are agreed for someone to look at the job.' },
    { name: 'Quote sent', probability: 50, type: 'open', color: COLORS.quote, entryCriteria: 'A written price has gone to the customer.' },
    { name: 'Approved', probability: 80, type: 'open', color: COLORS.late, entryCriteria: 'The customer has said yes to the quote.' },
    { name: done, probability: 100, type: 'won', color: COLORS.won, entryCriteria: 'The work is finished and invoiced.' },
    { name: 'Lost', probability: 0, type: 'lost', color: COLORS.lost, entryCriteria: 'The customer went elsewhere or decided not to go ahead.' },
  ];
}

const PROJECT_STAGES: StagePreset[] = [
  { name: 'Enquiry', probability: 10, type: 'open', color: COLORS.new, entryCriteria: 'A potential client has described what they need.' },
  { name: 'Discovery call', probability: 25, type: 'open', color: COLORS.mid, entryCriteria: 'A first conversation has happened and the need is real.' },
  { name: 'Proposal sent', probability: 50, type: 'open', color: COLORS.quote, entryCriteria: 'Scope and price are in writing with the client.' },
  { name: 'Agreed', probability: 85, type: 'open', color: COLORS.late, entryCriteria: 'The client has accepted; contract or deposit pending.' },
  { name: 'Won', probability: 100, type: 'won', color: COLORS.won, entryCriteria: 'Signed, or the deposit is paid.' },
  { name: 'Lost', probability: 0, type: 'lost', color: COLORS.lost, entryCriteria: 'The client chose not to proceed.' },
];

const PHOTO_STAGES: StagePreset[] = [
  { name: 'Enquiry', probability: 10, type: 'open', color: COLORS.new, entryCriteria: 'Someone has asked about a shoot, with a date or an occasion.' },
  { name: 'Consultation', probability: 30, type: 'open', color: COLORS.mid, entryCriteria: 'You have talked through the date, the place and what they want.' },
  { name: 'Quote sent', probability: 50, type: 'open', color: COLORS.quote, entryCriteria: 'A package and price are in writing with the client.' },
  { name: 'Date held', probability: 80, type: 'open', color: COLORS.late, entryCriteria: 'The client has said yes; contract or deposit pending.' },
  { name: 'Booked', probability: 100, type: 'won', color: COLORS.won, entryCriteria: 'The contract is signed and the deposit is paid.' },
  { name: 'Lost', probability: 0, type: 'lost', color: COLORS.lost, entryCriteria: 'The client booked someone else, or the date was not free.' },
];

const SALES_STAGES: StagePreset[] = [
  { name: 'Discovery', probability: 10, type: 'open', color: COLORS.new, entryCriteria: 'A named owner has described a real, current problem.' },
  { name: 'Evaluation', probability: 30, type: 'open', color: COLORS.mid, entryCriteria: 'Technical fit confirmed; security or IT review under way.' },
  { name: 'Proposal', probability: 55, type: 'open', color: COLORS.quote, entryCriteria: 'Pricing shared and scope agreed with the champion.' },
  { name: 'Negotiation', probability: 78, type: 'open', color: COLORS.late, entryCriteria: 'Commercial terms under discussion; procurement or legal engaged.' },
  { name: 'Closed Won', probability: 100, type: 'won', color: COLORS.won, entryCriteria: 'Contract signed.' },
  { name: 'Closed Lost', probability: 0, type: 'lost', color: COLORS.lost, entryCriteria: 'The customer chose not to proceed.' },
];

/** Sections a trade business does not use. */
const TRADE_HIDE = ['/product-signals', '/prospecting'];

const TRADE_FOCUS = (equipment: string, urgent: string) =>
  `This is a ${'{label}'} business serving homeowners, landlords and property managers. From each conversation, note: the property address and who owns it; ${equipment}; whether it is urgent (${urgent}); the quote and when it was promised; access, pets or parking notes; warranties, permits and financing; and whether the customer is on, or wants, a maintenance plan. Follow-ups confirm the visit time, the quote and the next step in plain, friendly language a homeowner understands.`;

export const BUSINESS_TYPES: BusinessType[] = [
  {
    key: 'hvac',
    label: 'HVAC',
    group: 'Home and trade services',
    blurb: 'Heating, cooling and ventilation installs and repairs.',
    terms: TRADE_TERMS,
    stages: tradeStages('Visit', 'Job done'),
    aiFocus: TRADE_FOCUS('the equipment (furnace, AC, heat pump, boiler), its brand, age and size, and any refrigerant or filter details', 'no heat, no cooling, a gas smell, water leaking from a unit'),
    askExamples: ['Which quotes have had no reply for a week?', 'Whose maintenance plan is due this season?', 'Which customers have systems over 15 years old?'],
    hide: TRADE_HIDE,
    suggested: ['pocket', 'google_calendar', 'gmail'],
    prefill: { whatWeSell: 'Heating, cooling and ventilation installation, repair and maintenance plans.', idealCustomer: 'Homeowners and property managers in our service area.' },
  },
  {
    key: 'plumbing',
    label: 'Plumbing',
    group: 'Home and trade services',
    blurb: 'Repairs, installs, drains and water heaters.',
    terms: TRADE_TERMS,
    stages: tradeStages('Visit', 'Job done'),
    aiFocus: TRADE_FOCUS('the fixture or system (water heater, pipes, drain, sewer line), its age and location', 'an active leak, no water, a blocked drain, a burst pipe'),
    askExamples: ['Which quotes are still waiting on an answer?', 'Who had a water heater over 10 years old?', 'Which emergency calls turned into bigger jobs?'],
    hide: TRADE_HIDE,
    suggested: ['pocket', 'google_calendar', 'gmail'],
    prefill: { whatWeSell: 'Plumbing repairs, installations, drain cleaning and water heaters.', idealCustomer: 'Homeowners, landlords and small commercial properties nearby.' },
  },
  {
    key: 'electrical',
    label: 'Electrical',
    group: 'Home and trade services',
    blurb: 'Wiring, panels, EV chargers and repairs.',
    terms: TRADE_TERMS,
    stages: tradeStages('Visit', 'Job done'),
    aiFocus: TRADE_FOCUS('the panel size and age, the circuits involved, and requests like EV chargers, generators, solar or lighting', 'no power, sparking, burning smell, a tripped main'),
    askExamples: ['Which EV charger quotes are still open?', 'Which jobs are waiting on a permit or inspection?', 'Who asked about a panel upgrade?'],
    hide: TRADE_HIDE,
    suggested: ['pocket', 'google_calendar', 'gmail'],
    prefill: { whatWeSell: 'Electrical repairs, panel upgrades, EV chargers and new wiring.', idealCustomer: 'Homeowners, builders and small businesses in our area.' },
  },
  {
    key: 'roofing',
    label: 'Roofing',
    group: 'Home and trade services',
    blurb: 'Roof repairs, replacements and inspections.',
    terms: TRADE_TERMS,
    stages: tradeStages('Inspection', 'Job done'),
    aiFocus: TRADE_FOCUS('the roof type and age, the area in square feet, materials, and any storm damage', 'an active leak, storm damage'),
    askExamples: ['Which inspections have not turned into quotes?', 'Which jobs are waiting on an insurance claim?', 'Who mentioned storm damage?'],
    hide: TRADE_HIDE,
    suggested: ['pocket', 'google_calendar', 'gmail'],
    prefill: { whatWeSell: 'Roof inspections, repairs and full replacements.', idealCustomer: 'Homeowners and property managers, often after storm damage.' },
  },
  {
    key: 'landscaping',
    label: 'Landscaping',
    group: 'Home and trade services',
    blurb: 'Design, installs and recurring yard care.',
    terms: TRADE_TERMS,
    stages: tradeStages('Visit', 'Job done'),
    aiFocus: TRADE_FOCUS('the property size, the work (design, planting, irrigation, hardscape, mowing) and how often it recurs', 'storm cleanup, an irrigation leak, an event date'),
    askExamples: ['Which seasonal contracts are up for renewal?', 'Which design quotes are still open?', 'Who wants weekly service?'],
    hide: TRADE_HIDE,
    suggested: ['pocket', 'google_calendar', 'instagram'],
    prefill: { whatWeSell: 'Landscape design, installation and recurring yard maintenance.', idealCustomer: 'Homeowners and HOAs who want a reliable crew.' },
  },
  {
    key: 'cleaning',
    label: 'Cleaning',
    group: 'Home and trade services',
    blurb: 'Home and commercial cleaning services.',
    terms: TRADE_TERMS,
    stages: tradeStages('Walkthrough', 'Booked'),
    aiFocus: TRADE_FOCUS('the size of the space, rooms, frequency (one-off, weekly, monthly) and special requests', 'a move-out deadline, an event'),
    askExamples: ['Which one-off cleans could become regular clients?', 'Which quotes are still waiting?', 'Who asked for a move-out clean?'],
    hide: TRADE_HIDE,
    suggested: ['instagram', 'google_calendar', 'gmail'],
    prefill: { whatWeSell: 'Recurring and one-off home and office cleaning.', idealCustomer: 'Busy households and small offices nearby.' },
  },
  {
    key: 'contractor',
    label: 'General contractor',
    group: 'Home and trade services',
    blurb: 'Remodels, renovations and builds.',
    terms: { ...TRADE_TERMS, deal: 'Project', deals: 'Projects', pipeline: 'Projects board' },
    stages: tradeStages('Site visit', 'Project done'),
    aiFocus: TRADE_FOCUS('the rooms and scope (kitchen, bath, addition), the budget, finishes chosen and subcontractors needed', 'water damage, a hard move-in date'),
    askExamples: ['Which bids are waiting on a decision?', 'Which projects are waiting on permits?', 'What budget did each open project mention?'],
    hide: TRADE_HIDE,
    suggested: ['pocket', 'google_calendar', 'gmail'],
    prefill: { whatWeSell: 'Kitchen, bath and whole-home remodels and additions.', idealCustomer: 'Homeowners planning a renovation in the next six months.' },
  },
  {
    key: 'photography',
    label: 'Photography',
    group: 'Professional services',
    blurb: 'Weddings, portraits, events and commercial shoots.',
    terms: { ...CLIENT_TERMS, deal: 'Shoot', deals: 'Shoots', pipeline: 'Shoots board' },
    stages: PHOTO_STAGES,
    aiFocus:
      'This is a photography business serving couples, families and companies. From each conversation, note the type of shoot (wedding, engagement, portrait, newborn, event, product), the date and whether it is flexible, the location, how many people and hours, the package and price discussed, whether the deposit and contract are done, must-have shots, who else decides or pays, and what was promised: gallery date, number of edited photos, prints or albums, and usage rights for commercial work. Follow-ups are warm and personal: confirm the date and place, and say what the client needs to do to hold it.',
    askExamples: ['Which quotes are still waiting on an answer?', 'Who has not paid a deposit yet?', 'Which galleries have I promised, and when?'],
    hide: ['/product-signals', '/prospecting'],
    suggested: ['instagram', 'google_calendar', 'gmail'],
    prefill: { whatWeSell: 'Wedding, portrait, event and commercial photography, with edited galleries and albums.', idealCustomer: 'Couples, families and local businesses planning a shoot.' },
  },
  {
    key: 'interior_design',
    label: 'Interior design',
    group: 'Professional services',
    blurb: 'Design projects for homes and businesses.',
    terms: CLIENT_TERMS,
    stages: PROJECT_STAGES,
    aiFocus: 'This is an interior design studio. From each conversation, note the rooms and scope, style preferences, budget, timeline, decision makers (couples often both decide), samples or selections promised, and supplier lead times. Follow-ups are warm and visual: recap what was chosen and what the client will receive next.',
    askExamples: ['Which proposals are waiting on the client?', 'What selections did I promise to send?', 'Which clients mentioned a move-in date?'],
    hide: ['/product-signals'],
    suggested: ['pocket', 'instagram', 'gmail'],
    prefill: { whatWeSell: 'Residential and small commercial interior design, from concept to installation.', idealCustomer: 'Homeowners and small businesses renovating or moving.' },
  },
  {
    key: 'consulting',
    label: 'Consulting',
    group: 'Professional services',
    blurb: 'Advisory and project work for businesses.',
    terms: CLIENT_TERMS,
    stages: PROJECT_STAGES,
    aiFocus: 'This is a consulting practice. From each conversation, note the client’s problem, scope, budget, timeline, decision process and stakeholders, and every deliverable promised. Follow-ups are concise and professional: recap the agreed scope and next steps.',
    askExamples: ['Which proposals have had no reply?', 'What did I promise each client this week?', 'Which clients mentioned budget for next quarter?'],
    hide: ['/product-signals'],
    suggested: ['gmail', 'google_calendar', 'zoom'],
    prefill: { whatWeSell: 'Advisory and project work for small and mid-sized businesses.', idealCustomer: 'Owners and leaders with a clear problem and budget to fix it.' },
  },
  {
    key: 'agency',
    label: 'Agency or studio',
    group: 'Professional services',
    blurb: 'Marketing, creative or web projects.',
    terms: CLIENT_TERMS,
    stages: PROJECT_STAGES,
    aiFocus: 'This is a creative or marketing agency. From each conversation, note the brief, deliverables, budget, deadlines, approval chain and feedback rounds, and any retainer discussion. Follow-ups recap the brief and the agreed next milestone.',
    askExamples: ['Which proposals are still open?', 'Which clients could move to a retainer?', 'What deadlines did clients mention?'],
    hide: ['/product-signals'],
    suggested: ['gmail', 'zoom', 'instagram'],
    prefill: { whatWeSell: 'Brand, web and marketing projects, and monthly retainers.', idealCustomer: 'Growing small businesses that need a reliable creative partner.' },
  },
  {
    key: 'coaching',
    label: 'Coaching',
    group: 'Professional services',
    blurb: 'Coaching and training programmes.',
    terms: { ...CLIENT_TERMS, deal: 'Engagement', deals: 'Engagements', meeting: 'Session', meetings: 'Sessions', pipeline: 'Engagements board' },
    stages: PROJECT_STAGES,
    aiFocus: 'This is a coaching practice. From each conversation, note the client’s goals, the programme or package discussed, price, start date and who pays, and any commitments either side made. Follow-ups are encouraging and specific about the next session.',
    askExamples: ['Who had a discovery call but has not started?', 'Which clients’ programmes end this month?', 'What goals did each client set?'],
    hide: ['/product-signals', '/prospecting'],
    suggested: ['zoom', 'google_calendar', 'instagram'],
    prefill: { whatWeSell: 'One-to-one and group coaching programmes.', idealCustomer: 'Professionals and founders committed to a specific goal.' },
  },
  {
    key: 'software',
    label: 'Software or B2B sales',
    group: 'Other',
    blurb: 'Selling a product to other businesses.',
    terms: SALES_TERMS,
    stages: SALES_STAGES,
    aiFocus: 'This is a B2B company selling a product. From each conversation, note pain points, budget, seats, timeline, the decision process, competitors, security or integration requirements, and product requests.',
    askExamples: ['Which deals are most likely to close this month?', 'Which customers mentioned SOC 2?', 'What objections keep coming up?'],
    hide: [],
    suggested: ['gmail', 'google_calendar', 'zoom'],
    prefill: { whatWeSell: '', idealCustomer: '' },
  },
  {
    key: 'other',
    label: 'Something else',
    group: 'Other',
    blurb: 'Any other small business.',
    terms: SALES_TERMS,
    stages: SALES_STAGES,
    aiFocus: '',
    askExamples: ['Which deals are most likely to close this month?', 'Which customers mentioned SOC 2?', 'What objections keep coming up in enterprise deals?'],
    hide: [],
    suggested: ['pocket', 'gmail', 'google_calendar'],
    prefill: { whatWeSell: '', idealCustomer: '' },
  },
];

export const BUSINESS_TYPE_KEYS = BUSINESS_TYPES.map((b) => b.key) as [string, ...string[]];

export function businessType(key: string | null | undefined): BusinessType {
  const found = BUSINESS_TYPES.find((b) => b.key === key) ?? BUSINESS_TYPES.find((b) => b.key === 'other')!;
  return { ...found, aiFocus: found.aiFocus.replace('{label}', found.label) };
}

export function termsFor(key: string | null | undefined): Terms {
  return businessType(key).terms;
}

/** The line the AI reads about this business, or '' for a generic one. */
export function businessAiContext(key: string | null | undefined): string {
  const b = businessType(key);
  return b.aiFocus ? `Business type: ${b.label}. ${b.aiFocus}` : '';
}
