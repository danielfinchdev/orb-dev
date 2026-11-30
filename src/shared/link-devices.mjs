// What decides whether a linked device still counts: the kinds the link serves and how long an unused one stays paired.
// Shared so the domain can ask the same question as the phone link without importing the engine.
export const PAIR_KINDS = ['phone', 'browser'];
export const SESSION_DAYS = 30; // a phone unused for this long has to be paired again
