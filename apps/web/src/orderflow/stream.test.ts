import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookFrame, statusFrame, venue } from './fixtures';
import {
  FlowStream,
  HIDDEN_GRACE_MS,
  IDLE_CLOSE_MS,
  FULL_CLOSE_CODE,
  FULL_RETRY_MS,
  LIMIT_RETRY_MS,
  mergeWants,
  PING_MS,
  RELEASE_GRACE_MS,
  SILENCE_MS,
  type FlowHandlers,
  type SocketLike,
} from './stream';

class FakeSocket implements SocketLike {
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.closed = true;
  }
  push(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

let sockets: FakeSocket[];
let visible: boolean;
let stream: FlowStream;
const last = () => sockets.at(-1)!;
const open = () => last().onopen?.();
const frames = (op: string) => last().sent.filter((f) => f.op === op);

const handlers = () => ({
  onConnection: vi.fn(),
  onStatus: vi.fn(),
  onBook: vi.fn(),
  onTrades: vi.fn(),
  onError: vi.fn(),
});

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  visible = true;
  stream = new FlowStream({
    url: 'ws://x/ws/flow',
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    isVisible: () => visible,
    random: () => 0.5,
  });
});
afterEach(() => {
  stream.dispose();
  vi.useRealTimers();
});

const want = (over: Partial<Parameters<FlowStream['subscribe']>[1]> = {}) => ({
  channels: ['book' as const],
  step: null,
  levels: 25,
  ...over,
});

describe('mergeWants', () => {
  it('unions channels, takes the most levels and the newest stated step', () => {
    expect(
      mergeWants([
        { channels: ['trades'], step: 10, levels: 20, seq: 1 },
        { channels: ['book'], step: 100, levels: 15, seq: 2 },
        { channels: ['book'], levels: 500, seq: 3 },
      ]),
    ).toEqual({ channels: ['book', 'trades'], step: 100, levels: 200 });
    expect(mergeWants([{ channels: ['bars'], seq: 1 }])).toEqual({
      channels: ['bars'],
      step: null,
      levels: 25,
    });
  });
});

describe('FlowStream', () => {
  it('keeps one socket and one subscription for several users of a symbol', () => {
    const a = stream.subscribe('btc-usd', want(), handlers());
    open();
    const b = stream.subscribe('BTC-USD', want({ channels: ['trades'], levels: 50 }), handlers());
    expect(sockets).toHaveLength(1);
    expect(frames('subscribe').at(-1)).toEqual({
      op: 'subscribe',
      symbol: 'BTC-USD',
      channels: ['book', 'trades'],
      step: null,
      levels: 50,
    });

    b.release();
    expect(frames('subscribe').at(-1)).toMatchObject({ channels: ['book'], levels: 25 });
    expect(frames('unsubscribe')).toHaveLength(0);
    a.release();
    a.release();
    vi.advanceTimersByTime(RELEASE_GRACE_MS);
    expect(frames('unsubscribe')).toEqual([{ op: 'unsubscribe', symbol: 'BTC-USD' }]);
    vi.advanceTimersByTime(IDLE_CLOSE_MS);
    expect(last().closed).toBe(true);
  });

  it('does not resubscribe for the same needs, and does for a new step', () => {
    const sub = stream.subscribe('BTC-USD', want(), handlers());
    open();
    sub.update(want());
    expect(frames('subscribe')).toHaveLength(1);
    sub.update(want({ step: 100 }));
    expect(frames('subscribe').at(-1)).toMatchObject({ step: 100 });
  });

  it('gives a late joiner what is already shown', () => {
    stream.subscribe('BTC-USD', want({ channels: ['book', 'trades'] }), handlers());
    open();
    last().push(statusFrame());
    last().push(bookFrame());
    last().push({
      type: 'trades',
      symbol: 'BTC-USD',
      snapshot: false,
      trades: [[1, 2, 3, 1, 'kraken']],
    });
    const h = handlers();
    stream.subscribe('BTC-USD', want({ channels: ['book', 'trades'] }), h);
    expect(h.onStatus).toHaveBeenCalledWith(statusFrame());
    expect(h.onBook).toHaveBeenCalledWith(bookFrame());
    expect(h.onTrades).toHaveBeenCalledWith([[1, 2, 3, 1, 'kraken']], true);
  });

  it('clears everything on disconnect, reconnects with backoff and subscribes again', () => {
    const h = handlers();
    stream.subscribe('BTC-USD', want(), h);
    open();
    last().push(statusFrame());
    last().push(bookFrame());
    last().onclose?.();
    expect(h.onBook).toHaveBeenLastCalledWith(null);
    expect(h.onStatus).toHaveBeenLastCalledWith(null);
    expect(h.onTrades).toHaveBeenLastCalledWith([], true);
    expect(h.onConnection).toHaveBeenLastCalledWith('down');

    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    last().onclose?.(); // again before anything arrived: the wait doubles
    vi.advanceTimersByTime(1999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    open();
    expect(h.onConnection).toHaveBeenLastCalledWith('open');
    expect(frames('subscribe')).toHaveLength(1);
  });

  it('drops the book when no venue is live any more', () => {
    const h = handlers();
    stream.subscribe('BTC-USD', want(), h);
    open();
    last().push(bookFrame());
    last().push(statusFrame({ venues: [venue('kraken', { state: 'stale' })] }));
    expect(h.onBook).toHaveBeenLastCalledWith(null);
  });

  it('pings, and replaces a socket that has gone silent', () => {
    stream.subscribe('BTC-USD', want(), handlers());
    open();
    vi.advanceTimersByTime(PING_MS);
    expect(frames('ping')).toHaveLength(1);
    last().push({ type: 'pong' });
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(last().closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(sockets[0]!.closed).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(sockets).toHaveLength(2);
  });

  it('pauses while the page is hidden and resumes when it returns', () => {
    const h: FlowHandlers & ReturnType<typeof handlers> = handlers();
    stream.subscribe('BTC-USD', want(), h);
    open();
    visible = false;
    stream.visibilityChanged();
    visible = true;
    stream.visibilityChanged(); // a quick glance away changes nothing
    vi.advanceTimersByTime(HIDDEN_GRACE_MS * 2);
    expect(last().closed).toBe(false);

    visible = false;
    stream.visibilityChanged();
    vi.advanceTimersByTime(HIDDEN_GRACE_MS);
    expect(last().closed).toBe(true);
    expect(h.onConnection).toHaveBeenLastCalledWith('paused');
    expect(h.onBook).toHaveBeenLastCalledWith(null);
    vi.advanceTimersByTime(120_000);
    expect(sockets).toHaveLength(1);
    visible = true;
    stream.visibilityChanged();
    expect(sockets).toHaveLength(2);
    open();
    expect(frames('subscribe')).toHaveLength(1);
  });

  it('follows the four newest symbols and tells the others why', () => {
    const first = handlers();
    stream.subscribe('A-USD', want(), first);
    for (const s of ['B-USD', 'C-USD', 'D-USD']) stream.subscribe(s, want(), handlers());
    open();
    const fifth = stream.subscribe('E-USD', want(), handlers());
    expect(first.onError).toHaveBeenLastCalledWith(expect.objectContaining({ code: 'limit' }));
    expect(frames('unsubscribe')).toEqual([{ op: 'unsubscribe', symbol: 'A-USD' }]);
    fifth.release();
    vi.advanceTimersByTime(RELEASE_GRACE_MS);
    expect(frames('subscribe').at(-1)).toMatchObject({ symbol: 'A-USD' });
    expect(first.onError).toHaveBeenLastCalledWith(null);
  });

  it('makes room for a new symbol at once when released ones are waiting', () => {
    const subs = ['A-USD', 'B-USD', 'C-USD', 'D-USD'].map((s) =>
      stream.subscribe(s, want(), handlers()),
    );
    open();
    subs[0]!.release();
    stream.subscribe('E-USD', want(), handlers());
    expect(last().sent.slice(-2)).toEqual([
      { op: 'unsubscribe', symbol: 'A-USD' },
      expect.objectContaining({ op: 'subscribe', symbol: 'E-USD' }),
    ]);
  });

  it('delivers error frames and can subscribe afresh', () => {
    const h = handlers();
    stream.subscribe('BTC-USD', want(), h);
    open();
    last().push({ type: 'error', code: 'busy', message: 'Too many symbols', symbol: 'BTC-USD' });
    expect(h.onError).toHaveBeenLastCalledWith(expect.objectContaining({ code: 'busy' }));
    stream.refresh();
    expect(
      last()
        .sent.slice(-2)
        .map((f) => f.op),
    ).toEqual(['unsubscribe', 'subscribe']);
  });
});

describe('a refusal by the server', () => {
  it.each(['too_many_active', 'too_many_symbols', 'too_many_user_symbols'])(
    'asks again later after %s and clears the error when answered',
    (code) => {
      const h = handlers();
      stream.subscribe('BTC-USD', want(), h);
      open();
      const error = { type: 'error', code, message: 'full', symbol: 'BTC-USD' };
      last().push(error);
      expect(h.onError).toHaveBeenLastCalledWith(error);
      expect(frames('subscribe')).toHaveLength(1);
      vi.advanceTimersByTime(LIMIT_RETRY_MS);
      expect(frames('subscribe')).toHaveLength(2);
      // Still shown until the server answers.
      expect(h.onError).toHaveBeenLastCalledWith(error);
      last().push(statusFrame());
      expect(h.onError).toHaveBeenLastCalledWith(null);
      expect(h.onStatus).toHaveBeenLastCalledWith(statusFrame());
    },
  );
});

describe('refusals with their own timing', () => {
  it('waits at least retryAfter after slow_down', () => {
    stream.subscribe('BTC-USD', want(), handlers());
    open();
    last().push({
      type: 'error',
      code: 'slow_down',
      message: 'x',
      symbol: 'BTC-USD',
      retryAfter: 40,
    });
    vi.advanceTimersByTime(40_000);
    expect(frames('subscribe')).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(frames('subscribe')).toHaveLength(2);
  });

  it.each(['frame and close code', 'close code alone'])(
    'does not reconnect in a tight loop when there are too many sockets (%s)',
    (how) => {
      const h = handlers();
      stream.subscribe('BTC-USD', want(), h);
      for (let i = 1; i <= 3; i++) {
        expect(sockets).toHaveLength(i);
        open();
        if (how === 'frame and close code')
          last().push({ type: 'error', code: 'too_many_sockets', message: 'x' });
        last().onclose?.({ code: FULL_CLOSE_CODE });
        expect(h.onError).toHaveBeenLastCalledWith(
          expect.objectContaining({ code: 'too_many_sockets' }),
        );
        vi.advanceTimersByTime(FULL_RETRY_MS - 1);
        expect(sockets).toHaveLength(i);
        vi.advanceTimersByTime(1);
      }
      open();
      expect(h.onError).toHaveBeenLastCalledWith(null);
    },
  );
});
