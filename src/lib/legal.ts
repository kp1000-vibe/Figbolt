/**
 * Who stands behind Figbolt, for the privacy policy, terms and the account
 * deletion page. One place, so the three pages and the store listing agree.
 *
 * The contact address must be a mailbox someone reads: app stores and
 * privacy law both require a working way to reach the operator.
 */
export const LEGAL = {
  product: 'Figbolt',
  operator: 'Aradhana Panigrahy',
  location: 'California, United States',
  contactEmail: process.env['NEXT_PUBLIC_LEGAL_CONTACT_EMAIL'] || 'privacy@figbolt.com',
  /** When the policy and terms last changed. Update with any change to their text. */
  effective: 'November 29, 2026',
} as const;
