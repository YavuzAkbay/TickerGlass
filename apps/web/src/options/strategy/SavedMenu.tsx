import { useMemo, useState } from 'react';
import { commands } from '../../commands/registry';
import { useT } from '../../i18n';
import { Reveal } from '../../ui/Reveal';
import { toast } from '../../ui/Toast';
import { MAX_SAVED, useStrategies } from './store';
import type { Strategy } from './types';

/** Save, load, rename and delete strategies; those of `symbol` first. */
export function SavedMenu({ symbol, canSave }: { symbol: string; canSave: boolean }) {
  const t = useT();
  const saved = useStrategies((s) => s.saved);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const sorted = useMemo(() => {
    const same = (s: Strategy) => s.symbol.toUpperCase() === symbol.toUpperCase();
    return [...saved].reverse().sort((a, b) => Number(same(b)) - Number(same(a)));
  }, [saved, symbol]);
  return (
    <div className="opt-sb-saved" data-testid="opt-sb-saved">
      <div className="opt-sb-save">
        <input
          className="io-input opt-sb-name"
          aria-label={t('opt.sb.name')}
          placeholder={t('opt.sb.name')}
          data-testid="opt-sb-name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          type="button"
          className="io-btn"
          disabled={!canSave}
          data-testid="opt-sb-save"
          onClick={() => {
            const saved = useStrategies.getState().save(symbol, name);
            if (!saved) return;
            setName('');
            if (saved.dropped) toast(t('opt.sb.savedCap', { max: MAX_SAVED }), 'info');
          }}
        >
          {t('opt.sb.save')}
        </button>
      </div>
      <Reveal open={sorted.length === 0}>
        <p className="opt-note">{t('opt.sb.savedEmpty')}</p>
      </Reveal>
      <ul className="opt-sb-list">
        {sorted.map((s) => (
          <li key={s.id} className="io-enter" data-testid="opt-sb-saved-item">
            {renaming === s.id ? (
              <input
                className="io-input opt-sb-name"
                aria-label={t('opt.sb.renameNamed', { name: s.name })}
                value={draft}
                maxLength={80}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => {
                  useStrategies.getState().rename(s.id, draft);
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  else if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <span className="opt-sb-saved-name">
                {s.name} <span className="opt-sb-saved-sym">{s.symbol}</span>
              </span>
            )}
            <button
              type="button"
              className="sx-chip"
              aria-label={t('opt.sb.loadNamed', { name: s.name })}
              title={
                s.symbol.toUpperCase() === symbol.toUpperCase()
                  ? undefined
                  : t('opt.sb.loadOther', { symbol: s.symbol })
              }
              onClick={() => {
                const loaded = useStrategies.getState().load(s.id);
                if (!loaded) return;
                if (loaded.symbol.toUpperCase() !== symbol.toUpperCase())
                  commands.execute('chart.setSymbol', loaded.symbol);
                toast(t('opt.sb.loaded', { name: loaded.name }), 'success');
              }}
            >
              {t('opt.sb.load')}
            </button>
            <button
              type="button"
              className="sx-chip"
              aria-label={t('opt.sb.renameNamed', { name: s.name })}
              onClick={() => {
                setRenaming(s.id);
                setDraft(s.name);
              }}
            >
              {t('opt.sb.rename')}
            </button>
            <button
              type="button"
              className="sx-chip"
              aria-label={t('opt.sb.deleteNamed', { name: s.name })}
              onClick={() => useStrategies.getState().deleteSaved(s.id)}
            >
              {t('opt.sb.delete')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
