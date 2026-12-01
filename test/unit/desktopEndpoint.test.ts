import { describe, expect, it } from 'vitest';
import {
  connectSrc,
  localWsEndpoint,
  wsEndpointFromExternalUri,
  wsUrl,
} from '../../src/desktopEndpoint';

describe('EDA Desktop WebSocket endpoint', () => {
  it('dials the proxy on 127.0.0.1 in a local window and allows localhost too', () => {
    const ep = localWsEndpoint(41234);
    expect(wsUrl(ep)).toBe('ws://127.0.0.1:41234/websockify');
    const csp = connectSrc(ep, false);
    expect(csp).toContain('ws://127.0.0.1:41234');
    expect(csp).toContain('ws://localhost:41234');
  });

  it('dials the forwarded address in a remote window, and only that one', () => {
    const ep = wsEndpointFromExternalUri({ scheme: 'http', authority: 'localhost:41999' }, 41234);
    expect(wsUrl(ep)).toBe('ws://localhost:41999/websockify');
    expect(connectSrc(ep, true)).toBe('connect-src ws://localhost:41999');
  });

  it('uses wss for an https address (Codespaces in a browser)', () => {
    const ep = wsEndpointFromExternalUri(
      { scheme: 'https', authority: 'x-41234.app.github.dev' },
      41234
    );
    expect(wsUrl(ep)).toBe('wss://x-41234.app.github.dev/websockify');
  });

  it('falls back to the proxy port when the forwarded URI has no host', () => {
    expect(wsEndpointFromExternalUri({ scheme: 'http', authority: '' }, 41234)).toEqual(
      localWsEndpoint(41234)
    );
  });
});
