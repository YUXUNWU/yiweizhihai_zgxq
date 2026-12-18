/**
 * 中国象棋规则引擎（前后端共用）
 * 棋盘用 90 字符的字符串表示：index = y * 9 + x，y=0 为黑方底线（屏幕上方）。
 * 大写字母 = 红方，小写字母 = 黑方：K将帅 A士仕 E象相 H马 R车 C炮 P兵卒
 */
export const W = 9;
export const H = 10;
export type Side = 'red' | 'black';
export type Board = string;
export interface Move { from: number; to: number }
export interface Status { over: boolean; winner: Side | null; reason: string }

export const idx = (x: number, y: number): number => y * W + x;
export const xy = (i: number): { x: number; y: number } => ({ x: i % W, y: Math.floor(i / W) });
export const inside = (x: number, y: number): boolean => x >= 0 && x < W && y >= 0 && y < H;
export const pieceAt = (b: Board, i: number): string => b[i] ?? '.';
export const other = (s: Side): Side => (s === 'red' ? 'black' : 'red');
export const sideOf = (p: string): Side | null =>
  p === '.' || p === undefined ? null : p === p.toUpperCase() ? 'red' : 'black';

export const PIECE_NAME: Record<string, string> = {
  K: '帅', k: '将', A: '仕', a: '士', E: '相', e: '象',
  H: '马', h: '马', R: '车', r: '车', C: '炮', c: '炮', P: '兵', p: '卒',
};

export const INITIAL_BOARD: Board = [
  'rheakaehr',
  '.........',
  '.c.....c.',
  'p.p.p.p.p',
  '.........',
  '.........',
  'P.P.P.P.P',
  '.C.....C.',
  '.........',
  'RHEAKAEHR',
].join('');

const inPalace = (side: Side, x: number, y: number): boolean =>
  x >= 3 && x <= 5 && (side === 'red' ? y >= 7 && y <= 9 : y >= 0 && y <= 2);
const crossedRiver = (side: Side, y: number): boolean => (side === 'red' ? y <= 4 : y >= 5);

/** 伪合法走法：不考虑走后己方被将军（含"送将""飞将"） */
export function generatePseudoMoves(b: Board, side: Side, from?: number): Move[] {
  const out: Move[] = [];
  const starts: number[] = [];
  if (from !== undefined) {
    if (from >= 0 && from < W * H && sideOf(pieceAt(b, from)) === side) starts.push(from);
  } else {
    for (let i = 0; i < W * H; i++) if (sideOf(pieceAt(b, i)) === side) starts.push(i);
  }

  for (const f of starts) {
    const p = pieceAt(b, f);
    const { x, y } = xy(f);
    const kind = p.toUpperCase();
    const add = (tx: number, ty: number): void => {
      if (!inside(tx, ty)) return;
      const t = idx(tx, ty);
      if (sideOf(pieceAt(b, t)) === side) return;
      out.push({ from: f, to: t });
    };
    const slide = (dx: number, dy: number): void => {
      let tx = x + dx, ty = y + dy;
      while (inside(tx, ty)) {
        const q = pieceAt(b, idx(tx, ty));
        if (q === '.') out.push({ from: f, to: idx(tx, ty) });
        else {
          if (sideOf(q) !== side) out.push({ from: f, to: idx(tx, ty) });
          break;
        }
        tx += dx; ty += dy;
      }
    };

    switch (kind) {
      case 'R': {
        slide(1, 0); slide(-1, 0); slide(0, 1); slide(0, -1);
        break;
      }
      case 'C': {
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          let tx = x + dx, ty = y + dy, screen = false;
          while (inside(tx, ty)) {
            const q = pieceAt(b, idx(tx, ty));
            if (!screen) {
              if (q === '.') out.push({ from: f, to: idx(tx, ty) });
              else screen = true;
            } else if (q !== '.') {
              if (sideOf(q) !== side) out.push({ from: f, to: idx(tx, ty) });
              break; // 炮架之后遇到的第一个子即为唯一可吃目标
            }
            tx += dx; ty += dy;
          }
        }
        break;
      }
      case 'H': {
        for (const [dx, dy, lx, ly] of [
          [1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1],
          [2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0],
        ]) {
          if (pieceAt(b, idx(x + lx, y + ly)) !== '.') continue; // 蹩马腿
          add(x + dx, y + dy);
        }
        break;
      }
      case 'E': {
        for (const [dx, dy] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
          const tx = x + dx, ty = y + dy;
          if (!inside(tx, ty) || crossedRiver(side, ty)) continue; // 象/相不过河
          if (pieceAt(b, idx(x + dx / 2, y + dy / 2)) !== '.') continue; // 塞象眼
          add(tx, ty);
        }
        break;
      }
      case 'A': {
        for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          if (inPalace(side, x + dx, y + dy)) add(x + dx, y + dy);
        }
        break;
      }
      case 'K': {
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (inPalace(side, x + dx, y + dy)) add(x + dx, y + dy);
        }
        break;
      }
      case 'P': {
        const fy = side === 'red' ? y - 1 : y + 1; // 红向上、黑向下
        add(x, fy);
        if (crossedRiver(side, y)) { add(x - 1, y); add(x + 1, y); }
        break;
      }
    }
  }
  return out;
}

/** 是否正被将军：含"将帅对面（飞将）"判定 */
export function isInCheck(b: Board, side: Side): boolean {
  const king = side === 'red' ? 'K' : 'k';
  const ki = b.indexOf(king);
  if (ki < 0) return true;
  for (const m of generatePseudoMoves(b, other(side))) if (m.to === ki) return true;
  // 将帅同列且中间无子 → 双方均视为被将，走成该局面的一方即为非法
  const oi = b.indexOf(side === 'red' ? 'k' : 'K');
  if (oi >= 0) {
    const a = xy(ki), o = xy(oi);
    if (a.x === o.x) {
      let blocked = false;
      for (let y = Math.min(a.y, o.y) + 1; y < Math.max(a.y, o.y); y++) {
        if (pieceAt(b, idx(a.x, y)) !== '.') { blocked = true; break; }
      }
      if (!blocked) return true;
    }
  }
  return false;
}

export function applyMove(b: Board, m: Move): Board {
  const a = b.split('');
  a[m.to] = a[m.from];
  a[m.from] = '.';
  return a.join('');
}

export function legalMoves(b: Board, side: Side, from?: number): Move[] {
  return generatePseudoMoves(b, side, from).filter((m) => !isInCheck(applyMove(b, m), side));
}

export function isLegal(b: Board, side: Side, m: Move): boolean {
  return Number.isInteger(m.from) && Number.isInteger(m.to) &&
    m.from >= 0 && m.from < 90 && m.to >= 0 && m.to < 90 &&
    legalMoves(b, side, m.from).some((x) => x.to === m.to);
}

/** 中国象棋：将死或困毙均判该方负 */
export function statusOf(b: Board, sideToMove: Side): Status {
  if (b.indexOf('K') < 0) return { over: true, winner: 'black', reason: '将帅被擒' };
  if (b.indexOf('k') < 0) return { over: true, winner: 'red', reason: '将帅被擒' };
  if (legalMoves(b, sideToMove).length === 0) {
    return { over: true, winner: other(sideToMove), reason: isInCheck(b, sideToMove) ? '将死' : '困毙' };
  }
  return { over: false, winner: null, reason: '' };
}

const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
/** 生成简式中文记谱，如「炮二平五」「马8进7」（不做前后兵区分） */
export function describeMove(b: Board, m: Move): string {
  const p = pieceAt(b, m.from);
  if (p === '.') return '';
  const side = sideOf(p)!;
  const f = xy(m.from), t = xy(m.to);
  const fileNo = (x: number): number => (side === 'red' ? 9 - x : x + 1);
  const num = (n: number): string => (side === 'red' ? CN[n - 1] ?? String(n) : String(n));
  let act: string, val: string;
  if (f.y === t.y) {
    act = '平'; val = num(fileNo(t.x));
  } else {
    act = (side === 'red' ? t.y < f.y : t.y > f.y) ? '进' : '退';
    val = 'HEA'.includes(p.toUpperCase()) ? num(fileNo(t.x)) : num(Math.abs(t.y - f.y));
  }
  return `${PIECE_NAME[p]}${num(fileNo(f.x))}${act}${val}`;
}
