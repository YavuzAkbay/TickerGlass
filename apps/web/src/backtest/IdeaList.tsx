/** The first screen: ready-made ideas, one click each. */
import { ArrowLeft, Plus } from 'lucide-react';
import { useT } from '../i18n';
import { IDEAS, type Idea } from './ideas';

function Spark({ points }: { points: number[] }) {
  const step = 40 / (points.length - 1);
  return (
    <svg className="bt-spark" width="44" height="24" viewBox="-2 -2 44 14" aria-hidden="true">
      <polyline points={points.map((y, i) => `${i * step},${10 - y}`).join(' ')} />
    </svg>
  );
}

export function IdeaList({
  symbol,
  onPick,
  onBuild,
  back,
}: {
  symbol: string;
  onPick: (idea: Idea) => void;
  onBuild: () => void;
  /** Present when a strategy is already open behind this screen. */
  back: { name: string; run: () => void } | null;
}) {
  const t = useT();
  return (
    <div className="bt-start">
      {back ? (
        <button type="button" className="bt-link" onClick={back.run}>
          <ArrowLeft size={14} /> {t('stx.start.back', { name: back.name })}
        </button>
      ) : null}
      <h2 className="bt-title">{t('stx.start.title', { symbol })}</h2>
      <p className="bt-lead">{t('stx.start.text')}</p>
      <ul className="sx-list bt-ideas">
        {IDEAS.map((idea) => (
          <li key={idea.id}>
            <button type="button" onClick={() => onPick(idea)}>
              <Spark points={idea.spark} />
              <span>
                <b>{t(idea.name)}</b>
                <span className="sx-hint">{t(idea.what)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="bt-link" onClick={onBuild}>
        <Plus size={14} /> {t('stx.start.own')}
      </button>
    </div>
  );
}
