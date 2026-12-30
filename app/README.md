# 汤局：公司内部多人海龟汤

这是基于 v0.9 设计实现的可运行内部试用版，与 `../prototype/` 的静态模拟原型分开。React、TypeScript、Express、Socket.IO 和 SQLite 运行在一个 Node.js 进程中，适合单实例、小范围同事试玩。

当前代码、自动化测试和浏览器验收已完成。真实模型质量、同事真人试玩和正式环境部署仍需相应外部条件，不能用规则演示或自动化测试代替。

## 已实现

- 私有邀请码房间、2～8 人、固定 8 桌 8 凳；第 9 人拒绝加入。
- 黑色 Claude 主理人、彩色 Claude 玩家，玩家可换色、改名和准备。
- 每人提名一道题、重复提名合并、全房投票、改投和弃权；平票、全弃权或无人提名时按服务端规则选题。
- 内置 90 道结构化题目：原有 3 道开发示例，加上 87 道暗黑、惊悚与深夜场犯罪题；每题都有事实、提示、里程碑和评分规则。
- 讨论与正式提问分流，稳定 `#Qn`、重复问题合并、同问、公开回答、失败重试。
- 白名单 AI 上下文与确定性事实裁决；复合问题、错误前提、非法 factId、冲突、超时和预算耗尽均不会生成自由答案。
- 自动阶段提示、需另一名在线玩家确认的三级手动提示，以及不改写旧回答的追加复核记录。
- 已确认线索与玩家假设分板管理；讨论、假设和私人草案不进入模型上下文。
- 个人私密草案、锁定提交、跳过/缺交、确定性 rubric 评分、同分决胜、并列获胜和全零无赢家。
- 分阶段汤底揭晓、可跳过的氛围短句、冠军 Claude 跳起/举手、黑色 Claude 颁奖、当前房间积分 +1。
- 房间积分跨轮保留、再来一局、解散二次确认并清空积分；不做账号积分和全局排行。
- 每房间串行命令队列、命令幂等、按玩家裁剪快照、断线席位保留和恢复令牌。
- SQLite 事务持久化、进程重启恢复、房间 TTL、在线状态与连接状态分离。
- 公司共享口令的 HttpOnly Cookie、基础频率/长度限制、安全响应头和结构化健康检查。
- 私人提交抽屉的键盘焦点管理、移动端推理板、系统及手动减弱动效。

## 内置题库

当前共 90 道题（难度：新手 15 · 进阶 46 · 困难 29；题材 12 类，含 情色犯罪 4 · 血腥犯罪 3 · 恐怖犯罪 3）。新增题包括《牛吃草》《绿牙齿》《第五个人》《过生日》《别再闪了》《两声短铃》《一路叮当》《数数》《丢失的手机》《一幅画》《窗外的雨》《山顶》《敲门》《山屋的第五个人》《外婆的苹果》，《合身的睡衣》《盲人按摩》《小冰箱》《后背的缝》《温泉里的头发》《外卖盒》《玻璃罐》《夜班测量》《婚礼录像》《补上的牙》，以及 10 道深夜场高难度犯罪题《管子还是冰的》《血肠是热的》《第七夜的指甲》《监控里的那件外套》《玻璃珠里的编号》《安全词之后她还在笑》《骨灰盒里的肋骨》《电梯只停死人那一层》《这只套是死后戴上的》《司仪咬破了新娘的手指》。题库收录死亡、血腥、恐怖及成人向情色犯罪等重度虚构推理黑汤；题卡通过题材和难度标识内容方向，由玩家在提名前自行选择。

大部分新增题来自公开网页候选的内部试玩改写，来源 URL 和获取日期登记在服务端 `src/server/content-sources.ts`，不进入公开题目快照。公开可见不等于已经获得正式改编授权。之前补入的 10 道原创题与本次新增的 10 道深夜场高难黑汤均为内部原创，来源状态记为 `internal-original`；其余改编题仍为内部试玩、许可复核待完成。不要将这版题库直接用于公开或商业发布。

## 本地运行

要求 Node.js 22 或更高版本。当前开发与验证使用 Node.js 22。

```bash
npm ci
npm run dev
```

打开 `http://127.0.0.1:3000`。开发模式由同一个 Node 进程挂载 Vite，不需要分别启动前后端。默认数据库位于 `./data/soup-players.sqlite`。

生产模式：

```bash
npm run build
NODE_ENV=production PORT=3000 npm start
```

正式内部试用必须设置 `ACCESS_CODE`，并通过 HTTPS 提供服务。仅在本机 HTTP 验证共享口令流程时，可临时设置 `COOKIE_SECURE=false`；不要把这种配置用于正式访问。

环境变量见 `.env.example`。共享口令只是轻量内部门禁，不是员工账号或 SSO。

## AI 配置

不配置 `AI_API_KEY_FILE` 或 `AI_API_KEY` 时，运行离线规则演示主持人，只用于开发联调。

配置真实模型时使用 OpenAI 兼容的 `/chat/completions` 接口（默认适配 DeepSeek `deepseek-flash`）。推荐将密钥保存在项目根目录外的 `../.secrets/ai_api_key`（权限 `600`，位于 Vite 与 Docker 构建上下文之外，且已加入 `.gitignore`），通过 `AI_API_KEY_FILE` 注入，避免明文暴露在 `docker inspect` 环境变量中：

```bash
AI_API_KEY_FILE='../.secrets/ai_api_key'
AI_BASE_URL='https://api.deepseek.com/v1'
AI_MODEL='deepseek-flash'
AI_MAX_CONCURRENT=2
AI_TOTAL_REQUEST_BUDGET=1000
AI_TIMEOUT_MS=20000
AI_MAX_TOKENS=2000
```

> 说明：`deepseek-flash` 包含推理 token，建议 `AI_MAX_TOKENS` 保持在 `2000` 及以上，避免思考阶段耗尽额度导致结构化 JSON 输出为空。

模型只负责理解问题和选择候选事实，最终回答由题库事实裁决器决定。发往外部模型的内容包括当前正式问题、锁定题目的公开汤面、事实选项和已回答公开问答，不包含题库答案、匹配关键词、自由讨论、玩家假设或私人草案。

请求预算和并发限制是单进程运行参数，不是跨重启的成本账单。真实模型上线前仍需用正式黄金集验收质量、延迟、token 和成本。

## Docker Compose

在 `../.secrets/ai_api_key` 放置模型 API Key（或通过 `AI_API_KEY_SECRET_FILE` 指定宿主机路径），并在 `app/.env` 中设置 `ACCESS_CODE` 等非密钥配置，不要把真实凭据提交到仓库。容器默认以 `node` 用户（UID `1000`）运行；在 Linux 宿主机上请确保宿主机密钥文件对 UID `1000` 只读可读（例如 `chown 1000:1000` + `chmod 400` 或 `640`）。

```bash
docker compose up --build -d
docker compose ps
```

Compose 默认把端口绑定到 `127.0.0.1:3000`，应由公司内网反向代理提供 HTTPS 和 WebSocket Upgrade。SQLite 数据保存在 `soup_data` 卷中。

镜像使用 Node.js 22，与当前本机验证版本一致。`/api/health` 可用于存活检查，返回 SQLite 和主持人模式，不返回题目、玩家或凭据。

## 备份与恢复

本地备份：

```bash
npm run db:backup -- ./backups/soup-players.sqlite
```

Compose 备份：

```bash
docker compose exec soup-players \
  node dist/server/server/db-backup.js /data/backups/soup-players.sqlite
```

恢复会替换目标数据库。先停止服务，确认备份文件后再执行；脚本会先做完整性检查，并尽量为当前数据库生成一份恢复前备份。

```bash
docker compose stop soup-players
docker compose run --rm --no-deps -e RESTORE_CONFIRM=RESTORE soup-players \
  node dist/server/server/db-restore.js /data/backups/soup-players.sqlite /data/soup-players.sqlite
docker compose start soup-players
```

本地恢复：

```bash
RESTORE_CONFIRM=RESTORE npm run db:restore -- ./backups/soup-players.sqlite ./data/soup-players.sqlite
```

恢复后启动服务并检查 `/api/health`，再用原有房间链接和恢复令牌核对房间内容。定时备份需要由部署环境的任务调度器执行，本项目没有内置常驻备份计划。

## 验证

```bash
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
```

自动化测试覆盖 90 道题的满分评分与公开字段隔离、87 道暗黑与深夜场新题的来源和事实命中，以及确定性评分、8 席上限、提名投票到结算、私密草案、AI 白名单与非法输出、正负提问、超时/预算、提示与纠错、SQLite 重启与备份恢复、8 个真实 Socket.IO 客户端、共享口令 Cookie 和进程重启恢复。

浏览器验收共 3 项，覆盖两个隔离 Chromium 会话的完整对局、键盘焦点、390px 移动推理板、冠军动效开关、刷新恢复、解散确认、1440 / 768 / 390 三档等待房，以及新增《外婆的苹果》的双人整局和 100 分结算。

详细结果和未验证项见 `VERIFICATION.md`。

## 数据与边界

- 恢复令牌在数据库中只保存 SHA-256 散列，浏览器保存在对应房间的 localStorage 项中。
- 共享口令验证后只把其散列写入 HttpOnly Cookie，不写入口令到浏览器存储或 Socket 握手数据。
- 服务日志不记录问题正文、昵称、恢复令牌或访问口令。
- 90 道题只用于内部联调与小范围试玩；改编题虽有公开来源登记，但尚未完成正式授权、内容审核和同事真人试玩。20 道原创与深夜场成人向黑汤同样只限内部试玩。
- 当前是单实例内部试用架构，不包含公开注册、公共大厅、SSO、多副本、Redis、消息队列或全局排行。
