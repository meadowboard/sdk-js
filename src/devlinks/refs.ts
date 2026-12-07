// An item reference is a project key (2–10 letters or digits, starting with
// a letter) and a number. Lower-case keys are accepted too, since branch
// names are often lower case; the server matches keys case-insensitively.
const refPattern = /(?<![A-Za-z0-9])([a-z][a-z0-9]{1,9})-([1-9][0-9]{0,9})(?![A-Za-z0-9])/gi;
const closingPattern =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+((?:[a-z][a-z0-9]{1,9}-[1-9][0-9]{0,9}(?:\s*,\s*|\s+and\s+)?)+)/gi;

/**
 * Returns the item references in `text`, such as `MDW-12` in
 * `feature/mdw-12-login`, upper-cased, without duplicates, in the order they
 * first appear.
 */
export function refs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(refPattern)) {
    const ref = `${m[1]}-${m[2]}`.toUpperCase();
    if (!out.includes(ref)) out.push(ref);
  }
  return out;
}

/**
 * Returns the references that `text` says it closes, as in `Fixes MDW-12` or
 * `closes MDW-3, MDW-4`.
 */
export function closingRefs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(closingPattern)) {
    for (const ref of refs(m[1] ?? "")) {
      if (!out.includes(ref)) out.push(ref);
    }
  }
  return out;
}
