/** One leg: a sentence with quantity steppers, and an editor row behind it. */
import { Minus, Pencil, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useT } from '../../i18n';
import { fmtPrice } from '../../sidebar/format';
import type { OptionsResponse } from '../api';
import { expiryOption, fmtExpiry, fmtStrike } from '../chain';
import { NumField } from './NumField';
import { contractOf, midOf, quotePatch } from './quotes';
import { useStrategies, type LegPatch } from './store';
import type { Leg } from './types';

export function LegRow({
  leg,
  symbol,
  expiries,
  showExpiry,
  nowMs,
  chain,
  unavailable,
  onChange,
  onExpiry,
}: {
  leg: Leg;
  symbol: string;
  expiries: readonly string[];
  /** Say the expiry in the sentence (legs differ, or not the chain on screen). */
  showExpiry: boolean;
  nowMs: number;
  chain: OptionsResponse | undefined;
  /** The chain of the leg's expiry could not be loaded. */
  unavailable: boolean;
  onChange: (patch: LegPatch) => void;
  onExpiry: (expiry: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const stock = leg.kind === 'stock';
  const strikes = useMemo(() => {
    const set = new Set<number>(leg.strike !== undefined ? [leg.strike] : []);
    for (const c of (leg.kind === 'call' ? chain?.calls : chain?.puts) ?? [])
      if (c.strike !== null) set.add(c.strike);
    return [...set].sort((a, b) => a - b);
  }, [chain, leg.kind, leg.strike]);
  const mid = stock ? null : midOf(contractOf(chain, leg));
  const legExpiries =
    leg.expiry && !expiries.includes(leg.expiry) ? [leg.expiry, ...expiries] : expiries;
  const qty = Math.abs(leg.qty);
  const sign = Math.sign(leg.qty);
  const side = t(leg.qty > 0 ? 'opt.sb.buy' : 'opt.sb.sell');
  const what = stock
    ? t('opx.shares')
    : `${fmtStrike(leg.strike ?? 0)} ${t(leg.kind === 'call' ? 'opt.leg.call' : 'opt.leg.put')}`;
  const name = `${side} ${what}${leg.expiry ? ` ${fmtExpiry(leg.expiry)}` : ''}`;
  return (
    <li className="opt-leg io-enter" data-testid="opt-sb-leg" data-leg={leg.id}>
      <div className="opt-leg-line">
        <span className="opt-leg-text">
          <b>{side}</b> <span className="sx-num">{stock ? qty : fmtStrike(leg.strike ?? 0)}</span>{' '}
          {stock ? t('opx.shares') : t(leg.kind === 'call' ? 'opt.leg.call' : 'opt.leg.put')}
          {showExpiry && leg.expiry ? <span> {fmtExpiry(leg.expiry)}</span> : null}{' '}
          <span className="opt-leg-price">
            {t('opx.legAt', { price: fmtPrice(leg.premium, 2) })}
          </span>
          {!stock && leg.premium === 0 ? (
            <span className="opt-noquote" data-testid="opt-sb-noquote">
              {' '}
              {t('opt.sb.noQuote')}
            </span>
          ) : null}
          {unavailable ? (
            <span className="opt-sb-warn" data-testid="opt-sb-unavailable">
              {' '}
              {t('opt.sb.chainUnavailable')}
            </span>
          ) : null}
        </span>
        {stock ? null : (
          <span className="opt-step">
            <button
              type="button"
              className="opt-ib"
              aria-label={t('opx.fewer', { leg: name })}
              disabled={qty <= 1}
              data-testid="opt-sb-less"
              onClick={() => onChange({ qty: (qty - 1) * sign })}
            >
              <Minus size={14} aria-hidden="true" />
            </button>
            <span className="sx-num" data-testid="opt-sb-count">
              {qty}
            </span>
            <button
              type="button"
              className="opt-ib"
              aria-label={t('opx.more.qty', { leg: name })}
              data-testid="opt-sb-more"
              onClick={() => onChange({ qty: (qty + 1) * sign })}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          </span>
        )}
        <button
          type="button"
          className="opt-ib"
          aria-label={t('opx.editLeg', { leg: name })}
          aria-expanded={open}
          data-testid="opt-sb-edit"
          onClick={() => setOpen((v) => !v)}
        >
          <Pencil size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="opt-ib"
          aria-label={t('opx.removeLeg', { leg: name })}
          data-testid="opt-sb-remove"
          onClick={() => useStrategies.getState().removeLeg(symbol, leg.id)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {open ? (
        <div className="opt-leg-edit">
          <label>
            <span>{t('opt.sb.col.side')}</span>
            <button
              type="button"
              className="sx-chip"
              data-testid="opt-sb-side"
              onClick={() => onChange({ qty: -leg.qty })}
            >
              {side}
            </button>
          </label>
          <label>
            <span>{t('opt.sb.col.qty')}</span>
            <NumField
              value={qty}
              min={1}
              label={t('opt.sb.col.qty')}
              testId="opt-sb-qty"
              onCommit={(v) => onChange({ qty: Math.round(v) * sign })}
            />
          </label>
          {stock ? null : (
            <>
              <label>
                <span>{t('opx.type')}</span>
                <select
                  className="io-input opt-sb-sel"
                  data-testid="opt-sb-kind"
                  value={leg.kind}
                  onChange={(e) => {
                    const kind = e.target.value === 'put' ? 'put' : 'call';
                    const c = contractOf(chain, { ...leg, kind });
                    onChange({ kind, ...(c ? quotePatch(c) : {}) });
                  }}
                >
                  <option value="call">{t('opt.calls')}</option>
                  <option value="put">{t('opt.puts')}</option>
                </select>
              </label>
              <label>
                <span>{t('opt.sb.col.expiry')}</span>
                <select
                  className="io-input opt-sb-sel"
                  data-testid="opt-sb-expiry"
                  value={leg.expiry ?? ''}
                  onChange={(e) => onExpiry(e.target.value)}
                >
                  {legExpiries.map((d) => (
                    <option key={d} value={d}>
                      {expiryOption(d, nowMs)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{t('opt.sb.col.strike')}</span>
                <select
                  className="io-input opt-sb-sel"
                  data-testid="opt-sb-strike"
                  value={leg.strike ?? ''}
                  onChange={(e) => {
                    const strike = Number(e.target.value);
                    onChange({ strike, ...quotePatch(contractOf(chain, { ...leg, strike })) });
                  }}
                >
                  {strikes.map((k) => (
                    <option key={k} value={k}>
                      {fmtStrike(k)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label>
            <span>{t('opt.sb.col.premium')}</span>
            <NumField
              value={Number(leg.premium.toFixed(4))}
              step={0.01}
              label={`${t('opt.sb.col.premium')} ${symbol}`}
              testId="opt-sb-premium"
              onCommit={(v) => onChange({ premium: v })}
            />
          </label>
          {stock ? null : (
            <label>
              <span>{t('opx.ivPct')}</span>
              <NumField
                value={leg.iv === undefined ? null : Number((leg.iv * 100).toFixed(2))}
                step={0.5}
                min={0.01}
                label={t('opx.ivPct')}
                testId="opt-sb-iv"
                onCommit={(v) => onChange({ iv: v / 100 })}
              />
            </label>
          )}
          {mid !== null ? (
            <button
              type="button"
              className="sx-chip"
              title={t('opt.sb.midTitle')}
              data-testid="opt-sb-mid"
              onClick={() => onChange({ premium: mid })}
            >
              {t('opt.sb.mid')}
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
