import { describe, expect, it } from 'vitest';
import { BUILTIN_INDICATORS } from '../src/builtins';
import type { AnyIndicatorDefinition } from '../src/registry';
import { GOLDEN_CASES, expectGolden, isCaseOf } from './golden-harness';

/** Longest registered id that is the case name or a `<id>-` prefix of it. */
function definitionFor(name: string): AnyIndicatorDefinition {
  const def = [...BUILTIN_INDICATORS]
    .filter((d) => isCaseOf(name, d.id))
    .sort((a, b) => b.id.length - a.id.length)[0];
  if (!def) throw new Error(`No indicator for golden case "${name}"`);
  return def;
}

/**
 * Built-ins without a golden case. expected-move-cone has no reference
 * implementation: its input is the host's live options term structure (not a
 * bar series) and its output is a time-anchored cone, not per-bar values. Its
 * math and full-vs-incremental parity are tested in src/builtins/expected-move-cone.test.ts
 * and test/incremental.test.ts.
 */
const NO_GOLDEN = new Set([
  'expected-move-cone',
  // Order flow built-ins read the host's buy and sell volume, not the bars (tested in
  // src/builtins/order-flow.test.ts and test/incremental.test.ts).
  'volume-delta',
  'cvd',
  'footprint',
]);

describe('golden reference values', () => {
  it('has a golden case for every built-in', () => {
    const covered = new Set(GOLDEN_CASES.map((c) => definitionFor(c).id));
    expect(
      BUILTIN_INDICATORS.map((d) => d.id).filter((id) => !covered.has(id) && !NO_GOLDEN.has(id)),
    ).toEqual([]);
  });

  it.each(GOLDEN_CASES)('%s', (name) => {
    expectGolden(name, definitionFor(name));
  });
});
