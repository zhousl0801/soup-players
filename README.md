# Soup Players（汤局）

面向 2～8 人联机的多人海龟汤（情境猜谜）Web 应用。由 AI 担任主理人负责问答裁决、上下文提示与语义复盘评分，也支持无 API Key 时的离线规则演示模式。前后端与 SQLite 持久化运行在单个 Node.js 进程中，适合好友开黑或团队内网自托管。

**Node.js 22+ · React 19 · TypeScript 5 · Express 5 · Socket.IO 4 · SQLite · Docker**

---

## 核心功能

### 房间与选汤大厅
- **私有邀请码房间**：创建 6 位邀请码房间并支持一键复制邀请链接，固定最多 8 席（2 人在线即可开局）；内置 16 色彩色 Claude 玩家头像与黑色 Claude 主理人标识。
- **搜索、筛选与投票**：大厅提供关键词检索及「难度 × 题材」二级筛选；成员可推荐话题（按推荐数置顶），房主可直接开局或发起全房投票（支持改投、弃权及平票规则决胜）。
- **断线重连与席位治理**：页面刷新或断线后通过本地恢复令牌自动回房，大厅同名离线成员重进时自动回收旧席位，房主也可主动清理离线席位。

### 实时推理工作区
- **对话与提问分流**：同一时间线内区分自由讨论与正式提问，提供全部 / 问答 / 讨论筛选视图；正式提问分配稳定 `#Qn` 编号，自动合并重复问题并记录「同问」，支持对存疑回答发起复核（追加纠错记录，不篡改历史回答）。
- **非模态底部托盘**：线索板、我的答案与智能提示均收拢在底部非模态托盘中，推理时可随时对照聊天记录整理线索或改写答案，不遮挡主对话流。
- **分板线索管理**：区分「已确认线索」与「我的假设」，按人物、时间、地点、动机、手法、其他六类归档，可从已回答的 `#Qn` 一键沉淀为线索。

### AI 主理人与确定性护栏
- **双模式主持**：接入任意 OpenAI 兼容 `/chat/completions` 接口（默认适配 DeepSeek），未配置密钥时自动降级为离线规则演示主持人，本地可直接运行联调。
- **白名单上下文隔离**：发往模型的请求经过严格构造，只包含当前题目信息、公开问答与事实选项，不传入自由讨论、玩家假设或私密答案。
- **确定性裁决与容错**：服务端裁决器校验模型返回的 `factId`、复合问题拆问、错误前提及与历史公开回答的逻辑冲突，避免自由发挥或前后矛盾；调度层内置重试、超时、并发上限与单进程请求预算保护。

### 上下文智能提示
- **三级深度 × 五种方向**：支持 L1 盲区指路、L2 复盘串联、L3 临门一脚三个层级，并可指定提示方向（主理人判断 / 人物关系 / 时间经过 / 核心动机 / 关键异常）。
- **协作确认与防剧透**：手动提示需另一名在线队友确认后触发；AI 结合已公开问答实时生成提示并经过长片段防剧透校验，离线或异常时自动跳过已覆盖里程碑回退到题库内置引导。

### 双轨评分与深度复盘
- **私密答案与精准度**：玩家在个人草案中分「实际经过、人物关系、核心动机、手法与反转」四项作答，提交前对其他成员不可见；支持提交后修订，修订次数与全房提示次数会计入精准度系数。
- **语义评分 + 规则降级**：揭晓阶段优先调用 AI 对提交内容按 Rubric 进行语义评分（分 `full` / `partial` / `miss` 三档，支持逻辑矛盾扣分与个体评语）；不可用时自动降级为带中文否定词识别的本地确定性 Rubric 评分。
- **全过程复盘**：结算页展示完整汤底、关键推理路径、个人得分拆解、关键转折问答、房间累计积分，以及四项奖项（最佳推理、破冰神探、一眼洞穿、细节捕手）。

---

## 对局流程

```mermaid
flowchart LR
    A["创建 / 加入房间<br/>6 位邀请码 · 2–8 人"] --> B["大厅选汤<br/>搜索筛选 · 推荐 · 投票"]
    B --> C["推理对局<br/>正式提问 #Qn · 自由讨论"]
    C --> D["辅助推演<br/>线索板 · 三级智能提示 · 复核"]
    D --> C
    C --> E["私密提交答案<br/>锁定 / 修订 / 跳过"]
    E --> F["真相揭晓与复盘<br/>汤底 · 评分 · 奖项 · 房间积分"]
    F -->|再来一局| B
    F -->|解散房间| G["清理积分并归档"]
```

---

## 系统架构与技术栈

整个应用运行在单个 Node.js 进程中：开发态由 Express 挂载 Vite 中间件，生产态由同一进程直接提供静态资源、HTTP API 与 Socket.IO 实时通道。

```mermaid
flowchart TD
    Client["Web 客户端<br/>React 19 + TypeScript + Vite 7<br/>Socket.IO Client"]

    subgraph Server["Node.js 单进程服务端（app/src/server）"]
        Gateway["Express 5 + Socket.IO 4<br/>访问口令门禁 · 安全响应头 · /api/health"]
        RoomSvc["RoomService 领域服务<br/>每房间串行队列 · commandId 幂等 · 视角裁剪快照"]
        HostSched["HostScheduler 调度层<br/>并发限制 · 请求预算 · 超时与退避重试"]
        Adj["Adjudicator & Scoring<br/>白名单上下文 · 确定性裁决 · Rubric 评分与复盘分析"]
        Repo["SQLiteRoomRepository<br/>事务持久化 · 重启恢复 · 7 天 TTL"]
    end

    LLM["OpenAI 兼容模型 API<br/>（默认 DeepSeek，无 Key 时降级离线演示）"]
    DB[("SQLite 数据库<br/>soup-players.sqlite")]

    Client <-->|HTTP / WebSocket| Gateway
    Gateway --> RoomSvc
    RoomSvc --> Repo
    Repo <--> DB
    RoomSvc --> Adj
    Adj --> HostSched
    HostSched -.->|JSON 结构化请求| LLM
```

| 层次 | 选型 | 职责 |
| --- | --- | --- |
| 前端 | React 19、TypeScript 5.9、Vite 7 | 类对话客户端界面、非模态底部托盘、响应式布局 |
| 实时通信 | Express 5、Socket.IO 4、Zod 4 | 房间命令路由、协议校验、按玩家裁剪快照推送 |
| 持久化 | `better-sqlite3` | 房间与时间线事务落盘、重启恢复、在线备份与恢复 |
| AI 主持 | OpenAI 兼容 `/chat/completions` + 规则降级 | 问题理解、上下文提示生成、语义评分与离线演示 |
| 测试 | Node `test` runner（`tsx`）、Playwright | 领域/题库/AI/Socket 单元测试与多会话浏览器端到端验收 |

---

## 内置题库概览

当前内置 **90 道** 结构化海龟汤（`app/src/server/content.ts` 与 `app/src/server/story-bank-dark.ts`），每道题均包含公开汤面、完整汤底、结构化事实表、阶段里程碑、三级人工提示及评分 Rubric（原有 3 题 + 87 道暗黑/惊悚/深夜场犯罪题）。

| 维度 | 分布 |
| --- | --- |
| 难度（3 档） | 新手 15 题 · 进阶 46 题 · 困难 29 题 |
| 题材（12 类） | 悬疑 22 · 现实惊悚 16 · 恐怖 14 · 心理 9 · 灵异 8 · 都市惊悚 6 · 情色犯罪 4 · 血腥犯罪 3 · 恐怖犯罪 3 · 温情 2 · 空间 2 · 搞笑 1 |

> **内容与版权说明**：题库包含悬疑、惊悚、恐怖、死亡、心理向黑汤，以及 10 道高难度成人向深夜场犯罪题（涵盖情色犯罪、血腥犯罪、恐怖犯罪，均为成年人虚构推理设定），玩家可在大厅按题材与难度自主挑选。其中部分题目改编自公开网络候选（来源登记在 `app/src/server/content-sources.ts`），另含内部原创与深夜场内部试玩题目，均**仅限个人学习与小范围内部试玩**，未获得公开出版或商业改编授权，请勿直接用于商业发布。

---

## 快速开始

### 环境要求

- Node.js `>= 22`

### 1. 零配置本地启动（离线规则演示模式）

不配置模型密钥也能直接启动并跑通完整对局流程：

```bash
cd app
npm ci
npm run dev
```

启动后访问 `http://127.0.0.1:3000`。开发模式由同一 Node 进程挂载 Vite，无需分开启动前后端；SQLite 数据默认保存在 `app/data/soup-players.sqlite`。

### 2. 接入真实 AI 主理人（推荐）

复制环境变量模板并放入模型密钥：

```bash
cp app/.env.example app/.env
mkdir -p .secrets && chmod 700 .secrets
printf '%s' '你的_API_KEY' > .secrets/ai_api_key
chmod 600 .secrets/ai_api_key
```

`app/.env` 默认已指向 `AI_API_KEY_FILE=../.secrets/ai_api_key`（位于 `.gitignore` 与 Docker 构建上下文之外），并默认适配 DeepSeek：

```env
AI_API_KEY_FILE=../.secrets/ai_api_key
AI_BASE_URL=https://api.deepseek.com/v1
AI_MODEL=deepseek-flash
AI_MAX_CONCURRENT=2
AI_TOTAL_REQUEST_BUDGET=1000
AI_TIMEOUT_MS=20000
AI_MAX_TOKENS=2000
```

> 若使用带推理过程的模型（如 `deepseek-flash`），建议将 `AI_MAX_TOKENS` 保持在 `2000` 及以上，避免思考阶段耗尽额度导致结构化 JSON 输出截断。

重启 `npm run dev`，终端日志显示 `"hostMode":"openai-compatible"` 即表示已接入真实模型。

### 3. 生产模式构建与运行

```bash
cd app
npm run build
NODE_ENV=production PORT=3000 npm start
```

对外提供服务时建议设置 `ACCESS_CODE` 启用访问门禁，并在反向代理层配置 HTTPS。仅本机通过 HTTP 调试口令流程时，可临时设置 `COOKIE_SECURE=false`。

---

## Docker Compose 部署

1. 在仓库根目录准备好密钥文件 `.secrets/ai_api_key`（若在 Linux 宿主机运行，容器默认使用 UID `1000` 的 `node` 用户，请确保该文件对 UID `1000` 可读）。
2. 编辑 `app/.env`，至少填写 `ACCESS_CODE`（Compose 中该项为必填）：

```env
ACCESS_CODE=your-shared-passcode
COOKIE_SECURE=true
```

3. 启动服务并查看状态：

```bash
cd app
docker compose up --build -d
docker compose ps
```

默认仅绑定在 `127.0.0.1:3000`，建议由 Nginx / Caddy 等反向代理提供 HTTPS 与 WebSocket Upgrade。健康检查端点为 `GET /api/health`，返回持久化状态与当前主持模式，不暴露业务数据或凭据。

---

## 环境变量说明

完整模板见 [app/.env.example](./app/.env.example)。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 服务监听地址（Docker 镜像内默认为 `0.0.0.0`） |
| `PORT` | `3000` | 服务监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据目录 |
| `ROOM_TTL_MS` | `604800000` | 房间过期时长，默认 7 天 |
| `ACCESS_CODE` / `ACCESS_CODE_FILE` | 空（不启用） | 可选的共享访问口令；优先读取 `*_FILE` |
| `COOKIE_SECURE` | 生产环境 `true` | 为 `false` 时允许本机 HTTP 下发口令 Cookie |
| `AI_API_KEY_FILE` / `AI_API_KEY` | 空（离线演示） | 模型密钥路径或明文；优先读取 `*_FILE` |
| `AI_BASE_URL` | `https://api.deepseek.com/v1` | OpenAI 兼容接口地址 |
| `AI_MODEL` | `deepseek-flash` | 模型名称 |
| `AI_MAX_CONCURRENT` | `2` | 单进程最大并发模型请求数 |
| `AI_TOTAL_REQUEST_BUDGET` | `1000` | 单进程生命周期内的请求预算上限 |
| `AI_TIMEOUT_MS` | `20000` | 单次模型调用超时时间（毫秒） |
| `AI_MAX_TOKENS` | `2000` | 模型最大输出 token 数 |

---

## 数据备份、恢复与验证

### 数据库备份与恢复

```bash
# 本地备份
cd app
npm run db:backup -- ./backups/soup-players.sqlite

# 本地恢复（先停止服务，脚本会校验完整性并尽量生成恢复前备份）
RESTORE_CONFIRM=RESTORE npm run db:restore -- ./backups/soup-players.sqlite ./data/soup-players.sqlite
```

Docker Compose 环境：

```bash
# 在线备份
docker compose exec soup-players \
  node dist/server/server/db-backup.js /data/backups/soup-players.sqlite

# 停服恢复
docker compose stop soup-players
docker compose run --rm --no-deps -e RESTORE_CONFIRM=RESTORE soup-players \
  node dist/server/server/db-restore.js /data/backups/soup-players.sqlite /data/soup-players.sqlite
docker compose start soup-players
```

### 测试与检查

```bash
cd app
npm run typecheck         # TypeScript 静态类型检查
npm test                  # 题库、领域逻辑、AI 护栏、评分、持久化与 Socket 测试
npx playwright install chromium
npm run test:e2e          # 多隔离浏览器会话端到端测试（自动先执行 build）
```

---

## 项目结构

```text
soup-players/
├── app/                          # 可运行全栈工程
│   ├── src/
│   │   ├── client/               # React 前端（大厅、对局、结算、非模态托盘、Claude 头像组件）
│   │   ├── server/               # Express + Socket.IO 服务端、AI 主持、评分复盘、题库与 SQLite
│   │   └── shared/               # 前后端共享契约与常量定义
│   ├── tests/                    # 单元与集成测试（ai / content / domain / guide / multiplayer / persistence / socket）
│   ├── e2e/                      # Playwright 端到端测试
│   ├── Dockerfile & compose.yaml # 容器化部署配置
│   ├── README.md                 # 工程运行与运维细则
│   └── VERIFICATION.md           # 验收记录与边界说明
├── content-templates/            # 题库录入与测试 YAML 模板
├── prototype/                    # 早期静态交互原型及视觉探针脚本
├── 首版游戏场景设计.md             # 场景与交互设计文档
├── AI主持与近解引导设计.md         # AI 裁决、白名单隔离与近解提示设计
├── 技术框架选型.md                 # 技术架构与选型权衡
├── 题库维护与内容来源方案.md       # 题库结构化与来源治理方案
├── 题库录入维护指南.md             # 人工录题与校对操作指南
└── 独立差距评审.md                 # 阶段差距评审记录
```

---

## 安全与边界

- **会话与口令安全**：玩家恢复令牌在 SQLite 中仅存 SHA-256 散列；启用 `ACCESS_CODE` 时，校验通过后仅向浏览器写入散列值对应的 `HttpOnly` + `SameSite=Strict` Cookie，并附带基础失败频率限制。
- **隐私与视角裁剪**：服务端按玩家身份裁剪房间快照，私密草案不向其他成员下发；服务端日志不记录问题正文、玩家昵称、恢复令牌或访问口令。
- **架构定位**：当前为单实例自托管架构，不内置用户注册体系、公共匹配大厅、SSO、Redis 或跨房间全局排行榜。
