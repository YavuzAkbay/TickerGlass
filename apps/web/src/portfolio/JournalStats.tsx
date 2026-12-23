import { computeJournalStats, type GroupStats, type JournalScope } from '@tickerglass/portfolio';
import { BarChart3 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { JournalEntry, Portfolio, Transaction } from '../api/portfolio';
import { useT } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { PanelEmpty } from '../ui/PanelEmpty';
import { CoachCard } from './CoachCard';
import { coachBrief } from './coachBrief';
import { fmtMoneySigned, fmtR, moneyDigits, tone } from './fmt';
import { toTxs } from './model';

type SortKey = 'n' | 'win' | 'avgR';
const SCOPES: readonly JournalScope[] = ['journaled', 'all'];

function Stat({
  label,
  value,
  cls = '',
  sub,
}: {
  label: string;
  value: string;
  cls?: string;
  sub?: string | undefined;
}) {
  return (
    <div className="pf-stat">
      <span className="pf-stat-label">{label}</span>
      <span className={`pf-stat-value ${cls}`}>{value}</span>
      {sub ? <span className="pf-stat-sub pf-muted">{sub}</span> : null}
    </div>
  );
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;
const pf = (g: GroupStats): string =>
  g.profitFactor !== null ? g.profitFactor.toFixed(2) : g.pfInfinite ? '∞' : '–';
const days = (v: number | null): string => (v === null ? '–' : `${v.toFixed(1)} d`);

function GroupTable({
  title,
  rows,
  sort,
  setSort,
  label,
}: {
  title: string;
  rows: GroupStats[];
  sort: SortKey | null;
  setSort: (k: SortKey) => void;
  label?: (key: string) => string;
}) {
  const t = useT();
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const v = (g: GroupStats): number =>
      sort === 'n' ? g.n : sort === 'win' ? g.winRate : (g.avgR ?? -Infinity);
    return [...rows].sort((a, b) => v(b) - v(a));
  }, [rows, sort]);
  if (rows.length === 0) return null;
  const head = (k: SortKey, text: string) => (
    <th scope="col" aria-sort={sort === k ? 'descending' : 'none'}>
      <button type="button" className="pf-js-sort" onClick={() => setSort(k)}>
        {text}
      </button>
    </th>
  );
  return (
    <>
      <div className="pf-section">{title}</div>
      <table className="pf-inc-table pf-js-table">
        <thead>
          <tr>
            <th scope="col" />
            {head('n', t('portfolio.js.col.n'))}
            {head('win', t('portfolio.js.col.win'))}
            {head('avgR', t('portfolio.js.col.avgR'))}
            <th scope="col">{t('portfolio.js.col.pf')}</th>
            <th scope="col">{t('portfolio.js.col.hold')}</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((g) => (
            <tr key={g.key} className={g.small ? 'pf-js-small' : undefined}>
              <th scope="row" title={g.small ? t('portfolio.js.few') : g.key}>
                {label ? label(g.key) : g.key}
                {g.small ? <span className="pf-gains-sub">{t('portfolio.js.few')}</span> : null}
              </th>
              <td>{g.n}</td>
              <td>{pct(g.winRate)}</td>
              <td className={tone(g.avgR, 2)}>{fmtR(g.avgR)}</td>
              <td>{pf(g)}</td>
              <td>{days(g.avgHoldDays)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

interface Props {
  portfolio: Portfolio;
  transactions: readonly Transaction[];
  journal: readonly JournalEntry[];
}

/** The Journal tab's Stats view: scope, overall cards, group tables, discipline and the coach. */
export function JournalStats({ portfolio, transactions, journal }: Props) {
  const t = useT();
  const [scope, setScope] = useState<JournalScope>('journaled');
  const [sort, setSort] = useState<SortKey | null>(null);
  const stats = useMemo(
    () => computeJournalStats(toTxs(transactions), journal, { scope }),
    [transactions, journal, scope],
  );
  const brief = useMemo(
    () => coachBrief(stats, { portfolioName: portfolio.name, scope }),
    [stats, portfolio.name, scope],
  );
  const o = stats.overall;
  const d = stats.discipline;
  const notScored = stats.counts.partial + stats.counts.open;
  const weekday = (k: string) => (k === 'weekend' ? t('portfolio.js.weekend') : k);

  return (
    <div className="pf-js" data-testid="journal-stats">
      <div className="pf-gains-bar">
        <select
          className="io-input pf-sel"
          aria-label={t('portfolio.js.scope')}
          value={scope}
          onChange={(e) => setScope(e.target.value as JournalScope)}
        >
          {SCOPES.map((s) => (
            <option key={s} value={s}>
              {t(`portfolio.js.scope.${s}` as MessageKey)}
            </option>
          ))}
        </select>
      </div>
      {o.n === 0 ? (
        <PanelEmpty
          icon={BarChart3}
          title={t('portfolio.js.empty.title')}
          text={t('portfolio.js.empty.text')}
        />
      ) : (
        <>
          <div className="pf-stats" data-testid="journal-overall">
            <Stat
              label={t('portfolio.js.trades')}
              value={String(o.n)}
              sub={o.small ? t('portfolio.js.few') : undefined}
            />
            <Stat label={t('portfolio.js.winRate')} value={pct(o.winRate)} />
            <Stat
              label={t('portfolio.js.expectancy')}
              value={fmtR(o.avgR)}
              cls={tone(o.avgR, 2)}
              sub={o.nR < o.n ? `${o.nR}/${o.n} R` : undefined}
            />
            <Stat
              label={t('portfolio.js.pf')}
              value={pf(o)}
              sub={o.pfBasis === 'r' ? 'R' : undefined}
            />
            <Stat
              label={t('portfolio.js.pnl')}
              value={
                o.totalPnl !== null && o.currency
                  ? fmtMoneySigned(o.totalPnl, o.currency)
                  : o.mixedCurrency
                    ? t('portfolio.js.mixed')
                    : '–'
              }
              sub={
                o.totalPnl !== null && o.pnlN < o.n
                  ? t('portfolio.js.pnlOf', { n: String(o.pnlN), m: String(o.n) })
                  : undefined
              }
              cls={
                o.totalPnl !== null && o.currency
                  ? `pf-money ${tone(o.totalPnl, moneyDigits(o.currency))}`
                  : ''
              }
            />
          </div>
          {notScored > 0 ? (
            <p className="pf-muted pf-note">
              {t('portfolio.js.notScored', {
                partial: String(stats.counts.partial),
                open: String(stats.counts.open),
              })}
            </p>
          ) : null}
          <GroupTable
            title={t('portfolio.js.bySetup')}
            rows={stats.bySetup}
            sort={sort}
            setSort={setSort}
          />
          <GroupTable
            title={t('portfolio.js.byTag')}
            rows={stats.byTag}
            sort={sort}
            setSort={setSort}
          />
          <GroupTable
            title={t('portfolio.js.byWeekday')}
            rows={stats.byWeekday}
            sort={sort}
            setSort={setSort}
            label={weekday}
          />
          <GroupTable
            title={t('portfolio.js.byHold')}
            rows={stats.byHold}
            sort={sort}
            setSort={setSort}
          />
          <GroupTable
            title={t('portfolio.js.bySide')}
            rows={stats.bySide}
            sort={sort}
            setSort={setSort}
          />
        </>
      )}

      <div className="pf-section">{t('portfolio.js.discipline')}</div>
      <dl className="pf-js-disc" data-testid="journal-discipline">
        <dt>{t('portfolio.js.stops')}</dt>
        <dd>{`${pct(d.stopRate)} (${d.withStop}/${d.entries})`}</dd>
        <dt>{t('portfolio.js.plans')}</dt>
        <dd>{`${d.planned} / ${d.filled} / ${d.cancelled}`}</dd>
        <dt>{t('portfolio.js.overLoss')}</dt>
        <dd>{d.overLoss}</dd>
        <dt>{t('portfolio.js.streak')}</dt>
        <dd>{d.maxLossStreak}</dd>
        <dt>{t('portfolio.js.holdWin')}</dt>
        <dd>{days(d.avgHoldWinners)}</dd>
        <dt>{t('portfolio.js.holdLose')}</dt>
        <dd>{days(d.avgHoldLosers)}</dd>
      </dl>

      {o.n > 0 ? <CoachCard brief={brief} resetKey={`${portfolio.id}|${scope}`} /> : null}
    </div>
  );
}
