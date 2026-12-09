import { describe, expect, it } from 'vitest';
import { encodePayload, MAX_LINK_PAYLOAD, SHARE_HASH_PREFIX, type SharePayload } from './codec';
import { importShareCode, IMPORT_CODE_MAX_LENGTH, useShareUi } from './open';
import { DEFAULT_PROMPT_MAX_LENGTH } from '../ui/Prompt';

// Random-looking symbols so the payload stays well above 200 characters after deflate.
const symbols = Array.from({ length: 300 }, (_, i) => `S${(i * 7919).toString(36).toUpperCase()}X`);
const LIST: SharePayload = { v: 1, type: 'watchlist', name: 'Big list', items: symbols };

const requestKind = () => useShareUi.getState().request;

describe('importShareCode', () => {
  it('imports a code longer than the default prompt limit, as the prompt now lets it through', async () => {
    const { encoded } = await encodePayload(LIST);
    expect(encoded.length).toBeGreaterThan(DEFAULT_PROMPT_MAX_LENGTH);
    expect(encoded.length).toBeLessThanOrEqual(MAX_LINK_PAYLOAD);
    // What the input element keeps of a pasted value.
    const typed = encoded.slice(0, IMPORT_CODE_MAX_LENGTH);
    expect(typed).toBe(encoded);
    await importShareCode(typed);
    const r = requestKind();
    expect(r?.kind).toBe('import');
    if (r?.kind === 'import') expect(r.payload).toEqual(LIST);
  });

  it('the old 200-character limit would have broken the same code', async () => {
    const { encoded } = await encodePayload(LIST);
    await importShareCode(encoded.slice(0, DEFAULT_PROMPT_MAX_LENGTH));
    expect(requestKind()).toMatchObject({ kind: 'error', code: 'bad_encoding' });
  });

  it('accepts a whole link around the code', async () => {
    const { encoded } = await encodePayload(LIST);
    await importShareCode(`https://tg.example/${SHARE_HASH_PREFIX}${encoded}  `);
    expect(requestKind()?.kind).toBe('import');
  });

  it('an empty fragment is an empty error, not bad_encoding', async () => {
    await importShareCode(`https://tg.example/${SHARE_HASH_PREFIX}`);
    expect(requestKind()).toMatchObject({ kind: 'error', code: 'empty' });
    await importShareCode('   ');
    expect(requestKind()).toMatchObject({ kind: 'error', code: 'empty' });
  });

  it('measures the whole input before trimming', async () => {
    await importShareCode(' '.repeat(IMPORT_CODE_MAX_LENGTH) + 'z.abc');
    expect(requestKind()).toMatchObject({ kind: 'error', code: 'too_large' });
    await importShareCode(`z.${'A'.repeat(MAX_LINK_PAYLOAD)}`);
    expect(requestKind()).toMatchObject({ kind: 'error', code: 'too_large' });
  });
});
