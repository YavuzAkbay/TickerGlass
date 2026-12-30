import { describe, expect, it } from 'vitest';

const sources = import.meta.glob(['../**/*.{ts,tsx}', '!../**/*.test.*'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

describe('native dialogs', () => {
  // The Tauri dialog plugin replaces window.confirm with an async function: its promise is truthy.
  it('are never used; the app has its own', () => {
    const offenders = Object.entries(sources)
      .filter(([, code]) => /\bwindow\.(confirm|alert|prompt)\s*\(/.test(code))
      .map(([file]) => file);
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
  });
});
