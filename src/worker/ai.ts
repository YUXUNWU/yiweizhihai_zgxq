import {
  applyMove, legalMoves, other, pieceAt, sideOf, xy,
  type Board, type Move, type Side,
} from '../shared/xiangqi';
import type { AiLevel } from '../shared/protocol';

const MATE = 1_000_000;
const VALUE: Record<string, number> = {
  K: 100_000, R: 900, C: 450, H: 420, A: 190, E: 190, P: 100,
};
const LEVEL_CONFIG: Record<AiLevel, { depth: number; nodes: number }> = {
  easy: { depth: 1, nodes: 600 },
  normal: { depth: 2, nodes: 3_000 },
  hard: { depth: 3, nodes: 9_000 },
};

interface SearchContext { nodes: number; max: number }

function positionBonus(kind: string, i: number, side: Side): number {
  const { x, y } = xy(i);
  let bonus = (4 - Math.abs(x - 4)) * 4;
  if (kind === 'P') {
    const advance = side === 'red' ? 9 - y : y;
    bonus += advance * 4;
    const crossed = side === 'red' ? y <= 4 : y >= 5;
    if (crossed) bonus += 25;
  }
  if (kind === 'K') bonus = Math.floor(bonus / 2);
  return bonus;
}

function evaluate(board: Board, side: Side): number {
  let score = 0;
  for (let i = 0; i < 90; i++) {
    const p = pieceAt(board, i);
    if (p === '.') continue;
    const owner = sideOf(p)!;
    const value = VALUE[p.toUpperCase()] + positionBonus(p.toUpperCase(), i, owner);
    score += owner === side ? value : -value;
  }
  return score;
}

function moveOrderScore(board: Board, move: Move): number {
  const attacker = pieceAt(board, move.from);
  const victim = pieceAt(board, move.to);
  if (victim !== '.') {
    return VALUE[victim.toUpperCase()] * 10 - VALUE[attacker.toUpperCase()];
  }
  const { x, y } = xy(move.to);
  return (4 - Math.abs(x - 4)) * 2 + (attacker.toUpperCase() === 'P' ? (9 - Math.abs(4.5 - y)) : 0);
}

function orderedMoves(board: Board, side: Side): Move[] {
  return legalMoves(board, side).sort((a, b) =>
    moveOrderScore(board, b) - moveOrderScore(board, a));
}

function search(
  board: Board, side: Side, depth: number, alpha: number, beta: number,
  ply: number, ctx: SearchContext,
): number {
  ctx.nodes += 1;
  const myKing = side === 'red' ? 'K' : 'k';
  const enemyKing = side === 'red' ? 'k' : 'K';
  if (board.indexOf(enemyKing) < 0) return MATE - ply;
  if (board.indexOf(myKing) < 0) return -MATE + ply;
  if (ctx.nodes >= ctx.max) return evaluate(board, side);

  const moves = orderedMoves(board, side);
  if (moves.length === 0) return -MATE + ply;
  if (depth <= 0) return evaluate(board, side);

  let best = -Infinity;
  for (const move of moves) {
    const score = -search(
      applyMove(board, move), other(side), depth - 1, -beta, -alpha, ply + 1, ctx,
    );
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta || ctx.nodes >= ctx.max) break;
  }
  return best;
}

/** 服务端 AI：返回当前局面下该方的最优合法着法；无棋可走时返回 null */
export function chooseMove(board: Board, side: Side, level: AiLevel): Move | null {
  const moves = orderedMoves(board, side);
  if (moves.length === 0) return null;

  const config = LEVEL_CONFIG[level] ?? LEVEL_CONFIG.normal;
  const ctx: SearchContext = { nodes: 0, max: config.nodes };
  let best = moves[0];
  let bestScore = -Infinity;
  let alpha = -Infinity;

  for (const move of moves) {
    const score = -search(
      applyMove(board, move), other(side), config.depth - 1, -Infinity, -alpha, 1, ctx,
    );
    if (score > bestScore) {
      bestScore = score;
      best = move;
    }
    if (score > alpha) alpha = score;
    if (ctx.nodes >= ctx.max) break;
  }
  return best;
}
