/** "Add a condition" in plain words, with field suggestions and a reason when it cannot. */
import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useT } from '../../i18n';
import { parseCondition, suggestFields, type ParseField, type Parsed } from './parse';

type Accepted = Extract<Parsed, { ok: true }>;

export function AddCondition({
  fields,
  onAdd,
  errorText,
}: {
  fields: readonly ParseField[];
  /** False when the rules are full. */
  onAdd: (c: Accepted) => boolean;
  /** Mode-specific wording for a condition that cannot be read. */
  errorText?: (result: Extract<Parsed, { ok: false }>) => string | null;
}) {
  const t = useT();
  const listId = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const options = open ? suggestFields(text, fields) : [];

  const message = (r: Extract<Parsed, { ok: false }>): string => {
    const own = errorText?.(r);
    if (own) return own;
    switch (r.reason) {
      case 'field':
        return t('scx.errField');
      case 'number':
        return t('scx.errNumber');
      case 'direction':
      case 'empty':
        return t('scx.errDirection');
      case 'words':
        return t('scx.errWords', { words: r.words });
      case 'unavailable':
        return t('scx.errUnavailable', { field: r.field.label });
      case 'op':
        return t('scx.errOp', { field: r.field.label });
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    const result = parseCondition(text, fields);
    if (!result.ok) setError(message(result));
    else if (!onAdd(result)) setError(t('scx.errFull'));
    else {
      setText('');
      setError(null);
    }
    setOpen(false);
  };

  const pick = (f: ParseField) => {
    setText(`${f.label} `);
    setOpen(false);
    setActive(-1);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!options.length) return;
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => (a + step + options.length) % options.length);
    } else if (e.key === 'Enter' && options[active]) {
      e.preventDefault();
      pick(options[active]);
    } else if (e.key === 'Escape' && (text || options.length)) {
      // The first Escape empties the box; the page's own stages come after.
      e.preventDefault();
      if (options.length) setOpen(false);
      else setText('');
      setError(null);
    }
  };

  return (
    <form className="scr-ask" onSubmit={submit}>
      <div className="scr-ask-box">
        <input
          className="io-input"
          role="combobox"
          aria-label={t('scx.add')}
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={options[active] ? `${listId}-${active}` : undefined}
          aria-invalid={error ? true : undefined}
          placeholder={t('scx.addPlaceholder')}
          autoComplete="off"
          spellCheck={false}
          value={text}
          data-testid="scr-ask"
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
            setActive(-1);
            setOpen(true);
          }}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {text.trim() ? (
          <button type="submit" className="scr-textbtn">
            {t('scx.addButton')}
          </button>
        ) : null}
      </div>
      <ul id={listId} role="listbox" className="scr-ask-list" hidden={!options.length}>
        {options.map((f, i) => (
          <li
            key={f.id}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => {
              e.preventDefault();
              pick(f);
            }}
          >
            {f.label}
          </li>
        ))}
      </ul>
      {error ? (
        <div className="scr-ask-error" role="alert" data-testid="scr-ask-error">
          {error}
        </div>
      ) : null}
    </form>
  );
}
