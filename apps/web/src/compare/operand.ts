import { formatExpression } from '@tickerglass/engine';

/** One operand of a typed calculation: `apple` in `TRY=X/apple`. */
export interface Operand {
  /** Range in the text, quotes included, surrounding spaces excluded. */
  start: number;
  end: number;
  /** What was typed, without quotes. */
  text: string;
  /** A constant such as `125` or `0.54`, not a name to look up. */
  isNumber: boolean;
}

const LETTER = /[A-Za-z]/;
const RUN = /[A-Za-z0-9_.=&^:]/;
const ALNUM = /[A-Za-z0-9]/;
const NUMBER = /^[0-9]*\.?[0-9]*$/;

/** Operators typed: this is a calculation attempt, not a ticker/company search. */
export const hasOperator = (text: string): boolean => /[+*/()]|\s-(?:\s|$)/.test(text);

/** Positions of the operators and parentheses in `text`, by the rules of the engine's lexer. */
function separators(text: string): number[] {
  const out: number[] = [];
  let letters = false; // the current run has a letter, so a hyphen can be part of it
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === '"') {
      const close = text.indexOf('"', i + 1);
      if (close < 0) break;
      i = close;
      letters = false;
    } else if ('+*/()'.includes(c)) {
      out.push(i);
      letters = false;
    } else if (c === '-') {
      // `BRK-B` is one symbol; `A - B`, `A -B` and `5-A` subtract.
      if (letters && ALNUM.test(text.charAt(i + 1))) continue;
      out.push(i);
      letters = false;
    } else if (LETTER.test(c)) letters = true;
    else if (!RUN.test(c)) letters = false;
  }
  return out;
}

/** The operand the caret is in or next to; empty right after an operator. */
export function operandAt(text: string, caret: number): Operand {
  let start = 0;
  let end = text.length;
  for (const at of separators(text)) {
    if (at < caret) start = at + 1;
    else {
      end = at;
      break;
    }
  }
  const raw = text.slice(start, end);
  const trimmed = raw.trim();
  if (trimmed === '') return { start: caret, end: caret, text: '', isNumber: false };
  start += raw.length - raw.trimStart().length;
  return {
    start,
    end: start + trimmed.length,
    text: trimmed.replace(/^"|"$/g, ''),
    isNumber: NUMBER.test(trimmed),
  };
}

/** `symbol` as an expression writes it: quoted when it would not read back as one symbol. */
export const symbolText = (symbol: string): string => formatExpression({ kind: 'sym', symbol });

/** `text` with `operand` replaced by `symbol`; the caret goes after it. */
export function replaceOperand(
  text: string,
  operand: Pick<Operand, 'start' | 'end'>,
  symbol: string,
): { text: string; caret: number } {
  const head = text.slice(0, operand.start) + symbolText(symbol);
  return { text: head + text.slice(operand.end), caret: head.length };
}
