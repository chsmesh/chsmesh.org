// What each public form may send: the field specs for every submission kind,
// which kinds become pull requests (content kinds) and which are only
// forwarded (contact kinds), and the honeypot trap field. Data only; validate.mjs applies the specs.

import { SITE_TIME_ZONE } from './time-zone.mjs';

// ---------------------------------------------------------------------------
// Field specs. Each kind lists the fields the public form sends; anything not
// listed is dropped, so a submitter cannot smuggle extra front matter in.

/**
 * One field's spec. `type` picks the checker in validate.mjs, so a type
 * that does not exist fails the type check here rather than at run time.
 * @typedef {{ required?: boolean }} FieldOptions
 * @typedef {FieldOptions & { type: 'string', max: number }} StringField
 * @typedef {FieldOptions & { type: 'number', min: number, max: number, integer?: boolean }} NumberField
 * @typedef {FieldOptions & { type: 'enum', values: string[] }} EnumField
 * @typedef {FieldOptions & { type: 'email' }} EmailField
 * @typedef {FieldOptions & { type: 'url' }} UrlField
 * @typedef {FieldOptions & { type: 'datetime', timeZone: string }} DatetimeField
 * @typedef {FieldOptions & { type: 'coords' }} CoordsField
 * @typedef {FieldOptions & { type: 'stringList', maxItems: number, maxLen: number }} StringListField
 * @typedef {FieldOptions & { type: 'links', maxItems: number }} LinksField
 * @typedef {FieldOptions & { type: 'photos', minItems: number, maxItems: number, maxBytes: number, maxDimension: number, maxAlt: number }} PhotosField
 * @typedef {StringField | NumberField | EnumField | EmailField | UrlField | DatetimeField | CoordsField | StringListField | LinksField | PhotosField} FieldSpec
 */

/**
 * What a content kind's form may send: its entries go to `collection` and
 * open a pull request. `maxBodyBytes` overrides the request body cap.
 * `reviewChecklist` adds this kind's items to the pull request's review
 * checklist, after the ones every kind gets.
 * @typedef {object} ContentKindSpec
 * @property {string} label
 * @property {string} collection
 * @property {undefined} [contactOnly]
 * @property {number} [maxBodyBytes]
 * @property {Record<string, FieldSpec>} fields
 * @property {string[]} [reviewChecklist]
 */

/**
 * What a contact-only kind's form may send: it is forwarded to Discord under
 * `contactLabels`, in that order, and never published. The notice's title is
 * the `contactTitle` field, which must be a required one.
 * @typedef {object} ContactKindSpec
 * @property {string} label
 * @property {true} contactOnly
 * @property {number} [maxBodyBytes]
 * @property {Record<string, FieldSpec>} fields
 * @property {Record<string, string>} contactLabels
 * @property {string} contactTitle
 */

/**
 * A kind that becomes a content file and a pull request.
 * @typedef {'guide' | 'meetup' | 'resource' | 'build'} ContentKind
 */

/**
 * A kind that is only forwarded to the moderators.
 * @typedef {'host'} ContactKind
 */

/**
 * A submission kind: the last segment of /api/submit/<kind>.
 * @typedef {ContentKind | ContactKind} Kind
 */

/**
 * A string field of at most `max` characters: a one-line value or a long text.
 * @param {number} max
 * @param {FieldOptions} [extra]
 * @returns {StringField}
 */
const string = (max, extra = {}) => ({ type: 'string', max, ...extra });
/**
 * @param {number} min
 * @param {number} max
 * @param {FieldOptions & { integer?: boolean }} [extra]
 * @returns {NumberField}
 */
const number = (min, max, extra = {}) => ({ type: 'number', min, max, ...extra });
/**
 * @param {string[]} values
 * @param {FieldOptions} [extra]
 * @returns {EnumField}
 */
const oneOf = (values, extra = {}) => ({ type: 'enum', values, ...extra });
/**
 * @param {number} [maxItems]
 * @param {number} [maxLen]
 * @param {FieldOptions} [extra]
 * @returns {StringListField}
 */
const stringList = (maxItems = 20, maxLen = 200, extra = {}) => ({ type: 'stringList', maxItems, maxLen, ...extra });

/** @type {{ [K in ContentKind]: ContentKindSpec } & { [K in ContactKind]: ContactKindSpec }} */
export const SPECS = {
  guide: {
    label: 'Guide',
    collection: 'guides',
    fields: {
      title: string(120, { required: true }),
      description: string(500, { required: true }),
      content: string(60000, { required: true }),
      category: oneOf(['getting-started', 'preparedness', 'hardware', 'software', 'network', 'troubleshooting'], { required: true }),
      difficulty: oneOf(['beginner', 'intermediate', 'advanced'], { required: true }),
      author: string(80),
      prerequisites: stringList(10, 200),
      submitterEmail: { type: 'email', required: true },
    },
  },
  meetup: {
    label: 'Meetup',
    collection: 'meetups',
    fields: {
      title: string(120, { required: true }),
      description: string(1000, { required: true }),
      content: string(20000),
      date: { type: 'datetime', timeZone: SITE_TIME_ZONE, required: true },
      endDate: { type: 'datetime', timeZone: SITE_TIME_ZONE },
      location: string(160, { required: true }),
      address: string(200),
      coordinates: { type: 'coords' },
      rsvpLink: { type: 'url' },
      maxAttendees: number(1, 100000, { integer: true }),
      submitterEmail: { type: 'email', required: true },
    },
    reviewChecklist: [`Date and time are right. The form asks for Charleston time; the service stored it as ${SITE_TIME_ZONE} time with that date's UTC offset`],
  },
  resource: {
    label: 'Resource',
    collection: 'resources',
    fields: {
      title: string(120, { required: true }),
      description: string(1000, { required: true }),
      content: string(20000),
      category: oneOf(['devices', 'accessories', 'software', 'firmware', 'community'], { required: true }),
      priceRange: string(40),
      links: { type: 'links', maxItems: 10 },
      pros: stringList(15, 200),
      cons: stringList(15, 200),
      image: { type: 'url' },
      submitterEmail: { type: 'email', required: true },
    },
  },
  // A member's build for the gallery at /builds/. The only kind that carries
  // files: photos arrive base64-encoded in the JSON body and are committed
  // next to the entry, stripped of metadata (see images.mjs).
  build: {
    label: 'Build',
    collection: 'builds',
    // 6 photos x 1.5 MB, base64-encoded (x 4/3), plus the text fields. Keep in
    // step with client_max_body_size for /api/submit/build in nginx.conf.
    maxBodyBytes: 13 * 1024 * 1024,
    fields: {
      title: string(120, { required: true }),
      builder: string(80, { required: true }),
      description: string(500, { required: true }),
      content: string(20000),
      photos: { type: 'photos', minItems: 1, maxItems: 6, maxBytes: 1.5 * 1024 * 1024, maxDimension: 4096, maxAlt: 160, required: true },
      hardware: stringList(20, 120),
      area: string(120),
      nodeName: string(80),
      mapLink: { type: 'url' },
      submitterEmail: { type: 'email', required: true },
    },
    reviewChecklist: [
      "Photos are the submitter's own and show the build",
      'No photo gives away a private address: house numbers, street signs, licence plates, a recognisable view of a home',
      'Nobody identifiable appears who has not plainly agreed to',
      'The area, if given, is a neighborhood and not an address',
    ],
  },
  // An offer to host a relay node, from the form on /relay-sites/. Contact
  // only: it describes a private person's or organisation's property, so it
  // is forwarded to the moderators' Discord channel and never written to the
  // (public) repository. The form asks for a neighborhood, not an address.
  host: {
    label: 'Relay host offer',
    contactOnly: true,
    fields: {
      name: string(80, { required: true }),
      organization: string(120),
      siteType: oneOf(['business', 'church', 'school', 'home', 'tower', 'other'], { required: true }),
      area: string(120, { required: true }),
      height: string(120),
      power: oneOf(['outlet', 'none', 'unsure']),
      // Capped so it fits one Discord embed field (1024) even after escaping
      // a little markdown; Discord is the only copy of an offer.
      notes: string(1000),
      phone: string(40),
      submitterEmail: { type: 'email', required: true },
    },
    // Order and headings of the Discord notice.
    contactLabels: {
      name: 'Name',
      organization: 'Organization',
      siteType: 'Kind of site',
      area: 'Neighborhood',
      height: 'Height',
      power: 'Power at the site',
      notes: 'Notes',
      submitterEmail: 'Email',
      phone: 'Phone',
    },
    contactTitle: 'area',
  },
};

/**
 * Is `value` one of the submission kinds?
 * @param {unknown} value
 * @returns {value is Kind}
 */
export const isKind = (value) => typeof value === 'string' && Object.hasOwn(SPECS, value);

/**
 * Is `kind` only forwarded to the moderators, rather than published?
 * @param {Kind} kind
 * @returns {kind is ContactKind}
 */
export const isContactKind = (kind) => SPECS[kind].contactOnly === true;

/**
 * Does `kind` become a content file and a pull request?
 * @param {Kind} kind
 * @returns {kind is ContentKind}
 */
const isContentKind = (kind) => !isContactKind(kind);

/** Every kind, in SPECS order. */
const ALL_KINDS = Object.keys(SPECS).filter(isKind);

/** Kinds that become a content file and a pull request, in SPECS order. */
export const CONTENT_KINDS = ALL_KINDS.filter(isContentKind);

/** Kinds that are only forwarded to the moderators; nothing is published. */
export const CONTACT_KINDS = ALL_KINDS.filter(isContactKind);

/**
 * Name of the form's trap field (SubmissionForm.astro renders it off-screen).
 * People never see it; a bot that fills every input does. Deliberately not a
 * word a browser or password manager would autofill: the field used to be
 * called `website`, which they can, and a filled trap is dropped unseen.
 */
export const HONEYPOT_FIELD = 'extra_details';

/**
 * True when the payload filled the trap field.
 * @param {Record<string, unknown>} payload
 * @returns {boolean}
 */
export function trippedHoneypot(payload) {
  const value = payload[HONEYPOT_FIELD];
  return typeof value === 'string' && value.trim() !== '';
}
