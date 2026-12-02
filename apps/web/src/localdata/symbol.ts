/** The `LOCAL:` namespace of imported symbols (docs/design/local-bars.md). Pure, no imports. */

export const LOCAL_PREFIX = 'LOCAL:';
/** Total length of `LOCAL:NAME`. */
export const MAX_LOCAL_SYMBOL = 32;

const NAME_RE = /^[A-Z0-9]+(?:[._-][A-Z0-9]+)*$/;

/** True for an upper-case `LOCAL:` symbol (whether or not the name behind it is valid). */
export const isLocalSymbol = (symbol: string): boolean => symbol.startsWith(LOCAL_PREFIX);

/** `LOCAL:NAME` from what was typed (`acme` or `local:acme`), or null if the name is invalid. */
export function toLocalSymbol(input: string): string | null {
  const upper = input.trim().toUpperCase();
  const name = isLocalSymbol(upper) ? upper.slice(LOCAL_PREFIX.length) : upper;
  const symbol = `${LOCAL_PREFIX}${name}`;
  return NAME_RE.test(name) && symbol.length <= MAX_LOCAL_SYMBOL ? symbol : null;
}

/** A valid name made from a file name (`Acme daily.csv` -> `ACME-DAILY`), '' if nothing is usable. */
export function nameFromFile(fileName: string): string {
  const trim = (s: string) => s.replace(/^[._-]+|[._-]+$/g, '');
  const cleaned = fileName
    .replace(/\.[^.]*$/, '')
    .toUpperCase()
    .replace(/[^A-Z0-9._-]+/g, '-')
    .replace(/([._-])[._-]+/g, '$1');
  return trim(trim(cleaned).slice(0, MAX_LOCAL_SYMBOL - LOCAL_PREFIX.length));
}
