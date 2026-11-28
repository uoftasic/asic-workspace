declare module '@novnc/novnc' {
  export interface RFBCredentials {
    username?: string;
    password?: string;
    target?: string;
  }

  export interface RFBOptions {
    shared?: boolean;
    credentials?: RFBCredentials;
    repeaterID?: string;
    wsProtocols?: string[];
  }

  export interface RFBClipboardEvent extends CustomEvent<{ text: string }> {}
  export interface RFBDisconnectEvent extends CustomEvent<{ clean: boolean }> {}
  export interface RFBSecurityFailureEvent
    extends CustomEvent<{ status: number; reason?: string }> {}
  export interface RFBDesktopNameEvent extends CustomEvent<{ name: string }> {}

  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string, options?: RFBOptions);
    viewOnly: boolean;
    focusOnClick: boolean;
    clipViewport: boolean;
    dragViewport: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    showDotCursor: boolean;
    background: string;
    qualityLevel: number;
    compressionLevel: number;

    disconnect(): void;
    focus(options?: FocusOptions): void;
    blur(): void;
    sendKey(keysym: number, code: string | null, down?: boolean): void;
    sendCtrlAltDel(): void;
    clipboardPasteFrom(text: string): void;
    sendCredentials(credentials: RFBCredentials): void;
  }
}
