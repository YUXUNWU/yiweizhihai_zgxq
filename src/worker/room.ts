import type { Env } from './env';
import {
  INITIAL_BOARD, applyMove, describeMove, isLegal, other, pieceAt, statusOf,
  type Side,
} from '../shared/xiangqi';
import {
  AI_CLIENT_ID, AI_LEVELS,
  type AiLevel, type ClientMsg, type GameMode, type JoinResult, type RoomConfig,
  type RoomState, type Seat, type ServerStateMsg,
} from '../shared/protocol';
import { chooseMove } from './ai';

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

  private async getState(code = '', config?: Partial<RoomConfig>): Promise<RoomState> {
    const saved = await this.ctx.storage.get<RoomState>('state');
    if (saved) {
      let dirty = false;
      if (saved.mode !== 'pvp' && saved.mode !== 'pve') { saved.mode = 'pvp'; dirty = true; }
      if (saved.aiSide !== null && saved.aiSide !== 'red' && saved.aiSide !== 'black') {
        saved.aiSide = null; dirty = true;
      }
      if (!AI_LEVELS.includes(saved.aiLevel as AiLevel)) { saved.aiLevel = 'normal'; dirty = true; }
      if (dirty) await this.ctx.storage.put('state', saved);
      return saved;
    }

    const mode: GameMode = config?.mode === 'pve' ? 'pve' : 'pvp';
    const aiSide = mode === 'pve' ? (config?.aiSide === 'red' ? 'red' : 'black') : null;
    const requestedLevel = config?.aiLevel;
    const aiLevel: AiLevel = AI_LEVELS.includes(requestedLevel as AiLevel)
      ? requestedLevel as AiLevel : 'normal';
    const aiRed = mode === 'pve' && aiSide === 'red';
    const aiBlack = mode === 'pve' && aiSide === 'black';
    const now = Date.now();
    const fresh: RoomState = {
      code, mode, aiSide, aiLevel,
      board: INITIAL_BOARD, turn: 'red', status: 'waiting',
      ready: { red: aiRed, black: aiBlack },
      seats: { red: aiRed ? AI_CLIENT_ID : null, black: aiBlack ? AI_CLIENT_ID : null },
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
    if (s.mode === 'pve' && s.aiSide) {
      const humanSide = other(s.aiSide);
      if (s.seats[humanSide] === clientId) seat = humanSide;
      else if (!s.seats[humanSide]) { s.seats[humanSide] = clientId; seat = humanSide; }
      else seat = 'spectator';
    } else {
      if (s.seats.red === clientId) seat = 'red';
      else if (s.seats.black === clientId) seat = 'black';
      else if (!s.seats.red) { s.seats.red = clientId; seat = 'red'; }
      else if (!s.seats.black) { s.seats.black = clientId; seat = 'black'; }
      else seat = 'spectator';
    }
    if (`${s.seats.red}|${s.seats.black}` !== before) {
      await this.putState(s);
      await this.updateRoomRow(s);
    }
    return seat;
  }

  private online(s: RoomState): { red: boolean; black: boolean } {
    const o = { red: false, black: false };
    if (s.mode === 'pve' && s.aiSide) o[s.aiSide] = true;
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.seat === 'red') o.red = true;
      if (a?.seat === 'black') o.black = true;
    }
    return o;
  }

  private async sendState(ws: WebSocket, state: RoomState, seat: Seat): Promise<void> {
    const msg: ServerStateMsg = { type: 'state', state, you: seat, online: this.online(state) };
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
      const body = (await request.json().catch(() => ({}))) as {
        code?: string; mode?: string; aiSide?: string; aiLevel?: string;
      };
      const code = (body.code ?? '').toUpperCase();
      if (!CODE_RE.test(code)) return Response.json({ error: '房间码无效' }, { status: 400 });
      await this.getState(code, {
        mode: body.mode === 'pve' ? 'pve' : 'pvp',
        aiSide: body.aiSide === 'red' || body.aiSide === 'black' ? body.aiSide : null,
        aiLevel: AI_LEVELS.includes(body.aiLevel as AiLevel) ? body.aiLevel as AiLevel : 'normal',
      });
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

  /** 统一提交着法：人类与 AI 共用同一套服务端裁决、记谱与入库逻辑 */
  private async commitMove(s: RoomState, side: Side, from: number, to: number): Promise<string | null> {
    if (s.status !== 'playing') return '对局尚未开始或已结束';
    if (s.turn !== side) return '还没轮到该方走棋';
    if (!Number.isInteger(from) || !Number.isInteger(to)) return '着法格式错误';
    if (!isLegal(s.board, side, { from, to })) return '非法走法';

    const piece = pieceAt(s.board, from);
    const captured = pieceAt(s.board, to);
    const notation = describeMove(s.board, { from, to });
    const nextBoard = applyMove(s.board, { from, to });
    const nextTurn = other(side);

    s.board = nextBoard;
    s.turn = nextTurn;
    s.lastMove = { from, to };
    s.ply += 1;
    s.history.push(notation);
    if (s.history.length > 200) s.history.shift();

    const st = statusOf(nextBoard, nextTurn);
    if (st.over) {
      s.status = 'finished';
      s.winner = st.winner;
      s.reason = st.reason;
    }
    await this.putState(s);
    try {
      await this.env.DB.prepare(
        `INSERT INTO moves (room_code, ply, side, from_pos, to_pos, piece, captured, board, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(s.code, s.ply, side, from, to, piece,
        captured === '.' ? null : captured, nextBoard, s.updatedAt).run();
      await this.updateRoomRow(s);
    } catch (e) { console.error('[d1] 落子入库失败', e); }
    return null;
  }

  /** 人机模式下，若当前轮到电脑则立即计算并落子；返回是否已产生电脑着法 */
  private async maybePlayAi(s: RoomState): Promise<boolean> {
    if (s.mode !== 'pve' || !s.aiSide) return false;
    if (s.status !== 'playing' || s.turn !== s.aiSide) return false;

    const move = chooseMove(s.board, s.aiSide, s.aiLevel);
    if (!move) {
      s.status = 'finished';
      s.winner = other(s.aiSide);
      s.reason = `${s.aiSide === 'red' ? '红方' : '黑方'}无棋可走`;
      await this.putState(s);
      await this.updateRoomRow(s);
      await this.broadcast();
      return true;
    }
    const err = await this.commitMove(s, s.aiSide, move.from, move.to);
    if (err) {
      console.error('[ai] 生成非法着法', err, move);
      return false;
    }
    await this.broadcast();
    return true;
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
        const humanSide = state.mode === 'pve' && state.aiSide ? other(state.aiSide) : null;
        const readyOk = humanSide
          ? state.ready[humanSide]
          : !!(state.seats.red && state.seats.black && state.ready.red && state.ready.black);
        if (readyOk) {
          state.status = 'playing';
          state.turn = 'red';
        }
        await this.putState(state);
        await this.updateRoomRow(state);
        if (state.status === 'playing' && await this.maybePlayAi(state)) break;
        await this.broadcast();
        break;
      }
      case 'move': {
        if (a.seat === 'spectator') return this.sendError(ws, '旁观者不能走棋');
        if (state.mode === 'pve' && state.aiSide && a.seat === state.aiSide) {
          return this.sendError(ws, '电脑回合由系统自动走棋');
        }
        const from = Number(msg.from), to = Number(msg.to);
        const err = await this.commitMove(state, a.seat, from, to);
        if (err) return this.sendError(ws, err);
        if (state.status === 'playing' && await this.maybePlayAi(state)) break;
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
        const humanSide = state.mode === 'pve' && state.aiSide ? other(state.aiSide) : null;
        state.board = INITIAL_BOARD;
        state.turn = 'red';
        state.status = humanSide || (state.seats.red && state.seats.black) ? 'playing' : 'waiting';
        state.ready = {
          red: state.mode === 'pve' && state.aiSide === 'red',
          black: state.mode === 'pve' && state.aiSide === 'black',
        };
        state.winner = null;
        state.reason = '';
        state.lastMove = null;
        state.ply = 0;
        state.history = [];
        await this.putState(state);
        await this.env.DB.prepare('DELETE FROM moves WHERE room_code = ?').bind(state.code).run().catch(() => {});
        await this.updateRoomRow(state);
        if (state.status === 'playing' && await this.maybePlayAi(state)) break;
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
