import {
  PIECE_NAME, idx, isInCheck, legalMoves, pieceAt, sideOf, xy,
} from '../shared/xiangqi';
import type { RoomState, Seat } from '../shared/protocol';

export class BoardView {
  private ctx: CanvasRenderingContext2D;
  private cell = 40;
  private pad = 22;
  private cssW = 360;
  private cssH = 400;
  private flipped = false;
  private state: RoomState | null = null;
  private you: Seat = 'spectator';
  private selected: number | null = null;
  private targets: number[] = [];
  onMove: (from: number, to: number) => void = () => {};

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('pointerdown', (e) => this.handle(e));
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  setData(state: RoomState, you: Seat): void {
    this.state = state;
    this.you = you;
    this.flipped = you === 'black';
    if (state.status !== 'playing') { this.selected = null; this.targets = []; }
    this.resize();
  }

  private resize(): void {
    const w = this.canvas.parentElement?.clientWidth || 360;
    this.cssW = Math.max(280, Math.min(w, 480));
    this.cell = this.cssW / (8 + 1.1);
    this.pad = this.cell * 0.55;
    this.cssH = 9 * this.cell + 2 * this.pad;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const pw = Math.round(this.cssW * dpr), ph = Math.round(this.cssH * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.canvas.style.width = `${this.cssW}px`;
      this.canvas.style.height = `${this.cssH}px`;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  private screen(i: number): { x: number; y: number } {
    const { x, y } = xy(i);
    return this.flipped ? { x: 8 - x, y: 9 - y } : { x, y };
  }
  private point(x: number, y: number): { cx: number; cy: number } {
    return { cx: this.pad + x * this.cell, cy: this.pad + y * this.cell };
  }
  private line(c: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
    c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
  }

  private fromEvent(e: PointerEvent): number | null {
    const r = this.canvas.getBoundingClientRect();
    const cx = e.clientX - r.left, cy = e.clientY - r.top;
    const sx = Math.round((cx - this.pad) / this.cell);
    const sy = Math.round((cy - this.pad) / this.cell);
    if (sx < 0 || sx > 8 || sy < 0 || sy > 9) return null;
    const p = this.point(sx, sy);
    if (Math.hypot(cx - p.cx, cy - p.cy) > this.cell * 0.52) return null;
    return idx(this.flipped ? 8 - sx : sx, this.flipped ? 9 - sy : sy);
  }

  private handle(e: PointerEvent): void {
    const s = this.state;
    if (!s || s.status !== 'playing' || this.you === 'spectator' || this.you !== s.turn) return;
    const i = this.fromEvent(e);
    if (i === null) return;
    if (this.selected !== null && this.targets.includes(i)) {
      const from = this.selected;
      this.selected = null; this.targets = [];
      this.onMove(from, i);
      return;
    }
    const p = pieceAt(s.board, i);
    if (p !== '.' && sideOf(p) === this.you) {
      this.selected = i;
      this.targets = legalMoves(s.board, this.you, i).map((m) => m.to);
    } else {
      this.selected = null; this.targets = [];
    }
    this.draw();
  }

  private drawCross(c: CanvasRenderingContext2D, x: number, y: number): void {
    const { cx, cy } = this.point(x, y);
    const d = this.cell * 0.09, g = this.cell * 0.2;
    c.lineWidth = 1.2; c.strokeStyle = '#7a5a31';
    const arms: Array<[number, number]> = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
    for (const [sx, sy] of arms) {
      if ((sx < 0 && x === 0) || (sx > 0 && x === 8)) continue;
      this.line(c, cx + sx * g, cy + sy * g, cx + sx * g, cy + sy * (g + d));
      this.line(c, cx + sx * g, cy + sy * (g + d), cx + sx * (g + d), cy + sy * (g + d));
    }
  }

  private drawPiece(c: CanvasRenderingContext2D, cx: number, cy: number, p: string): void {
    const r = this.cell * 0.42;
    const red = sideOf(p) === 'red';
    c.save();
    c.shadowColor = 'rgba(45, 28, 10, .35)'; c.shadowBlur = 5; c.shadowOffsetY = 2;
    c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2);
    c.fillStyle = '#f8ebcd'; c.fill();
    c.shadowColor = 'transparent';
    c.lineWidth = Math.max(1.6, this.cell * 0.045);
    c.strokeStyle = red ? '#b3271e' : '#3a352f'; c.stroke();
    c.beginPath(); c.arc(cx, cy, r * 0.82, 0, Math.PI * 2);
    c.lineWidth = 1; c.strokeStyle = red ? '#dc8075' : '#8d857a'; c.stroke();
    c.fillStyle = red ? '#b3271e' : '#26221e';
    c.font = `bold ${r * 1.12}px "WenQuanYi Micro Hei", "PingFang SC", serif`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(PIECE_NAME[p] ?? p, cx, cy + r * 0.06);
    c.restore();
  }

  draw(): void {
    const c = this.ctx, cell = this.cell, pad = this.pad, s = this.state;
    c.clearRect(0, 0, this.cssW, this.cssH);
    const g = c.createLinearGradient(0, 0, 0, this.cssH);
    g.addColorStop(0, '#f6e3b6'); g.addColorStop(1, '#e3c688');
    c.fillStyle = g; c.fillRect(0, 0, this.cssW, this.cssH);
    c.strokeStyle = '#6f4c24'; c.lineWidth = 1.4;
    c.strokeRect(pad - cell * 0.24, pad - cell * 0.24, 8 * cell + cell * 0.48, 9 * cell + cell * 0.48);
    for (let y = 0; y < 10; y++) this.line(c, pad, pad + y * cell, pad + 8 * cell, pad + y * cell);
    for (let x = 0; x < 9; x++) {
      if (x === 0 || x === 8) this.line(c, pad + x * cell, pad, pad + x * cell, pad + 9 * cell);
      else {
        this.line(c, pad + x * cell, pad, pad + x * cell, pad + 4 * cell);
        this.line(c, pad + x * cell, pad + 5 * cell, pad + x * cell, pad + 9 * cell);
      }
    }
    // 九宫斜线
    const palaceLines: Array<[[number, number], [number, number]]> = [
      [[3, 0], [5, 2]], [[5, 0], [3, 2]], [[3, 7], [5, 9]], [[5, 7], [3, 9]],
    ];
    for (const [[x1, y1], [x2, y2]] of palaceLines) {
      const a = this.point(x1, y1), b = this.point(x2, y2);
      this.line(c, a.cx, a.cy, b.cx, b.cy);
    }
    // 楚河汉界
    c.fillStyle = '#7b5a2e'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = `${cell * 0.6}px "WenQuanYi Micro Hei", serif`;
    const ry = pad + 4.5 * cell;
    c.fillText('楚 河', pad + 2 * cell, ry);
    c.fillText('漢 界', pad + 6 * cell, ry);
    // 炮位与兵位标记（棋盘 180° 旋转对称，无需按视角转换）
    for (const [x, y] of [[1, 2], [7, 2], [1, 7], [7, 7],
      [0, 3], [2, 3], [4, 3], [6, 3], [8, 3], [0, 6], [2, 6], [4, 6], [6, 6], [8, 6]]) {
      this.drawCross(c, x, y);
    }
    if (!s) return;

    // 上一步标记
    if (s.lastMove) {
      for (const i of [s.lastMove.from, s.lastMove.to]) {
        const p = this.screen(i), { cx, cy } = this.point(p.x, p.y);
        c.strokeStyle = '#2f7d5b'; c.lineWidth = 2;
        c.setLineDash([4, 3]);
        c.strokeRect(cx - cell * 0.46, cy - cell * 0.46, cell * 0.92, cell * 0.92);
        c.setLineDash([]);
      }
    }
    // 选中与可落点
    if (this.selected !== null) {
      const p = this.screen(this.selected), { cx, cy } = this.point(p.x, p.y);
      c.strokeStyle = '#1f6fd0'; c.lineWidth = 3;
      c.beginPath(); c.arc(cx, cy, cell * 0.46, 0, Math.PI * 2); c.stroke();
      for (const t of this.targets) {
        const q = this.screen(t), o = this.point(q.x, q.y);
        if (pieceAt(s.board, t) !== '.') {
          c.strokeStyle = '#1f8a4c'; c.lineWidth = 3;
          c.beginPath(); c.arc(o.cx, o.cy, cell * 0.44, 0, Math.PI * 2); c.stroke();
        } else {
          c.fillStyle = 'rgba(31, 138, 76, .55)';
          c.beginPath(); c.arc(o.cx, o.cy, cell * 0.13, 0, Math.PI * 2); c.fill();
        }
      }
    }
    // 棋子
    for (let i = 0; i < 90; i++) {
      const p = pieceAt(s.board, i);
      if (p === '.') continue;
      const q = this.screen(i), o = this.point(q.x, q.y);
      this.drawPiece(c, o.cx, o.cy, p);
    }
    // 将军提示：给被将方的将/帅画红圈
    if (s.status === 'playing' && isInCheck(s.board, s.turn)) {
      const ki = s.board.indexOf(s.turn === 'red' ? 'K' : 'k');
      if (ki >= 0) {
        const q = this.screen(ki), o = this.point(q.x, q.y);
        c.strokeStyle = 'rgba(220, 40, 30, .9)'; c.lineWidth = 3;
        c.beginPath(); c.arc(o.cx, o.cy, cell * 0.5, 0, Math.PI * 2); c.stroke();
      }
    }
  }
}
