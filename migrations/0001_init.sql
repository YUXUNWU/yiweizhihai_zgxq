-- 房间表：房间码、状态、对局双方客户端标识、结果与步数
CREATE TABLE IF NOT EXISTS rooms (
  code          TEXT PRIMARY KEY,
  created_at    INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'waiting',
  red_client    TEXT,
  black_client  TEXT,
  winner        TEXT,
  reason        TEXT,
  move_count    INTEGER NOT NULL DEFAULT 0,
  finished_at   INTEGER,
  updated_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rooms_status ON rooms(status, created_at);

-- 棋谱表：每一步保存着法与走后局面快照（90 字符棋盘串），可复盘
CREATE TABLE IF NOT EXISTS moves (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  room_code   TEXT NOT NULL,
  ply         INTEGER NOT NULL,
  side        TEXT NOT NULL,
  from_pos    INTEGER NOT NULL,
  to_pos      INTEGER NOT NULL,
  piece       TEXT NOT NULL,
  captured    TEXT,
  board       TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_moves_room_ply ON moves(room_code, ply);
