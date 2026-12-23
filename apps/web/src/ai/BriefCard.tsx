import { Sparkles, Square } from 'lucide-react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useT } from '../i18n';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import type { AiPurpose } from './api';
import { createBriefThread, MAX_BRIEF_TURNS } from './briefThread';
import { resolveModel } from './chat';
import { Markdown } from './Markdown';
import { useAiPrefs, useAiStatus } from './store';
import './ai.css';

export interface BriefLabels {
  title: string;
  /** The button that starts the first answer. */
  ask: string;
  /** Shown instead of the card body while AI is off. */
  off: string;
  /** Shown above the ask button before the first answer. */
  empty: string;
  /** Cloud note with a `{connection}` placeholder. */
  cloud: string;
  cloudUnnamed: string;
  /** Marker once the brief changed after the answer. */
  stale: string;
  /** Failure line with an `{error}` placeholder. */
  error: string;
}

interface Props {
  /** The text the model gets; a change after an answer marks the answer stale. */
  brief: string;
  /** Changes with the subject (portfolio, symbol, list): the thread starts over. */
  resetKey: string;
  purpose: AiPurpose;
  /** The first question (the brief goes with it). */
  question: string;
  labels: BriefLabels;
  /** Test ids are `<prefix>`, `<prefix>-off`, `<prefix>-stale`, `<prefix>-cloud`. */
  testIdPrefix: string;
  /** Extra class on the card (outer spacing). */
  className?: string;
}

/** A brief answered once by the model, then short follow-ups. In memory, no tools. */
export function BriefCard({
  brief,
  resetKey,
  purpose,
  question,
  labels,
  testIdPrefix,
  className = '',
}: Props) {
  const t = useT();
  const status = useAiStatus((s) => s.status);
  const refresh = useAiStatus((s) => s.refresh);
  const wanted = useAiPrefs((s) => s.model);
  const numCtx = useAiPrefs((s) => s.numCtx);
  // A different purpose is a different thread (the old one is reset by the effect below).
  const thread = useMemo(() => createBriefThread({ purpose }), [purpose]);
  const { turns, busy, error, rateLimited, answeredBrief } = useSyncExternalStore(
    thread.subscribe,
    thread.getState,
    thread.getState,
  );
  const [input, setInput] = useState('');
  const cls = `ai-brief ${className}`.trim();

  useEffect(() => {
    if (status === null) void refresh();
  }, [status, refresh]);

  // Another subject (and unmount): drop the thread and any answer still streaming.
  useEffect(
    () => () => {
      thread.reset();
      setInput('');
    },
    [thread, resetKey],
  );

  if (!status?.enabled)
    return (
      <div className={cls} data-testid={`${testIdPrefix}-off`}>
        <div className="ai-brief-head">
          <Sparkles size={13} aria-hidden="true" /> {labels.title}
        </div>
        <p className="ai-brief-muted ai-brief-note">{labels.off}</p>
      </div>
    );

  const model = resolveModel(status, wanted);

  const run = (q: string, fresh: boolean) => {
    if (!model) return;
    void thread.ask({
      model: model.name,
      brief,
      question: q,
      fresh,
      ...(numCtx ? { numCtx } : {}),
    });
  };

  const send = () => {
    const q = input.trim();
    if (!q || busy || turns.length >= MAX_BRIEF_TURNS) return;
    setInput('');
    run(q, false);
  };

  const stale = turns.length > 0 && !busy && answeredBrief !== brief;

  return (
    <div className={cls} data-testid={testIdPrefix}>
      <div className="ai-brief-head">
        <Sparkles size={13} aria-hidden="true" /> {labels.title}
        {model ? (
          <span className="ai-brief-muted ai-brief-model">
            {t('ai.brief.model', { model: model.name })}
          </span>
        ) : null}
      </div>
      {model?.cloud ? (
        <p className="ai-brief-cloud" data-testid={`${testIdPrefix}-cloud`}>
          {model.connection
            ? labels.cloud.replace('{connection}', () => model.connection ?? '')
            : labels.cloudUnnamed}
        </p>
      ) : null}
      {turns.length === 0 ? (
        <>
          <p className="ai-brief-muted ai-brief-note">{labels.empty}</p>
          <button
            type="button"
            className="io-btn io-btn-primary ai-brief-btn"
            disabled={busy || !model}
            onClick={() => run(question, true)}
          >
            {labels.ask}
          </button>
        </>
      ) : (
        <div className="ai-brief-thread">
          {turns.map((turn, i) => (
            <div key={i} className="ai-brief-turn io-enter">
              {i > 0 ? (
                <div className="ai-brief-q">
                  <b>{t('ai.brief.you')}</b> {turn.question}
                </div>
              ) : null}
              {turn.answer ? (
                <Markdown text={turn.answer} />
              ) : busy && i === turns.length - 1 ? (
                <Skeleton />
              ) : null}
            </div>
          ))}
        </div>
      )}
      <Reveal open={!!error} className="ai-brief-wide">
        <p className="ai-brief-error" role="alert">
          {rateLimited ? t('ai.brief.busy') : labels.error.replace('{error}', () => error ?? '')}
        </p>
      </Reveal>
      {busy ? (
        <button type="button" className="io-btn ai-brief-btn" onClick={() => thread.stop()}>
          <Square size={12} aria-hidden="true" /> {t('ai.brief.stop')}
        </button>
      ) : null}
      <Reveal open={stale} className="ai-brief-wide">
        <p className="ai-brief-stale" data-testid={`${testIdPrefix}-stale`}>
          {labels.stale}{' '}
          <button type="button" className="io-btn ai-brief-btn" onClick={() => run(question, true)}>
            {t('ai.brief.refresh')}
          </button>
        </p>
      </Reveal>
      {turns.length > 0 && !busy ? (
        turns.length >= MAX_BRIEF_TURNS ? (
          <p className="ai-brief-muted ai-brief-note">
            {t('ai.brief.limit', { n: String(MAX_BRIEF_TURNS) })}
          </p>
        ) : (
          <form
            className="ai-brief-form io-enter"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <input
              className="io-input"
              aria-label={t('ai.brief.followUp')}
              placeholder={t('ai.brief.followUp')}
              maxLength={500}
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <button type="submit" className="io-btn ai-brief-btn" disabled={!input.trim()}>
              {t('ai.brief.send')}
            </button>
          </form>
        )
      ) : null}
    </div>
  );
}
