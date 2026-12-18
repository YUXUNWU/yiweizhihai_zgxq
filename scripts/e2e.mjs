// 端到端模拟：用 mock 的 DurableObjectState / D1 / WebSocket 跑完整对局流程
// 验证「入座 → 就绪 → 走子裁决 → 非法着法 → 认输 → 重开」服务端逻辑
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = await build({
  entryPoints: ['src/worker/room.ts'],
  bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2022',
});
const bundlePath = join(tmpdir(), '.room-e2e-bundle.mjs');
await writeFile(bundlePath, out.outputFiles[0].text);
const { Room } = await import(bundlePath);

// Node 原生 Response 不允许 101 状态码（Workers 运行时允许），用等价 mock 替代
class MockResponse {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    this.headers = new Headers(init.headers);
    this.webSocket = init.webSocket;
  }
  static json(data, init = {}) {
    return new MockResponse(JSON.stringify(data), {
      ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
    });
  }
  async json() { return JSON.parse(this.body); }
}
globalThis.Response = MockResponse;

// ---- mock 运行时 ----
class MockWebSocket {
  constructor() { this.sent = []; this.att = null; this.closed = false; }
  send(m) { this.sent.push(m); }
  serializeAttachment(v) { this.att = JSON.parse(JSON.stringify(v)); }
  deserializeAttachment() { return this.att; }
  close() {
    this.closed = true;
    const i = socks.indexOf(this);
    if (i >= 0) socks.splice(i, 1); // 对齐运行时：关闭握手完成后 getWebSockets() 不再返回
  }
}
globalThis.WebSocketPair = class {
  constructor() { this[0] = new MockWebSocket(); this[1] = new MockWebSocket(); }
};
globalThis.WebSocketRequestResponsePair = class { constructor(a, b) { this.a = a; this.b = b; } };

const socks = [];
const storage = new Map();
const ctx = {
  storage: {
    get: async (k) => storage.get(k),
    put: async (k, v) => storage.set(k, JSON.parse(JSON.stringify(v))),
  },
  getWebSockets: () => socks,
  acceptWebSocket: (ws) => socks.push(ws),
  setWebSocketAutoResponse: () => {},
};
const moveRows = [];
const sqlLog = [];
const DB = {
  prepare(sql) {
    return {
      bind(...args) {
        return {
          run: async () => { sqlLog.push([sql, args]); if (/INSERT INTO moves/.test(sql)) moveRows.push(args); return {}; },
          first: async () => null,
          all: async () => ({ results: [] }),
        };
      },
    };
  },
};
const room = new Room(ctx, { DB });
const CODE = 'ABC234';
const RED = 'client-red', BLACK = 'client-black';
const post = (path, body) => room.fetch(new Request(`https://do${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}));
const wsReq = (cid) => new Request(`https://do/api/ws?r=${CODE}&cid=${cid}`, {
  headers: { Upgrade: 'websocket' },
});
const lastState = (ws) => {
  for (let i = ws.sent.length - 1; i >= 0; i--) {
    const m = JSON.parse(ws.sent[i]);
    if (m.type === 'state') return m;
  }
  return null;
};
const say = (ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
const state = () => storage.get('state');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('  ✓', name); };

await (async () => {
  await post('/init', { code: CODE });
  t('初始化房间为 waiting 且棋盘就位', () => {
    assert.equal(state().status, 'waiting');
    assert.equal(state().board.length, 90);
  });

  const j1 = await (await post('/join', { code: CODE, clientId: RED })).json();
  const j2 = await (await post('/join', { code: CODE, clientId: BLACK })).json();
  const j3 = await (await post('/join', { code: CODE, clientId: 'third' })).json();
  t('前两人依次占红/黑，第三人旁观', () => {
    assert.equal(j1.seat, 'red');
    assert.equal(j2.seat, 'black');
    assert.equal(j3.seat, 'spectator');
    assert.equal(state().seats.red, RED);
    assert.equal(state().seats.black, BLACK);
  });

  const r1 = await room.fetch(wsReq(RED));
  const r2 = await room.fetch(wsReq(BLACK));
  const [wsRed, wsBlack] = socks;
  t('WebSocket 升级成功并下发身份与状态', () => {
    assert.equal(r1.status, 101);
    assert.equal(r2.status, 101);
    assert.equal(lastState(wsRed).you, 'red');
    assert.equal(lastState(wsBlack).you, 'black');
    assert.deepEqual(lastState(wsRed).online, { red: true, black: true });
  });

  await say(wsRed, { type: 'ready', ready: true });
  t('单人准备不开始', () => assert.equal(state().status, 'waiting'));
  await say(wsBlack, { type: 'ready', ready: true });
  t('双人就绪自动开局，红先', () => {
    assert.equal(state().status, 'playing');
    assert.equal(state().turn, 'red');
    assert.equal(lastState(wsBlack).state.status, 'playing');
  });

  const before = state().board;
  await say(wsBlack, { type: 'move', from: 64, to: 67 });
  t('非轮次走子被拒绝且棋盘不变', () => {
    assert.equal(state().board, before);
    assert.equal(JSON.parse(wsBlack.sent.at(-1)).type, 'error');
  });

  await say(wsRed, { type: 'move', from: 63, to: 54 }); // 兵未过河横走，非法
  t('非法走法（兵横走）被拒绝', () => {
    assert.equal(state().board, before);
    assert.equal(state().ply, 0);
  });

  await say(wsRed, { type: 'move', from: 64, to: 67 }); // 炮二平五
  t('合法走子被接受并广播，切到黑方', () => {
    assert.equal(state().board[64], '.');
    assert.equal(state().board[67], 'C');
    assert.equal(state().turn, 'black');
    assert.equal(state().ply, 1);
    assert.deepEqual(state().history, ['炮八平五']);
    assert.deepEqual(state().lastMove, { from: 64, to: 67 });
    assert.equal(lastState(wsBlack).state.board, state().board);
  });
  t('落子写入 D1 moves 表且更新 rooms 行', () => {
    assert.equal(moveRows.length, 1);
    assert.equal(moveRows[0][0], CODE);
    assert.equal(moveRows[0][2], 'red');
    assert.ok(sqlLog.some(([s]) => /UPDATE rooms/.test(s)));
  });

  await say(wsBlack, { type: 'move', from: 1, to: 20 }); // 黑马 (1,0)→(2,2)
  t('黑方合法走子后切回红方', () => {
    assert.equal(state().turn, 'red');
    assert.equal(state().ply, 2);
    assert.equal(moveRows.length, 2);
  });

  await say(wsBlack, { type: 'resign' });
  t('认输判对方胜', () => {
    assert.equal(state().status, 'finished');
    assert.equal(state().winner, 'red');
    assert.equal(state().reason, '黑方认输');
  });

  await say(wsRed, { type: 'move', from: 64, to: 60 });
  t('已结束后不能再走子', () => assert.equal(state().ply, 2));

  await say(wsRed, { type: 'restart' });
  t('再来一局重置棋盘并清理棋谱，双方仍在座直接开局', () => {
    const s = state();
    assert.equal(s.status, 'playing');
    assert.equal(s.turn, 'red');
    assert.equal(s.ply, 0);
    assert.equal(s.history.length, 0);
    assert.equal(s.board[64], 'C');
    assert.equal(s.seats.red, RED);
    assert.equal(s.seats.black, BLACK);
    assert.ok(sqlLog.some(([q]) => /DELETE FROM moves/.test(q)));
  });

  await room.webSocketClose(wsBlack, 1000, 'bye', true);
  t('断线不释放座位，只更新在线状态', () => {
    assert.equal(state().seats.black, BLACK);
    assert.deepEqual(lastState(wsRed).online, { red: true, black: false });
  });

  const r3 = await room.fetch(wsReq(BLACK));
  t('同一 clientId 重连回到原座位', () => {
    assert.equal(r3.status, 101);
    assert.equal(lastState(socks.at(-1)).you, 'black');
    assert.deepEqual(lastState(socks.at(-1)).online, { red: true, black: true });
  });
})();

// ---- 人机对战（AI 执黑）----
await (async () => {
  storage.clear(); socks.length = 0; moveRows.length = 0; sqlLog.length = 0;
  const pveRoom = new Room(ctx, { DB });
  const PVE_CODE = 'BCD345';
  const postPve = (path, body) => pveRoom.fetch(new Request(`https://do${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  const wsPveReq = (cid) => new Request(`https://do/api/ws?r=${PVE_CODE}&cid=${cid}`, {
    headers: { Upgrade: 'websocket' },
  });
  const sayPve = (ws, msg) => pveRoom.webSocketMessage(ws, JSON.stringify(msg));
  const pveState = () => storage.get('state');

  await postPve('/init', { code: PVE_CODE, mode: 'pve', aiSide: 'black', aiLevel: 'easy' });
  t('人机房间初始化后电脑占据黑方座位', () => {
    const s = pveState();
    assert.equal(s.mode, 'pve');
    assert.equal(s.aiSide, 'black');
    assert.equal(s.seats.red, null);
    assert.ok(s.seats.black);
  });

  const pj1 = await (await postPve('/join', { code: PVE_CODE, clientId: RED })).json();
  const pj2 = await (await postPve('/join', { code: PVE_CODE, clientId: BLACK })).json();
  t('AI 座位不会分配给真人，第三人只能旁观', () => {
    assert.equal(pj1.seat, 'red');
    assert.equal(pj2.seat, 'spectator');
  });

  await pveRoom.fetch(wsPveReq(RED));
  const wsPve = socks[0];
  await sayPve(wsPve, { type: 'ready', ready: true });
  t('单人准备即开局，AI 方显示在线', () => {
    const s = pveState();
    assert.equal(s.status, 'playing');
    assert.equal(s.turn, 'red');
    assert.equal(s.ply, 0);
    assert.deepEqual(lastState(wsPve).online, { red: true, black: true });
  });

  await sayPve(wsPve, { type: 'move', from: 64, to: 67 });
  t('人类落子后 AI 自动应手并写入棋谱', () => {
    const s = pveState();
    assert.equal(s.ply, 2);
    assert.equal(s.turn, 'red');
    assert.equal(moveRows.length, 2);
    assert.equal(moveRows[0][2], 'red');
    assert.equal(moveRows[1][2], 'black');
    assert.equal(lastState(wsPve).state.ply, 2);
  });

  await sayPve(wsPve, { type: 'resign' });
  t('人机对战认输判电脑获胜', () => {
    assert.equal(pveState().status, 'finished');
    assert.equal(pveState().winner, 'black');
  });

  await sayPve(wsPve, { type: 'restart' });
  t('人机重开保留 AI 配置并直接开局', () => {
    const s = pveState();
    assert.equal(s.status, 'playing');
    assert.equal(s.mode, 'pve');
    assert.equal(s.aiSide, 'black');
    assert.equal(s.ply, 0);
  });
})();

// ---- 人机对战（AI 执红先手）----
await (async () => {
  storage.clear(); socks.length = 0; moveRows.length = 0; sqlLog.length = 0;
  const firstRoom = new Room(ctx, { DB });
  const FIRST_CODE = 'CDE456';
  const postFirst = (path, body) => firstRoom.fetch(new Request(`https://do${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  const wsFirstReq = (cid) => new Request(`https://do/api/ws?r=${FIRST_CODE}&cid=${cid}`, {
    headers: { Upgrade: 'websocket' },
  });
  const sayFirst = (ws, msg) => firstRoom.webSocketMessage(ws, JSON.stringify(msg));
  const firstState = () => storage.get('state');

  await postFirst('/init', { code: FIRST_CODE, mode: 'pve', aiSide: 'red', aiLevel: 'easy' });
  const join = await (await postFirst('/join', { code: FIRST_CODE, clientId: BLACK })).json();
  t('电脑执红时真人自动执黑', () => assert.equal(join.seat, 'black'));

  await firstRoom.fetch(wsFirstReq(BLACK));
  const wsBlack = socks[0];
  await sayFirst(wsBlack, { type: 'ready', ready: true });
  t('电脑执红时准备后自动先手', () => {
    const s = firstState();
    assert.equal(s.status, 'playing');
    assert.equal(s.ply, 1);
    assert.equal(s.turn, 'black');
    assert.equal(moveRows[0][2], 'red');
  });

  await sayFirst(wsBlack, { type: 'resign' });
  await sayFirst(wsBlack, { type: 'restart' });
  t('电脑执红重开后再次自动先手', () => {
    const s = firstState();
    assert.equal(s.ply, 1);
    assert.equal(s.turn, 'black');
    assert.equal(s.winner, null);
  });
})();

console.log(`\n全部 ${n} 项服务端端到端断言通过 ✅`);
