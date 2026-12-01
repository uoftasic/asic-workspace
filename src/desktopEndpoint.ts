/**
 * Where the EDA Desktop webview opens its noVNC WebSocket.
 *
 * The webview always runs on the user's own computer. The extension's proxy
 * (LocalPortProxy) runs wherever the extension host runs. On a local window
 * both are on the same machine and the webview dials `127.0.0.1:<proxy>`.
 * In a remote window (Dev Container, SSH, WSL, Codespaces) the proxy is in
 * the remote, and the webview's `portMapping` covers http(s) requests but not
 * WebSockets, so `vscode.env.asExternalUri` forwards the proxy port and the
 * webview dials the address it returns.
 */
export interface WsEndpoint {
  /** `ws` or `wss`. */
  scheme: 'ws' | 'wss';
  /** host:port */
  authority: string;
}

export function localWsEndpoint(proxyPort: number): WsEndpoint {
  return { scheme: 'ws', authority: `127.0.0.1:${proxyPort}` };
}

/**
 * The WebSocket endpoint for the URI `asExternalUri` returned for
 * `http://127.0.0.1:<proxy>/`. A forwarded port on the user's computer comes
 * back as http; Codespaces in a browser gives an https address, which needs wss.
 */
export function wsEndpointFromExternalUri(
  uri: { scheme: string; authority: string },
  proxyPort: number
): WsEndpoint {
  if (!uri.authority) {
    return localWsEndpoint(proxyPort);
  }
  return { scheme: uri.scheme === 'https' ? 'wss' : 'ws', authority: uri.authority };
}

export function wsUrl(endpoint: WsEndpoint): string {
  return `${endpoint.scheme}://${endpoint.authority}/websockify`;
}

/**
 * The webview CSP's connect-src: only the endpoint the webview dials. On a
 * local window it also allows the same port on localhost and over wss.
 */
export function connectSrc(endpoint: WsEndpoint, remote: boolean): string {
  if (remote) {
    return `connect-src ${endpoint.scheme}://${endpoint.authority}`;
  }
  const port = endpoint.authority.split(':').pop();
  return `connect-src ws://127.0.0.1:${port} ws://localhost:${port} wss://127.0.0.1:${port} wss://localhost:${port}`;
}
