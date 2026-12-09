import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PROMPT_MAX_LENGTH, PromptInput } from './Prompt';

const html = (maxLength: number) =>
  renderToStaticMarkup(
    <PromptInput
      label="Code"
      value=""
      maxLength={maxLength}
      onChange={() => {}}
      onEnter={() => {}}
    />,
  );

describe('PromptInput', () => {
  it('limits names to 200 characters by default', () => {
    expect(html(DEFAULT_PROMPT_MAX_LENGTH)).toContain('maxLength="200"');
  });

  it('takes a larger limit for pasted share codes', () => {
    expect(html(20000)).toContain('maxLength="20000"');
  });
});
