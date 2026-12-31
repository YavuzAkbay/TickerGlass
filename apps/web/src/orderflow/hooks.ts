/** The order flow of one symbol, as React state. */
import { useEffect, useRef, useState } from 'react';
import type { BookFrame, ErrorFrame, FlowChannel, FlowTrade, StatusFrame } from './api';
import { getFlowStream, MAX_TRADES, type FlowConnection, type FlowSubscription } from './stream';

/** A trade with a stable key, so the tape only mounts new rows. */
export interface TapeTrade {
  id: number;
  trade: FlowTrade;
}

export interface FlowState {
  connection: FlowConnection;
  status: StatusFrame | null;
  book: BookFrame | null;
  /** Newest first. */
  trades: TapeTrade[];
  error: ErrorFrame | null;
}

const EMPTY: FlowState = {
  connection: 'connecting',
  status: null,
  book: null,
  trades: [],
  error: null,
};

/** The tape is redrawn at most this often; trades arrive up to ten times a second. */
export const TAPE_MS = 200;

let tradeId = 0;

export function useOrderFlow(
  symbol: string | null,
  channels: readonly FlowChannel[],
  step: number | null,
  levels: number,
): FlowState {
  const [held, setHeld] = useState<{ symbol: string | null; flow: FlowState }>({
    symbol,
    flow: EMPTY,
  });
  const sub = useRef<FlowSubscription | null>(null);
  const channelKey = channels.join(',');
  const want = useRef({ channels, step, levels });

  useEffect(() => {
    want.current = { channels, step, levels };
    sub.current?.update(want.current);
  }, [channelKey, step, levels]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!symbol) return;
    let tape: TapeTrade[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const patch = (p: Partial<FlowState>) =>
      setHeld((h) => ({ symbol, flow: { ...(h.symbol === symbol ? h.flow : EMPTY), ...p } }));
    const flush = () => {
      timer = null;
      patch({ trades: tape });
    };
    const handle = getFlowStream().subscribe(symbol, want.current, {
      onConnection: (connection) => patch({ connection }),
      onStatus: (status) => patch({ status }),
      onBook: (book) => patch({ book }),
      onError: (error) => patch({ error }),
      onTrades: (trades, snapshot) => {
        const fresh = trades.map((trade) => ({ id: ++tradeId, trade })).reverse();
        tape = (snapshot ? fresh : fresh.concat(tape)).slice(0, MAX_TRADES);
        // A replacement (or a clear) shows at once; a running tape is paced.
        if (snapshot) {
          if (timer) clearTimeout(timer);
          flush();
        } else timer ??= setTimeout(flush, TAPE_MS);
      },
    });
    sub.current = handle;
    return () => {
      sub.current = null;
      if (timer) clearTimeout(timer);
      handle.release();
    };
  }, [symbol]);

  // Another symbol's data is never shown under this one's name.
  return held.symbol === symbol ? held.flow : EMPTY;
}
