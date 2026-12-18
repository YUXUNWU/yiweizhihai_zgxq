# 中国象棋 · H5 联机对弈（Cloudflare 全免费方案）

打开链接即是游戏房间界面：自动开房间、扫码/链接邀请好友、两人就绪即开玩。**免注册登录、零服务器成本、全部运行在 Cloudflare 免费层**，部署域名为 `*.workers.dev`。

## 功能

- 点开根链接自动创建房间；`?r=房间号` 进入指定房间；页面内也可「开新房间」「进房间」
- 链接 + 二维码双通道邀请（二维码内容为 `https://<域名>/?r=房间号`）
- 双人免登录入座：浏览器 `localStorage` 生成 clientId，座位与身份绑定，刷新/断线重连不丢座位
- 双人点击「准备」后自动开局，红先黑后；服务端权威校验走子（前端同款规则引擎只做落点高亮）
- 完整中国象棋规则：车/马（蹩腿）/炮（炮架）/象相（塞眼、不过河）/士仕（九宫）/将帅（飞将）/兵卒（过河）、将军、将死、困毙
- 认输、再来一局、中文记谱棋谱、将军提示、在线状态、落子提示音
- WebSocket 自动重连；Durable Object 使用 Hibernation API，空闲时休眠不占时长计费
- D1 记录房间与每一步棋谱（含局面快照），可通过 `GET /api/rooms/XXXXXX/moves` 复盘

## 技术栈一览

| 层 | 选型 |
|---|---|
| 前端 | 原生 TypeScript + Canvas + esbuild 打包，输出 `public/` |
| 静态托管 | Cloudflare Workers Static Assets（`assets.directory`），SPA 回退 |
| 后端 API | Cloudflare Workers 原生 fetch 路由（`/api/*`） |
| 实时通信 | Durable Objects（SQLite 后端）+ WebSocket Hibernation，`idFromName(房间码)` |
| 数据库 | D1（房间表 `rooms`、棋谱表 `moves`）+ DO 内置 SQLite 存对局热状态 |
| 代码托管 / CI | GitHub + Workers Builds（Git 集成）或 GitHub Actions |

详见 [架构设计与选型.md](./架构设计与选型.md)、[部署操作文档.md](./部署操作文档.md)。

## 本地快速开始

```bash
npm install
npm test              # 规则引擎 13 项 + 服务端端到端 15 项断言
npm run check         # TypeScript 类型检查
npm run build         # 生成 public/ 静态资源
npm run d1:local      # 初始化本地 D1 表
npm run dev           # wrangler dev，默认 http://127.0.0.1:8787
```

打开 `http://127.0.0.1:8787/` 会自动开房间；用**无痕窗口或另一个浏览器**打开页面里的邀请链接进入同一房间，双方点「准备」即可对弈（同一浏览器的普通新标签共用 localStorage，会被识别为同一人）。

测试完后：

```bash
curl http://127.0.0.1:8787/api/health
npm run deploy        # 需先按部署文档配置 Cloudflare 账号与 database_id
```

## 目录结构

```
xiangqi-cloudflare/
├── wrangler.jsonc            # Worker/静态资源/DO/D1 全部绑定与迁移
├── package.json              # 依赖与脚本
├── tsconfig.json
├── migrations/0001_init.sql  # D1 表结构
├── scripts/
│   ├── build.mjs             # esbuild 打包前端 → public/
│   ├── test.mjs              # 规则引擎单测
│   └── e2e.mjs               # 服务端房间端到端模拟测试（含 D1/WS mock）
├── src/
│   ├── shared/
│   │   ├── xiangqi.ts        # 前后端共用的规则引擎（90 字符串棋盘）
│   │   └── protocol.ts       # 通信协议与房间状态类型
│   ├── worker/
│   │   ├── index.ts          # REST API、创建房间、WS 升级路由
│   │   ├── room.ts           # Durable Object：房间状态、走子裁决、广播
│   │   └── env.ts            # 绑定类型
│   └── frontend/
│       ├── index.html / style.css / favicon.svg
│       ├── app.ts            # 房间流程、UI、二维码、音效
│       ├── board.ts          # Canvas 棋盘绘制与触摸交互
│       ├── net.ts            # WebSocket 客户端与自动重连
│       └── qr.d.ts
├── public/                   # 构建产物（提交到 GitHub，供 Static Assets 直接托管）
└── .github/workflows/deploy.yml  # 可选的 GitHub Actions 自动部署
```

## API

| 方法与路径 | 说明 |
|---|---|
| `POST /api/rooms` | 开房间，返回 `{ code, url }` |
| `GET /api/rooms/XXXXXX` | 房间是否存在及状态 |
| `POST /api/rooms/XXXXXX/join` | 免登录入座，body `{ clientId }`，返回 `{ seat, state }` |
| `GET /api/rooms/XXXXXX/moves` | D1 棋谱复盘 |
| `GET /api/ws?r=XXXXXX&cid=...` | WebSocket 升级（DO Hibernation） |
| `GET /api/health` | 健康检查 |

## 许可

MIT。棋类规则实现与二维码库 `qrcode-generator`（MIT）均为开源组件。
