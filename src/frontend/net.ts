import type { ClientMsg, ServerMsg } from '../shared/protocol';

export type NetStatus = 'connecting' | 'online' | 'offline';

export class RoomSocket {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: number | undefined;
  private pingTimer: number | undefined;
  private closed = false;

  constructor(
    private code: string,
    private clientId: string,
    private onMsg: (m: ServerMsg) => void,
    private onStatus: (s: NetStatus) => void,
  ) {}

  connect(): void {
    window.clearTimeout(this.timer);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/api/ws?r=${encodeURIComponent(this.code)}&cid=${encodeURIComponent(this.clientId)}`;
    this.onStatus('connecting');
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onStatus('online');
      this.send({ type: 'sync' });
      this.startPing();
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      try { this.onMsg(JSON.parse(ev.data) as ServerMsg); } catch { /* 忽略非法帧 */ }
    };
    ws.onclose = () => {
      this.stopPing();
      this.onStatus('offline');
      if (!this.closed) this.schedule();
    };
    ws.onerror = () => { /* onclose 会随后触发 */ };
  }

  private schedule(): void {
    const delay = Math.min(1000 * 2 ** this.retry, 10000);
    this.retry += 1;
    this.timer = window.setTimeout(() => this.connect(), delay);
  }
  private startPing(): void {
    this.stopPing();
    // 应用层 ping：由 Durable Object 的 setWebSocketAutoResponse 自动回 pong，不唤醒休眠对象
    this.pingTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('ping');
    }, 25000);
  }
  private stopPing(): void {
    if (this.pingTimer) window.clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }
  send(m: ClientMsg): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }
  close(): void {
    this.closed = true;
    this.stopPing();
    this.ws?.close();
  }
}
