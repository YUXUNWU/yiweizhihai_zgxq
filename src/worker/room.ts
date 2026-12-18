import type { Env } from './env';
import {
  INITIAL_BOARD, applyMove, describeMove, isLegal, other, pieceAt, statusOf,
  type Side,
} from '../shared/xiangqi';
import type { ClientMsg, JoinResult, RoomState, Seat, ServerStateMsg } from '../shared/protocol';

interface Attachment { clientId: string; seat: Seat }
const CODE_RE = /^[A-Z2-9]{6}$/;

/**
 * 一个房间 = 一个 Durable Object（SQLite 后端 + WebSocket Hibernation）。
 * 房间码通过 env.ROOM.idFromName(code) 确定性映射到实例。
 */
export class Room {
  constructor(private ctx: DurableObjectState, private env: Env) {
    // 让运行时自动回复应用层 ping，不唤醒休眠中的 DO
    try {
      const Pair = (globalThis as unknown as {
        WebSocketRequestResponsePair?: new (req: string, res: string) => unknown;
      }).WebSocketRequestResponsePair;
      if (Pair) this.ctx.setWebSocketAutoResponse(new Pair('ping', 'pong') as never);
    } catch { /* 个别本地运行时不支持时忽略 */ }
  }

  private async getState(code = ''): Promise<RoomState> {
    const saved = await this.ctx.storage.get<RoomState>('state');
    if (saved) return saved;
    const now = Date.now();
    const fresh: RoomState = {
      code, board: INITIAL_BOARD, turn: 'red', status: 'waiting',
      ready: { red: false, black: false }, seats: { red: null, black: null },
      winner: null, reason: '', lastMove: null, ply: 0,
      createdAt: now, updatedAt: now, history: [],
    };
    await this.ctx.storage.put('state', fresh);
    await this.env.DB.prepare(
      'INSERT OR IGNORE INTO rooms (code, created_at, status, updated_at) VALUES (?, ?, ?, ?)',
    ).bind(code, now, 'waiting', now).run().catch(() => {});
    return fresh;
  }

  private async putState(s: RoomState): Promise<void> {
    s.updatedAt = Date.now();
    await this.ctx.storage.put('state', s);
  }

  private async updateRoomRow(s: RoomState): Promise<void> {
    try {
      await this.env.DB.prepare(
        `UPDATE rooms SET status = ?, red_client = ?, black_client = ?, winner = ?, reason = ?,
         move_count = ?, finished_at = ?, updated_at = ? WHERE code = ?`,
      ).bind(
        s.status, s.seats.red, s.seats.black, s.winner, s.reason || null, s.ply,
        s.status === 'finished' ? s.updatedAt : null, s.updatedAt, s.code,
      ).run();
    } catch (e) { console.error('[d1] 更新房间失败', e); }
  }

  private async assignSeat(s: RoomState, clientId: string): Promise<Seat> {
    const before = `${s.seats.red}|${s.seats.black}`;
    let seat: Seat;
    if (s.seats.red === clientId) seat = 'red';
    else if (s.seats.black === clientId) seat = 'black';
    else if (!s.seats.red) { s.seats.red = clientId; seat = 'red'; }
    else if (!s.seats.black) { s.seats.black = clientId; seat = 'black'; }
    else seat = 'spectator';
    if (`${s.seats.red}|${s.seats.black}` !== before) {
      await this.putState(s);
      await this.updateRoomRow(s);
    }
    return seat;
  }

  private online(): { red: boolean; black: boolean } {
    const o = { red: false, black: false };
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.seat === 'red') o.red = true;
      if (a?.seat === 'black') o.black = true;
    }
    return o;
  }

  private async sendState(ws: WebSocket, state: RoomState, seat: Seat): Promise<void> {
    const msg: ServerStateMsg = { type: 'state', state, you: seat, online: this.online() };
    try { ws.send(JSON.stringify(msg)); } catch { /* 连接已关闭 */ }
  }

  private async broadcast(): Promise<void> {
    const state = await this.getState();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      await this.sendState(ws, state, a?.seat ?? 'spectator');
    }
  }

  private sendError(ws: WebSocket, message: string): void {
    try { ws.send(JSON.stringify({ type: 'error', message })); } catch { /* noop */ }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/init' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { code?: string };
      const code = (body.code ?? '').toUpperCase();
      if (!CODE_RE.test(code)) return Response.json({ error: '房间码无效' }, { status: 400 });
      await this.getState(code);
      return Response.json({ ok: true });
    }

    if (url.pathname === '/join' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { code?: string; clientId?: string };
      const code = (body.code ?? '').toUpperCase();
      const clientId = (body.clientId ?? '').slice(0, 64);
      if (!CODE_RE.test(code) || !clientId) {
        return Response.json({ error: '参数无效' }, { status: 400 });
      }
      const state = await this.getState(code);
      const seat = await this.assignSeat(state, clientId);
      const result: JoinResult = { seat, state };
      await this.broadcast();
      return Response.json(result);
    }

    if (url.pathname === '/state') return Response.json(await this.getState());

    if (url.pathname === '/api/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }
      const code = (url.searchParams.get('r') ?? '').toUpperCase();
      const clientId = (url.searchParams.get('cid') ?? '').slice(0, 64);
      if (!CODE_RE.test(code) || !clientId) return new Response('参数无效', { status: 400 });

      const state = await this.getState(code);
      const seat = await this.assignSeat(state, clientId);
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server); // Hibernation API：空闲时 DO 可休眠，连接保持
      server.serializeAttachment({ clientId, seat } satisfies Attachment);
      await this.sendState(server, state, seat);
      await this.broadcast(); // 让对手立即看到在线状态
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not Found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    if (message === 'ping') return; // 由 setWebSocketAutoResponse 自动回复
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a) return;
    let msg: ClientMsg;
    try { msg = JSON.parse(message) as ClientMsg; } catch { return this.sendError(ws, '消息格式错误'); }
    const state = await this.getState();

    switch (msg.type) {
      case 'sync': {
        await this.sendState(ws, state, a.seat);
        break;
      }
      case 'ready': {
        if (a.seat === 'spectator') return this.sendError(ws, '房间已满，您正在旁观');
        if (state.status !== 'waiting') return this.sendError(ws, '对局已开始');
        state.ready[a.seat] = !!msg.ready;
        if (state.seats.red && state.seats.black && state.ready.red && state.ready.black) {
          state.status = 'playing';
          state.turn = 'red';
        }
        await this.putState(state);
        await this.updateRoomRow(state);
        await this.broadcast();
        break;
      }
      case 'move': {
        if (state.status !== 'playing') return this.sendError(ws, '对局尚未开始或已结束');
        if (a.seat !== state.turn) return this.sendError(ws, '还没轮到您走棋');
        const from = Number(msg.from), to = Number(msg.to);
        if (!Number.isInteger(from) || !Number.isInteger(to)) return this.sendError(ws, '着法格式错误');
        if (!isLegal(state.board, state.turn, { from, to })) return this.sendError(ws, '非法走法');

        const piece = pieceAt(state.board, from);
        const captured = pieceAt(state.board, to);
        const notation = describeMove(state.board, { from, to });
        const side: Side = a.seat === 'red' ? 'red' : 'black';
        const nextBoard = applyMove(state.board, { from, to });
        const nextTurn = other(side);
        state.board = nextBoard;
        state.turn = nextTurn;
        state.lastMove = { from, to };
        state.ply += 1;
        state.history.push(`${notation}`);
        if (state.history.length > 200) state.history.shift();
        const st = statusOf(nextBoard, nextTurn);
        if (st.over) {
          state.status = 'finished';
          state.winner = st.winner;
          state.reason = st.reason;
        }
        await this.putState(state);
        try {
          await this.env.DB.prepare(
            `INSERT INTO moves (room_code, ply, side, from_pos, to_pos, piece, captured, board, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(state.code, state.ply, side, from, to, piece,
            captured === '.' ? null : captured, nextBoard, state.updatedAt).run();
          await this.updateRoomRow(state);
        } catch (e) { console.error('[d1] 落子入库失败', e); }
        await this.broadcast();
        break;
      }
      case 'resign': {
        if (state.status !== 'playing') return this.sendError(ws, '对局未进行中');
        if (a.seat === 'spectator') return this.sendError(ws, '旁观者不能认输');
        state.status = 'finished';
        state.winner = other(a.seat as Side);
        state.reason = a.seat === 'red' ? '红方认输' : '黑方认输';
        await this.putState(state);
        await this.updateRoomRow(state);
        await this.broadcast();
        break;
      }
      case 'restart': {
        if (a.seat === 'spectator') return this.sendError(ws, '旁观者不能重开');
        if (state.status !== 'finished') return this.sendError(ws, '对局结束后才能再来一局');
        state.board = INITIAL_BOARD;
        state.turn = 'red';
        state.status = state.seats.red && state.seats.black ? 'playing' : 'waiting';
        state.ready = { red: false, black: false };
        state.winner = null;
        state.reason = '';
        state.lastMove = null;
        state.ply = 0;
        state.history = [];
        await this.putState(state);
        await this.env.DB.prepare('DELETE FROM moves WHERE room_code = ?').bind(state.code).run().catch(() => {});
        await this.updateRoomRow(state);
        await this.broadcast();
        break;
      }
      default:
        this.sendError(ws, '未知消息类型');
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): Promise<void> {
    try {
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch { /* noop */ }
    await this.broadcast(); // 座位保留，断线可重连；这里只更新在线状态
  }

  async webSocketError(_ws: WebSocket, _error: unknown): Promise<void> {
    await this.broadcast();
  }
}
