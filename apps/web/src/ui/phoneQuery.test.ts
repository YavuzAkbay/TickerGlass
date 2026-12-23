import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOBILE_QUERY } from './useMediaQuery';

const SRC = join(__dirname, '..');

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? cssFiles(join(dir, e.name))
      : e.name.endsWith('.css')
        ? [join(dir, e.name)]
        : [],
  );
}

describe('phone media queries', () => {
  it('every phone rule in CSS covers what MOBILE_QUERY covers', () => {
    const preludes = cssFiles(SRC).flatMap((f) =>
      [...readFileSync(f, 'utf8').matchAll(/@media([^{]+)\{/g)].map((m) => ({
        file: f.slice(SRC.length + 1),
        query: m[1]!.replace(/\s+/g, ' ').trim(),
      })),
    );
    const phone = preludes.filter((p) => p.query.includes('max-width: 768px'));
    expect(phone.length).toBeGreaterThan(15);
    // `768px or any coarse pointer` is wider than the phone query, so it is fine too.
    const wider = '(max-width: 768px), (pointer: coarse)';
    expect(phone.filter((p) => p.query !== MOBILE_QUERY && p.query !== wider)).toEqual([]);
  });
});
