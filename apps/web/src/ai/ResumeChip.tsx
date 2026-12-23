/** "Resume last chat · 2h ago": offered on an empty thread when the symbol has a saved one. */
import { History, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Reveal } from '../ui/Reveal';
import { openConversation, relativeUpdated, savedFor } from './conversations';
import type { ConversationSummary } from './conversationsApi';

export function ResumeChip({
  chartId,
  symbol,
  onError,
}: {
  chartId: string;
  symbol: string;
  onError: (message: string) => void;
}) {
  const [found, setFound] = useState<{ symbol: string; item: ConversationSummary } | null>(null);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    let live = true;
    savedFor(symbol).then(
      (items) => live && setFound(items[0] ? { symbol, item: items[0] } : null),
      () => undefined, // quiet: no chip
    );
    return () => {
      live = false;
    };
  }, [symbol]);
  // An answer for the previous symbol is stale.
  const last = found?.symbol === symbol ? found.item : null;
  const when = last ? relativeUpdated(last.updatedAt) : '';
  const Icon = opening ? LoaderCircle : History;
  // Arrives after the empty thread: eases in rather than pushing the suggestions down at once.
  return (
    <Reveal open={!!last} className="ai-resume-wrap">
      {last ? (
        <button
          type="button"
          className="ai-resume"
          title={last.title}
          aria-busy={opening}
          onClick={() => {
            setOpening(true);
            openConversation(chartId, last.id)
              .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
              .finally(() => setOpening(false));
          }}
        >
          <Icon size={13} className={opening ? 'io-spin' : undefined} aria-hidden="true" />
          <span>Resume last chat{when ? ` · ${when}` : ''}</span>
        </button>
      ) : null}
    </Reveal>
  );
}
