import type { DigestContent as Content, DigestGroup, DigestRow } from '../api/digest';
import { useT } from '../i18n';
import { formatPct, formatPrice, moveClass } from './model';

/** Up to this many symbols are listed with their names; more become one paragraph. */
const MAX_NAME_ROWS = 8;

type OnSymbol = ((symbol: string) => void) | undefined;

function Name({ row, onSymbol }: { row: DigestRow; onSymbol: OnSymbol }) {
  const text = (
    <>
      {row.name ?? row.symbol}
      {row.name && <small>{row.symbol}</small>}
    </>
  );
  const symbol = row.symbol;
  return onSymbol && symbol ? (
    <button type="button" className="dgc-name dgc-link" onClick={() => onSymbol(symbol)}>
      {text}
    </button>
  ) : (
    <span className="dgc-name">{text}</span>
  );
}

function Group({ group, onSymbol }: { group: DigestGroup; onSymbol: OnSymbol }) {
  const t = useT();
  const hidden = group.total - group.rows.length;
  const more = hidden > 0 ? t('digest.more', { count: hidden }) : null;
  const inline = group.kind === 'names' && (group.rows.length > MAX_NAME_ROWS || more !== null);
  return (
    <div className="dgc-group">
      {group.label && <div className="dgc-label">{group.label}</div>}
      {inline ? (
        <p>{[...group.rows.map((r) => r.symbol), ...(more ? [more] : [])].join(', ')}</p>
      ) : (
        <>
          <ul>
            {group.rows.map((r, i) => (
              <li key={i}>
                {group.kind === 'moves' && (
                  <>
                    <Name row={r} onSymbol={onSymbol} />
                    <span className="dgc-price">{formatPrice(r.price ?? null)}</span>
                    <span className={`dgc-pct ${moveClass(r.pct ?? 0)}`}>
                      {formatPct(r.pct ?? 0)}
                    </span>
                  </>
                )}
                {group.kind === 'stats' && (
                  <>
                    <span className="dgc-name">{r.label}</span>
                    <span className="dgc-value">{r.value}</span>
                  </>
                )}
                {group.kind === 'names' && <Name row={r} onSymbol={onSymbol} />}
                {group.kind === 'lines' && (
                  <span className="dgc-line">
                    {r.lead && <strong>{r.lead} </strong>}
                    {r.text}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {more && <p className="dgc-note">{more}</p>}
        </>
      )}
    </div>
  );
}

/** One digest laid out like its email (docs/digest.md). With `onSymbol` the listed names are
 * buttons that open the symbol. */
export function DigestContent({
  content,
  label,
  onSymbol,
}: {
  content: Content;
  label?: string;
  onSymbol?: (symbol: string) => void;
}) {
  const t = useT();
  return (
    <div
      className="dgc"
      tabIndex={0}
      role="region"
      aria-label={label ?? `${content.title}, ${content.date}`}
    >
      <div className="dgc-date">{`${content.title} · ${content.date}`}</div>
      {content.headline && <div className="dgc-headline">{content.headline}</div>}
      {content.summary && <p className="dgc-summary">{content.summary}</p>}
      {content.sections.map((s) => (
        <section key={s.key}>
          <h4>{s.title}</h4>
          {s.groups.map((g, i) => (
            <Group key={i} group={g} onSymbol={onSymbol} />
          ))}
          {s.note && <p className="dgc-note">{s.note}</p>}
        </section>
      ))}
      {content.sections.length === 0 && !content.summary && (
        <p className="dgc-note">{t('digest.nothing')}</p>
      )}
    </div>
  );
}
