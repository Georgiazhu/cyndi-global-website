// One wording and one check for "this text is longer than its limit". Over-long text is refused with a message that names the
// field and the limit; it is never cut. Callers pass a factory so each library raises its own error type (status 400).

/** "deliveryCity" / "delivery_city" -> "Delivery city". */
export function humanizeField(field) {
  const words = String(field || 'Text').replace(/^items\./, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Text';
}

/** "Campaign name: at most 120 characters (you entered 134)." */
export function tooLongMessage(label, max, length) {
  return `${label}: at most ${max} characters (you entered ${length}).`;
}

/** The default error: status 400, code TOO_LONG, field and limit in the body. */
export function tooLongError(label, max, length, field) {
  return Object.assign(new Error(tooLongMessage(label, max, length)), { status: 400, code: 'TOO_LONG', field: field || label, max });
}

/**
 * Trim a string and refuse it when it is longer than `max` (nothing is cut). Non-strings give ''.
 * `make(label, max, length, field)` builds the error; the default is tooLongError.
 */
export function boundedText(value, max, label, { field, make = tooLongError } = {}) {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (s.length > max) throw make(label, max, s.length, field);
  return s;
}
