/**
 * WebSocket constructor that sends the alerts token as an `X-Alerts-Token` header on the
 * handshake. Node's built-in WebSocket (undici) accepts `{ headers }` as its second argument;
 * the browser typings do not know it. The token no longer rides in the URL, so it never shows
 * up in the API's or a reverse proxy's access log.
 *
 * In desktop mode (`TG_DESKTOP_TOKEN`) the handshake also carries `X-TG-Desktop-Token`, which the
 * API's loopback guard requires (api/src/tickerglass_api/desktop_guard.py).
 */
export function tokenWebSocket(
  token: string | null,
  desktopToken: string | null = null,
): typeof WebSocket | undefined {
  const headers = authHeaders(token, desktopToken);
  if (Object.keys(headers).length === 0) return undefined;
  const Base = globalThis.WebSocket as unknown as new (
    url: string | URL,
    init: { headers: Record<string, string> },
  ) => WebSocket;
  class TokenWebSocket extends Base {
    constructor(url: string | URL) {
      super(url, { headers });
    }
  }
  return TokenWebSocket as unknown as typeof WebSocket;
}

/** The credential headers of every request to the API: the alerts token and, in desktop mode, the desktop token. */
export function authHeaders(
  token: string | null,
  desktopToken: string | null = null,
): Record<string, string> {
  return {
    ...(token ? { 'X-Alerts-Token': token } : {}),
    ...(desktopToken ? { 'X-TG-Desktop-Token': desktopToken } : {}),
  };
}

/**
 * Headers for the HttpDataFeed's HTTP requests (bars, symbols). Besides the visible-chart priority
 * they carry `X-Alerts-Token` when configured: with API auth on, the API answers 401 without it.
 */
export function feedHeaders(
  token: string | null,
  desktopToken: string | null = null,
): Record<string, string> {
  return {
    'X-TickerGlass-Priority': 'visible',
    ...authHeaders(token, desktopToken),
  };
}
