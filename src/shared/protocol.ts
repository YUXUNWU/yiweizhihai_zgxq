import type { Board, Side } from './xiangqi';

export type Seat = Side | 'spectator';
export type RoomStatus = 'waiting' | 'playing' | 'finished';

export type GameMode = 'pvp' | 'pve';
export type AiLevel = 'easy' | 'normal' | 'hard';
export const AI_LEVELS: readonly AiLevel[] = ['easy', 'normal', 'hard'];
export const AI_CLIENT_ID = '__AI__';

export interface RoomConfig {
  mode: GameMode;
  aiSide: Side | null;
  aiLevel: AiLevel;
}

export interface RoomState extends RoomConfig {
  code: string;
  board: Board;
  turn: Side;
  status: RoomStatus;
  ready: { red: boolean; black: boolean };
  seats: { red: string | null; black: string | null }; // clientId
  winner: Side | null;
  reason: string;
  lastMove: { from: number; to: number } | null;
  ply: number;
  createdAt: number;
  updatedAt: number;
  history: string[]; // 中文记谱列表
}

export interface ServerStateMsg {
  type: 'state';
  state: RoomState;
  you: Seat;
  online: { red: boolean; black: boolean };
}
export type ServerMsg = ServerStateMsg | { type: 'error'; message: string };

export type ClientMsg =
  | { type: 'sync' }
  | { type: 'ready'; ready: boolean }
  | { type: 'move'; from: number; to: number }
  | { type: 'resign' }
  | { type: 'restart' };

export interface JoinResult { seat: Seat; state: RoomState }

export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混的 I O 0 1
