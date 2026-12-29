import { describe, expect, it } from 'vitest';
import { tileFont } from './Treemap';

describe('tileFont', () => {
  it('shrinks for longer symbols and narrower tiles', () => {
    expect(tileFont('BRK-B', '', 60, 60)).toBeLessThan(tileFont('KO', '', 60, 60));
    expect(tileFont('NVDA', '-3.18%', 80, 200)).toBeLessThan(tileFont('NVDA', '-3.18%', 200, 200));
  });

  it('is capped on large tiles and limited by height on flat ones', () => {
    expect(tileFont('V', '', 900, 900)).toBe(28);
    expect(tileFont('V', '', 900, 16)).toBe(10);
  });

  it('drops below a readable size when the symbol cannot fit', () => {
    expect(tileFont('GOOGL', '', 30, 40)).toBeLessThan(8);
  });
});
