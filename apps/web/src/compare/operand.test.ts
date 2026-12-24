import { describe, expect, it } from 'vitest';
import { hasOperator, operandAt, replaceOperand } from './operand';

/** Operand at the `|` in `marked`. */
const at = (marked: string) => {
  const caret = marked.indexOf('|');
  return operandAt(marked.replace('|', ''), caret);
};

describe('operandAt', () => {
  it.each([
    ['usdtry|', 'usdtry'],
    ['TRY=X/apple|', 'apple'],
    ['TRY=X/apple inc|', 'apple inc'],
    ['TRY|=X/AAPL', 'TRY=X'],
    ['TRY=X|/AAPL', 'TRY=X'],
    ['TRY=X/|AAPL', 'AAPL'],
    ['(AAPL+ms|ft)/2', 'msft'],
    ['TRY=X/|', ''],
    ['AAPL - ms|', 'ms'],
    ['AAPL/brk-b|', 'brk-b'],
    ['^gs|/AAPL', '^gs'],
    ['AAPL/local:acme|', 'local:acme'],
    ['2-aapl|', 'aapl'],
    ['"BRK/B|"/AAPL', 'BRK/B'],
  ])('%s -> %s', (marked, text) => {
    expect(at(marked).text).toBe(text);
  });

  it('knows constants', () => {
    expect(at('0.54|*AAPL').isNumber).toBe(true);
    expect(at('AAPL/125|').isNumber).toBe(true);
    expect(at('AAPL/7203.T|').isNumber).toBe(false);
  });
});

describe('replaceOperand', () => {
  const fill = (marked: string, symbol: string) =>
    replaceOperand(marked.replace('|', ''), at(marked), symbol);

  it('swaps only the operand and puts the caret after it', () => {
    expect(fill('TRY=X/apple|', 'AAPL')).toEqual({ text: 'TRY=X/AAPL', caret: 10 });
    expect(fill('(app| + MSFT)/2', 'AAPL')).toEqual({ text: '(AAPL + MSFT)/2', caret: 5 });
  });

  it('quotes a symbol that would read as an expression', () => {
    expect(fill('AAPL/brk|', 'BRK/B').text).toBe('AAPL/"BRK/B"');
  });
});

it('hasOperator ignores the hyphen of a symbol', () => {
  expect(hasOperator('BRK-B')).toBe(false);
  expect(hasOperator('AAPL -')).toBe(true);
  expect(hasOperator('AAPL/')).toBe(true);
});
