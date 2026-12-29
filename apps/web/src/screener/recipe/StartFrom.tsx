/** Ready-made screens, offered only while there is no condition yet. */
import { useT } from '../../i18n';

export interface Preset {
  id: string;
  label: string;
  on: boolean;
  select: () => void;
}

export function StartFrom({ presets }: { presets: readonly Preset[] }) {
  const t = useT();
  if (!presets.length) return null;
  return (
    <section className="scr-sec" aria-label={t('scx.startFrom')}>
      <h3>{t('scx.startFrom')}</h3>
      <ul className="sx-list" data-testid="scr-presets">
        {presets.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              aria-pressed={p.on}
              data-testid={`scr-preset-${p.id}`}
              onClick={p.select}
            >
              {p.label}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
