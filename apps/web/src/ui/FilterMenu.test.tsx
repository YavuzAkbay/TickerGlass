import { expect, it } from 'vitest';
import { nextSelection } from './FilterMenu';

it('toggles in a multi group and replaces in a single one', () => {
  expect(nextSelection({ multi: true, selected: ['a'] }, 'b')).toEqual(['a', 'b']);
  expect(nextSelection({ multi: true, selected: ['a', 'b'] }, 'a')).toEqual(['b']);
  expect(nextSelection({ selected: ['a'] }, 'b')).toEqual(['b']);
  expect(nextSelection({ selected: ['a'] }, 'a')).toEqual(['a']);
});
