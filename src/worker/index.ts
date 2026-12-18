import type { Env } from './env';
import {
  AI_LEVELS, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH,
  type AiLevel, type GameMode,
} from '../shared/protocol';

export { Room } from './room';

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
  });
}

function randomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (v) => ROOM_CODE_ALPHABET[v % ROOM_CODE_ALPHABET.length]).join('');
}

const roomStub = (env: Env, code: string): DurableObjectStub =>
  env.ROOM.get(env.ROOM.idFromName(code));

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);

    try {
      // 健康检查
      if (path === '/api/health' && request.method === 'GET') {
        return json({ ok: true, service: 'xiangqi-room', time: Date.now() });
      }

      // 开房间：创建房间码并登记到 D1，同时初始化对应的 Durable Object
      if (path === '/api/rooms' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          mode?: string; aiSide?: string; aiLevel?: string;
        };
        const mode: GameMode = body.mode === 'pve' ? 'pve' : 'pvp';
        const aiSide = body.aiSide === 'red' || body.aiSide === 'black' ? body.aiSide : null;
        const aiLevel: AiLevel = AI_LEVELS.includes(body.aiLevel as AiLevel)
          ? body.aiLevel as AiLevel : 'normal';
        const now = Date.now();
        for (let i = 0; i < 8; i++) {
          const code = randomCode();
          const exists = await env.DB.prepare('SELECT code FROM rooms WHERE code = ?').bind(code).first();
          if (exists) continue;
          await env.DB.prepare(
            'INSERT INTO rooms (code, created_at, status, updated_at) VALUES (?, ?, ?, ?)',
          ).bind(code, now, 'waiting', now).run();
          await roomStub(env, code).fetch('https://do/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code,
              mode,
              aiSide: mode === 'pve' ? (aiSide ?? 'black') : null,
              aiLevel,
            }),
          });
          return json({ code, url: `${url.origin}/?r=${code}`, mode, aiSide, aiLevel });
        }
        return json({ error: '房间码生成失败，请重试' }, 503);
      }

      // 房间信息（进入指定房间前校验）
      const info = path.match(/^\/api\/rooms\/([A-Z2-9]{6})$/);
      if (info && request.method === 'GET') {
        const row = await env.DB.prepare(
          'SELECT code, created_at, status, winner, reason, move_count FROM rooms WHERE code = ?',
        ).bind(info[1]).first();
        if (!row) return json({ error: '房间不存在' }, 404);
        return json({ room: row });
      }

      // 入座（免登录，clientId 由浏览器 localStorage 生成并长期保存）
      const join = path.match(/^\/api\/rooms\/([A-Z2-9]{6})\/join$/);
      if (join && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { clientId?: string };
        const clientId = (body.clientId ?? '').slice(0, 64);
        if (!clientId) return json({ error: '缺少 clientId' }, 400);
        const row = await env.DB.prepare('SELECT code FROM rooms WHERE code = ?').bind(join[1]).first();
        if (!row) return json({ error: '房间不存在' }, 404);
        return roomStub(env, join[1]).fetch('https://do/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: join[1], clientId }),
        });
      }

      // 棋谱复盘（读取 D1 中的落子记录）
      const replay = path.match(/^\/api\/rooms\/([A-Z2-9]{6})\/moves$/);
      if (replay && request.method === 'GET') {
        const { results } = await env.DB.prepare(
          'SELECT ply, side, from_pos, to_pos, piece, captured, board, created_at FROM moves WHERE room_code = ? ORDER BY ply',
        ).bind(replay[1]).all();
        return json({ moves: results });
      }

      // WebSocket 升级：全部交给房间的 Durable Object 处理
      if (path === '/api/ws' && request.method === 'GET') {
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected Upgrade: websocket', { status: 426 });
        }
        const code = url.searchParams.get('r') ?? '';
        const clientId = (url.searchParams.get('cid') ?? '').slice(0, 64);
        if (!/^[A-Z2-9]{6}$/.test(code) || !clientId) {
          return new Response('Bad room or clientId', { status: 400 });
        }
        return roomStub(env, code).fetch(request);
      }

      return json({ error: 'Not Found' }, 404);
    } catch (err) {
      console.error('[api]', err);
      return json({ error: '服务开小差了，请稍后重试' }, 500);
    }
  },
};
