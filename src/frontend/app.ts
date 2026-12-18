import { isInCheck } from '../shared/xiangqi';
import type { RoomState, Seat, ServerMsg } from '../shared/protocol';
import { BoardView } from './board';
import { RoomSocket, type NetStatus } from './net';
import qrcode from 'qrcode-generator';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const CODE_RE = /^[A-Z2-9]{6}$/;

function getClientId(): string {
  const key = 'xiangqi_client_id';
  let v = localStorage.getItem(key);
  if (!v) {
    v = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(key, v);
  }
  return v;
}
const CID = getClientId();

let code = '';
let state: RoomState | null = null;
let you: Seat = 'spectator';
let online = { red: false, black: false };
let net: RoomSocket | null = null;
let lastPly = -1;
let lastStatus = '';
let toastTimer: number | undefined;
let audioCtx: AudioContext | null = null;

const view = new BoardView($<HTMLCanvasElement>('board'));
view.onMove = (from, to) => net?.send({ type: 'move', from, to });

function toast(msg: string): void {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t.hidden = true; }, 2200);
}

function beep(freq: number, dur = 0.08, type: OscillatorType = 'sine'): void {
  try {
    audioCtx ??= new AudioContext();
    void audioCtx.resume();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.07, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + dur);
  } catch { /* 浏览器未授权音频时静默 */ }
}

function buildInvite(): void {
  const link = `${location.origin}/?r=${code}`;
  $('invite-link').textContent = link;
  try {
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    $('qr-box').innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  } catch {
    $('qr-box').textContent = '二维码生成失败，请直接复制链接';
  }
}

async function copyLink(): Promise<void> {
  const link = `${location.origin}/?r=${code}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('房间链接已复制，发给好友即可进入');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = link; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
    toast('房间链接已复制');
  }
}

function renderSeat(side: 'red' | 'black'): void {
  const s = state!;
  const el = $(`seat-${side}`);
  const isMe = you === side;
  const filled = !!s.seats[side];
  const label = filled ? (isMe ? '我' : '对手') : '空位';
  const conn = filled ? ` · ${online[side] ? '●在线' : '○离线'}` : '';
  const ready = s.ready[side] ? ' · <em class="ok">已就绪</em>' : '';
  el.innerHTML = `<b>${side === 'red' ? '红方' : '黑方'}${isMe ? ' · 我' : ''}</b><span>${label}${conn}${ready}</span>`;
  el.classList.toggle('me', isMe);
}

function renderHistory(): void {
  const list = state!.history;
  $<HTMLOListElement>('history-list').innerHTML = list.length
    ? list.map((n, i) => `<li class="${i % 2 === 0 ? 'r' : 'b'}">${i % 2 === 0 ? '红' : '黑'} · ${n}</li>`).join('')
    : '<li style="list-style:none;color:#8c7a63">暂无着法</li>';
}

function render(): void {
  if (!state) return;
  const s = state;
  $('room-code').textContent = s.code;
  renderSeat('red');
  renderSeat('black');
  view.setData(s, you);

  let text = '';
  if (s.status === 'waiting') {
    if (you === 'spectator') text = '房间已满，您正在旁观';
    else if (!s.seats.red || !s.seats.black) text = '等待对手加入 · 扫码或分享链接邀请';
    else if (!s.ready[you as 'red' | 'black']) text = '双方已就座，请点击「准备」';
    else text = '您已准备，等待对手准备…';
  } else if (s.status === 'playing') {
    text = `${s.turn === 'red' ? '红方' : '黑方'}行棋${isInCheck(s.board, s.turn) ? ' · 将军！' : ''}${s.turn === you ? ' · 轮到您' : ' · 对方思考中'}`;
  } else {
    text = `对局结束 · ${s.winner === 'red' ? '红方胜' : '黑方胜'}（${s.reason}）`;
  }
  $('status-text').textContent = text;

  const seatPlayer = you !== 'spectator';
  const myReady = seatPlayer && s.ready[you as 'red' | 'black'];
  const btnReady = $<HTMLButtonElement>('btn-ready');
  btnReady.disabled = !(s.status === 'waiting' && seatPlayer);
  btnReady.textContent = myReady ? '取消准备' : '准备';
  btnReady.classList.toggle('primary', !myReady);
  $<HTMLButtonElement>('btn-resign').disabled = !(s.status === 'playing' && seatPlayer);
  $<HTMLButtonElement>('btn-restart').disabled = !(s.status === 'finished' && seatPlayer);
  renderHistory();

  if (lastPly >= 0 && s.ply > lastPly) {
    if (s.status === 'finished') { beep(660, 0.18, 'triangle'); window.setTimeout(() => beep(880, 0.22, 'triangle'), 170); }
    else if (isInCheck(s.board, s.turn)) beep(720, 0.12, 'square');
    else beep(420, 0.07);
  }
  lastPly = s.ply;
  if (lastStatus && lastStatus !== s.status && s.status === 'playing') beep(520, 0.1);
  lastStatus = s.status;
}

function onMsg(m: ServerMsg): void {
  if (m.type === 'error') { toast(m.message); return; }
  state = m.state; you = m.you; online = m.online;
  render();
}

function onStatus(s: NetStatus): void {
  $('net').className = `net ${s === 'online' ? 'online' : s === 'offline' ? 'offline' : ''}`;
  $('net-text').textContent = s === 'online' ? '已连接' : s === 'offline' ? '重连中' : '连接中';
}

function bindUI(): void {
  $('btn-qr').onclick = () => { $('qr-modal').hidden = false; };
  $('btn-qr-close').onclick = () => { $('qr-modal').hidden = true; };
  $('qr-modal').onclick = (e) => { if (e.target === $('qr-modal')) $('qr-modal').hidden = true; };
  $('btn-copy').onclick = () => void copyLink();
  $('btn-copy2').onclick = () => void copyLink();
  $('btn-ready').onclick = () => {
    if (you === 'spectator') return;
    net?.send({ type: 'ready', ready: !state?.ready[you] });
  };
  $('btn-resign').onclick = () => { if (confirm('确定认输吗？')) net?.send({ type: 'resign' }); };
  $('btn-restart').onclick = () => net?.send({ type: 'restart' });
  $('btn-new').onclick = async () => {
    const res = await fetch('/api/rooms', { method: 'POST' });
    if (!res.ok) return toast('开房间失败，请重试');
    const d = await res.json() as { code: string };
    location.href = `/?r=${d.code}`;
  };
  $('btn-join').onclick = () => { $('join-modal').hidden = false; $<HTMLInputElement>('join-input').focus(); };
  $('btn-join-close').onclick = () => { $('join-modal').hidden = true; };
  $('btn-join-ok').onclick = async () => {
    const v = $<HTMLInputElement>('join-input').value.trim().toUpperCase();
    if (!CODE_RE.test(v)) return toast('请输入 6 位房间号');
    const res = await fetch(`/api/rooms/${v}`);
    if (!res.ok) return toast('房间不存在，请检查房间号');
    location.href = `/?r=${v}`;
  };
  $('join-input').addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') $<HTMLButtonElement>('btn-join-ok').click();
  });
  $('btn-history').onclick = () => { const p = $('history-panel'); p.hidden = !p.hidden; };
}

async function boot(): Promise<void> {
  try {
    const params = new URLSearchParams(location.search);
    let c = (params.get('r') ?? '').toUpperCase();
    if (!c) {
      // 点开链接即进入游戏房间界面：自动开一个房间
      const res = await fetch('/api/rooms', { method: 'POST' });
      if (!res.ok) throw new Error('创建房间失败');
      const d = await res.json() as { code: string };
      c = d.code;
      history.replaceState(null, '', `/?r=${c}`);
    }
    if (!CODE_RE.test(c)) { $('status-text').textContent = '房间号无效'; return; }
    const info = await fetch(`/api/rooms/${c}`);
    if (!info.ok) { $('status-text').textContent = '房间不存在，可点「开新房间」'; return; }
    code = c;
    const jr = await fetch(`/api/rooms/${c}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: CID }),
    });
    if (!jr.ok) { $('status-text').textContent = '进入房间失败，请刷新重试'; return; }
    const jd = await jr.json() as { seat: Seat; state: RoomState };
    you = jd.seat; state = jd.state;
    buildInvite();
    render();
    net = new RoomSocket(c, CID, onMsg, onStatus);
    net.connect();
  } catch (e) {
    console.error(e);
    $('status-text').textContent = '网络异常，请刷新重试';
  }
}

bindUI();
void boot();
