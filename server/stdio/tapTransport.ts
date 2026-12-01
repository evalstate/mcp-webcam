import type {
  JSONRPCMessage,
  MessageExtraInfo,
  Transport,
  TransportSendOptions,
} from '@modelcontextprotocol/server';

export interface TapTransportOptions {
  observe: (direction: 'in' | 'out', message: JSONRPCMessage) => void;
  onClose?: () => void;
}

export class TapTransport implements Transport {
  private readonly inner: Transport;
  private readonly observe: TapTransportOptions['observe'];
  private readonly onCloseCallback?: () => void;
  private _onmessage?: (message: JSONRPCMessage, extra?: MessageExtraInfo) => void;
  private _onclose?: () => void;
  private _onerror?: (error: Error) => void;
  private _open = false;

  constructor(inner: Transport, opts: TapTransportOptions) {
    this.inner = inner;
    this.observe = opts.observe;
    this.onCloseCallback = opts.onClose;

    this.inner.onmessage = (message: JSONRPCMessage, extra?: MessageExtraInfo) => {
      try {
        this.observe('in', message);
      } catch {
        // observer errors must never break transport
      }
      this._onmessage?.(message, extra);
    };

    this.inner.onclose = () => {
      this._open = false;
      try {
        this.onCloseCallback?.();
      } catch {
        // ignore observer errors
      }
      this._onclose?.();
    };

    this.inner.onerror = (error: Error) => {
      this._onerror?.(error);
    };
  }

  get open(): boolean {
    return this._open;
  }

  get sessionId(): string | undefined {
    return this.inner.sessionId;
  }

  get onmessage(): ((message: JSONRPCMessage, extra?: MessageExtraInfo) => void) | undefined {
    return this._onmessage;
  }

  set onmessage(fn: ((message: JSONRPCMessage, extra?: MessageExtraInfo) => void) | undefined) {
    this._onmessage = fn;
  }

  get onclose(): (() => void) | undefined {
    return this._onclose;
  }

  set onclose(fn: (() => void) | undefined) {
    this._onclose = fn;
  }

  get onerror(): ((error: Error) => void) | undefined {
    return this._onerror;
  }

  set onerror(fn: ((error: Error) => void) | undefined) {
    this._onerror = fn;
  }

  async start(): Promise<void> {
    this._open = true;
    await this.inner.start();
  }

  async send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    try {
      this.observe('out', message);
    } catch {
      // observer errors must never break transport
    }
    await this.inner.send(message, options);
  }

  async close(): Promise<void> {
    this._open = false;
    await this.inner.close();
  }

  setProtocolVersion(version: string): void {
    this.inner.setProtocolVersion?.(version);
  }
}
