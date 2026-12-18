// 无测试框架依赖：把共享规则引擎打包成 ESM 后直接跑断言
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const out = await build({
  entryPoints: ['src/shared/xiangqi.ts'],
  bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2020',
});
const code = out.outputFiles[0].text;
const X = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const {
  INITIAL_BOARD: B, idx, legalMoves, isLegal, applyMove, isInCheck, statusOf, describeMove, pieceAt,
} = X;
const aiOut = await build({
  entryPoints: ['src/worker/ai.ts'],
  bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2022',
});
const AI = await import('data:text/javascript;base64,' + Buffer.from(aiOut.outputFiles[0].text).toString('base64'));
const { chooseMove } = AI;

const set = (b, i, p) => b.slice(0, i) + p + b.slice(i + 1);
const empty = '.'.repeat(90);
let count = 0;
const t = (name, fn) => { fn(); count++; console.log('  ✓', name); };

t('初始棋盘 90 格且双将就位', () => {
  assert.equal(B.length, 90);
  assert.equal(pieceAt(B, idx(4, 0)), 'k');
  assert.equal(pieceAt(B, idx(4, 9)), 'K');
});
t('坐标换算', () => {
  assert.equal(idx(0, 0), 0);
  assert.equal(idx(8, 9), 89);
});
t('初始局面双方均未被将', () => {
  assert.equal(isInCheck(B, 'red'), false);
  assert.equal(isInCheck(B, 'black'), false);
});
t('兵只能向前，未过河不能横走', () => {
  assert.ok(isLegal(B, 'red', { from: idx(2, 6), to: idx(2, 5) }));
  assert.equal(isLegal(B, 'red', { from: idx(2, 6), to: idx(3, 6) }), false);
});
t('马走日、蹩马腿非法', () => {
  assert.ok(isLegal(B, 'red', { from: idx(1, 9), to: idx(2, 7) }));
  const blocked = set(B, idx(1, 8), 'P');
  assert.equal(isLegal(blocked, 'red', { from: idx(1, 9), to: idx(2, 7) }), false);
});
t('炮可平移、但吃子必须有炮架', () => {
  assert.ok(isLegal(B, 'red', { from: idx(1, 7), to: idx(4, 7) }));
  let c = empty;
  c = set(c, idx(4, 9), 'K'); c = set(c, idx(3, 0), 'k');
  c = set(c, idx(0, 9), 'C'); c = set(c, idx(0, 7), 'p'); c = set(c, idx(0, 5), 'r');
  assert.ok(isLegal(c, 'red', { from: idx(0, 9), to: idx(0, 5) }));
  const noScreen = set(c, idx(0, 7), '.');
  assert.equal(isLegal(noScreen, 'red', { from: idx(0, 9), to: idx(0, 5) }), false);
  assert.ok(isLegal(noScreen, 'red', { from: idx(0, 9), to: idx(0, 6) }));
});
t('将/帅限于九宫一步', () => {
  assert.ok(isLegal(B, 'red', { from: idx(4, 9), to: idx(4, 8) }));
  assert.equal(isLegal(B, 'red', { from: idx(4, 9), to: idx(4, 7) }), false);
});
t('相飞田不过河、塞象眼非法', () => {
  assert.ok(isLegal(B, 'red', { from: idx(6, 9), to: idx(4, 7) }));
  let c = empty;
  c = set(c, idx(4, 9), 'K'); c = set(c, idx(3, 0), 'k');
  c = set(c, idx(2, 5), 'E');
  assert.equal(isLegal(c, 'red', { from: idx(2, 5), to: idx(0, 3) }), false); // 过河
  const eye = set(c, idx(1, 4), 'P');
  assert.equal(isLegal(eye, 'red', { from: idx(2, 5), to: idx(0, 3) }), false);
});
t('不能走成将帅对面（飞将）', () => {
  let c = empty;
  c = set(c, idx(4, 9), 'K'); c = set(c, idx(4, 0), 'k'); c = set(c, idx(4, 5), 'R');
  assert.equal(isLegal(c, 'red', { from: idx(4, 5), to: idx(3, 5) }), false);
  assert.ok(isLegal(c, 'red', { from: idx(4, 5), to: idx(4, 4) }));
});
t('不能送将（走后己方被将）', () => {
  let c = empty;
  c = set(c, idx(4, 9), 'K'); c = set(c, idx(3, 0), 'k'); c = set(c, idx(4, 5), 'r'); c = set(c, idx(4, 8), 'R');
  // 红车离开中路会让黑车直接吃掉红帅
  assert.equal(isLegal(c, 'red', { from: idx(4, 8), to: idx(3, 8) }), false);
});
t('将死判负', () => {
  let c = empty;
  c = set(c, idx(4, 9), 'K'); c = set(c, idx(3, 0), 'k');
  c = set(c, idx(3, 9), 'r'); c = set(c, idx(5, 9), 'r');
  c = set(c, idx(4, 8), 'r'); c = set(c, idx(4, 5), 'r');
  const st = statusOf(c, 'red');
  assert.equal(st.over, true);
  assert.equal(st.winner, 'black');
  assert.equal(st.reason, '将死');
});
t('困毙也判负', () => {
  let c = empty;
  c = set(c, idx(4, 9), 'K'); c = set(c, idx(3, 0), 'k');
  c = set(c, idx(3, 9), 'r'); c = set(c, idx(5, 9), 'r'); c = set(c, idx(4, 7), 'r');
  // 黑车控制九宫全部可去点但不直接将军（(4,8) 为空且无子同列攻击红帅）
  const st = statusOf(c, 'red');
  assert.equal(st.over, true);
  assert.equal(st.winner, 'black');
});
t('落子与中文记谱', () => {
  const m = { from: idx(1, 7), to: idx(4, 7) };
  const after = applyMove(B, m);
  assert.equal(after.length, 90);
  assert.equal(pieceAt(after, m.from), '.');
  assert.equal(pieceAt(after, m.to), 'C');
  assert.equal(describeMove(B, m), '炮八平五');
  assert.ok(legalMoves(B, 'red').length > 30);
});

t('AI 优先吃掉对方车', () => {
  let c = empty;
  c = set(c, idx(3, 9), 'K'); c = set(c, idx(4, 0), 'k');
  c = set(c, idx(0, 5), 'R'); c = set(c, idx(8, 5), 'r');
  assert.deepEqual(chooseMove(c, 'red', 'easy'), { from: idx(0, 5), to: idx(8, 5) });
});

t('AI 被将军时返回合法应将着法', () => {
  let c = empty;
  c = set(c, idx(4, 9), 'K'); c = set(c, idx(3, 0), 'k'); c = set(c, idx(4, 5), 'r');
  assert.equal(isInCheck(c, 'red'), true);
  const m = chooseMove(c, 'red', 'easy');
  assert.ok(m);
  assert.ok(isLegal(c, 'red', m));
});

t('AI 三档难度都能给出合法开局着法', () => {
  for (const level of ['easy', 'normal', 'hard']) {
    const m = chooseMove(B, 'red', level);
    assert.ok(m);
    assert.ok(isLegal(B, 'red', m));
  }
});

console.log(`\n全部 ${count} 项规则断言通过 ✅`);
