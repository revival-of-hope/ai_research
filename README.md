# 研知 Research

自托管的研究工作台，把快速问答、深度研究和实验核验放在一起。使用 FastAPI、Pydantic AI、PostgreSQL 与 React，模型调用统一使用 **Responses API**。
## 团队成员
| 姓名   | 学号    |
| :----- | :------ |
| 李胤龙 | 2453195 |
| 熊庭楷 | 2453721 |
| 周禹佟 | 2453727 |

## 快速启动

需要 Docker 与 Docker Compose 2.24.0 或更新版本。在项目根目录运行：

```bash
docker compose up --build -d
```

无需先运行密钥脚本，也无需创建 `.env`。首次启动会迁移数据库、初始化管理员，随机生成 JWT 与 API key 加密密钥，并保存于 uploads 持久卷的 `.local-secrets.json`。重启和重建容器继续使用同一组密钥。

| 入口       | 地址 / 默认值                                  |
| ---------- | ---------------------------------------------- |
| 工作台     | http://localhost:8080                          |
| API 文档   | http://localhost:8080/api/docs                 |
| 健康检查   | http://localhost:8080/api/health               |
| Adminer    | http://localhost:8081                          |
| 初始管理员 | `admin@example.com` / `administrator-password` |
| 开发数据库 | 库名、用户名、密码均为 `research`              |

**默认账户和数据库密码仅供开发。生产环境必须重新配置数据库密码、管理员账户、JWT_SECRET、ENCRYPTION_KEY，启用 HTTPS 和安全 cookie。** 配置项及注释见 [.env.example](.env.example)。需要覆盖默认值时才复制为 `.env`；已有 `.env` 继续优先生效。初始化不会重设已存在管理员的密码。

## 配置模型

登录后打开「模型设置」或「工作区设置」：

1. 选择提供方，自动填入默认地址和推荐模型；地址、名称、模型 ID 都可以修改。
2. 填写 API key，点击「获取可用模型」读取该账户的 Models API 列表。此步骤不会发送模型生成请求。
3. 保存预设，在研究输入框选择使用。可选的「测试连接」会发送一次小型生成请求，可能产生服务商费用；它只检查基本连接和正文响应。

| 提供方   | 默认 API 根地址                                     | 说明                                                         |
| -------- | --------------------------------------------------- | ------------------------------------------------------------ |
| OpenAI   | `https://api.openai.com/v1`                         | Responses                                                    |
| DeepSeek | `https://api.deepseek.com`                          | 官方原生 Responses；推荐 `deepseek-flash`、`deepseek-v4-pro` |
| Qwen     | `https://dashscope.aliyuncs.com/compatible-mode/v1` | 百炼 Responses；可改为密钥对应地域 / 工作空间地址            |
| Claude   | 用户填写                                            | 需要提供 Claude 模型且支持 Responses 的网关                  |
| 自定义   | 可修改                                              | 必须支持 Responses                                           |

Base URL 填 API 根路径，不包含 `/responses`、`/models` 等具体接口。推荐列表不代表账户已获授权；Models API 列表也不保证工具能力。研究需要模型支持函数工具与结构化输出。读取列表失败时保留推荐项并允许手填。Claude 原生 Messages 地址不能直接用于本项目。

API key 在服务端使用 Fernet 加密，已保存密钥不会回显。快速问答与深度研究共用模型设置，默认发送 `reasoning.effort=medium`。同济 DeepSeek Responses 网关使用已实际验证的 `high` 和非严格函数工具 schema，工具参数继续由服务器校验。

DeepSeek 深度研究的计划与审阅使用 Responses 原生 JSON Schema 输出。带工具的研究者返回文本，由应用整理为带来源标签的研究笔记。模型提取结果由 Pydantic 和原文校验共同处理。同济网关的实验事实提取采用提示约束的 JSON 对象输出。

编辑预设时，地址不变可留空密钥继续使用；更改地址后需要重新输入对应密钥，避免把旧密钥发送给另一家服务商。

## 工作台能力

- 邮箱密码账户、HttpOnly cookie、用户数据隔离与管理员管理。
- 快速问答使用单个回答模型，按需调用本地资料和实验核验工具。无需工具时一次模型请求即可回答。保留历史、资料、搜索、停止与用量。
- 深度研究使用主管计划、并行研究者、子任务派生、证据审阅与流式报告。研究者总数最多 6 人，派生最多 2 层。模式切换、协作规模和层级设置集中在左侧边栏，正文与输入区共享更宽的阅读空间。
- 联网搜索使用 DeepSeek 官方 Search 或 OpenAI Responses 原生 web_search，不再依赖第三方匿名搜索引擎。保留搜索开关与来源引用；模型生成的搜索摘要明确标识，不当作网页原文。
- TXT、Markdown、CSV、DOCX、文本 PDF 上传和中英文词法检索；只读取本人明确选择且处理完成的资料。暂不支持 OCR、扫描件、图片和 XLSX。
- 实验核验：选择论文与本地运行摘要，支持正文、独立附录和运行补充材料。结果页默认显示判断、关键差异与双侧数值，详细证据、图表和人工复核按需展开。核验记录可附到快速问答或深度研究，查证后由用户决定是否采纳修订建议。
- 会话、每轮来源、公开活动、状态与已报告 token 用量持久化；支持停止、编辑重试、历史搜索、重命名和 Markdown 导出。
- 不展示或持久保存模型的私密思考过程；失败与取消不会伪装成成功报告。

### 实验核验与问答协作

在实验核验页选主论文和运行摘要，可追加独立附录、配置或日志。系统先展示条件判断和结果数值，字段依据、图表以及人工复核可以逐项展开。自动目标模式从运行摘要识别模型和指标，论文的实验条件仍以论文来源为依据。解析器优先保留能明确定位的表格证据，模型补充陌生表格和缺失条件的候选，经原文和目标约束检查后保存。无法可靠定位的内容留待查证。

在问答输入框选择“资料与核验”，可以同时附上多条核验记录。两个问答模式共用 `ResearchRuntime`、模型设置、来源目录、工具权限与流式回答。深度研究在此基础上增加主管、研究者、审阅者和报告综合。`get_comparison`、`search_materials`、`read_evidence` 用于读取和查证已选材料，`propose_update` 生成需要用户确认的修订建议。研究者拥有只读工具，最终回答阶段可以生成建议。

`POST /api/research/ask/stream` 接受 `comparison_ids`，每轮保存附件版本以及公开来源与事件。工具活动使用 `tool` 和 `proposal` 事件。采纳建议通过 `POST /api/research/runs/{run_id}/proposals/{proposal_id}/apply`，请求可提供 `expected_revision`。核验本身的修改与建议状态在同一事务内提交。过期版本、已归档记录、越权文档和无效原文依据会被拒绝。

创建和更新核验可使用 `paper_document_ids`、`run_document_ids` 指定主文件之外的额外资料。依据包括文件 ID 和片段 ID，图表原页可选论文侧任意已关联 PDF。新增 `extra_conditions` 用于展示任务特有条件，覆盖说明与通用可比性判断共同显示。升级时按顺序执行 Alembic 新增迁移 `0014_comparison_materials`、`0015_research_attachments`，已有记录默认版本为 1。

运行与当前 SSE 请求绑定，离开页面或连接断开会取消；暂不支持进程崩溃后的自动续跑。用量来自上游已返回的 usage，不等同服务商账单。单次研究不再设置请求、搜索、工具调用次数或累计 token 配额，仍保留并发、协作规模、超时和取消。

研究、快速问答、资料整理与连接测试均不再附加固定输出 token 上限。问题与所选资料数量没有额外的 2 万字、30 份限制；续问读取本会话全部已完成消息，保留完整正文。模型自身的上下文窗口和服务商接口规则仍然适用，超出时返回对应错误。

深度研究开启联网后，先使用所选资料与已有证据，不再自动搜索。工具描述和角色指令要求只为关键的信息缺口搜索，通常以零到两次聚焦搜索解决一个具体任务，信息充分就停止；这是模型行为指引，不是搜索次数配额。同一轮中相同搜索词会合并并发请求、复用成功结果，失败后可重试；同一来源返回的新证据也会保留。

| 配置 | 默认值 | 用途 |
| --- | --- | --- |
| `RESEARCH_TIMEOUT_SECONDS` | `1000` | 一轮问答、研究或实验资料整理的总等待秒数；`0` 关闭 |
| `MODEL_REQUEST_TIMEOUT_SECONDS` | `0` | 单个模型或搜索请求的等待秒数；`0` 不另设超时，研究仍受总时限控制 |
| `RESEARCH_CONCURRENCY` | `3` | 同时执行的模型与搜索请求数；不改变研究者总数和派生层级 |
| `PROXY_READ_TIMEOUT` | `1200s` | Nginx 等待上游数据的间隔，长任务时应大于总等待时间 |

上传大小由后端 `MAX_UPLOAD_MB` 统一检查，默认 25 MB，反向代理不再额外固定为 26 MB。

资料检索和实验核验会对所选资料的全部文本片段排序，不再只考虑前 4000 段。送给模型的候选仍按相关性选择：问答默认 8 段，实验核验默认 12 段；全文结构较复杂时，可在核验页面搜索并查看原文后修订。

DeepSeek Search 按独立搜索请求计费，适用于 `deepseek-flash`；OpenAI 深度研究的独立搜索会额外调用一次模型，已纳入请求和 token 用量统计。快速问答的 OpenAI 搜索随同一次 Responses 调用执行。只有开启联网时才启用搜索；未接入官方搜索的提供方可关闭联网使用。

## 本地开发

需要 Python 3.12+、uv、Node.js 22 和本地 PostgreSQL。通过 shell 设置 `DATABASE_URL` 为开发库地址、`UPLOAD_DIR=data/uploads` 为本地上传目录，然后运行：

```bash
cd backend
uv sync --dev --frozen
uv run alembic upgrade head
uv run uvicorn app.main:app --reload
```

也可把本地配置写入根目录 `.env`，两条启动命令分别改为 `uv run --env-file ../.env alembic upgrade head` 和 `uv run --env-file ../.env uvicorn app.main:app --reload`。注意 Compose 的默认数据库主机 `postgres` 仅适用于容器网络。

直接运行后端时，随机密钥默认保存在 backend/data/local-secrets.json，可用 `LOCAL_SECRETS_FILE` 指定持久位置。另开终端启动前端：

```bash
cd frontend
npm ci
npm run dev
```

打开 http://localhost:5173；Vite 把 `/api` 代理到本机 8000 端口。模型 API key 在网页中配置，无需写入 `.env`。

## 测试与 CI

```bash
cd backend
uv sync --dev --frozen
uv run --frozen ruff check .
uv run --frozen pytest
uv run --frozen python ../scripts/check_structure.py
cd ../frontend
npm ci
npm test
npm run build
```

确定性测试使用 TestModel、FunctionModel 和 HTTP MockTransport，无需真实模型密钥。覆盖协作、无累计配额的多步调用、取消、失败、资源所有权、统一历史、旧核验迁移、密钥与重启、提供方目录、Models API 及 Responses 请求。

[GitHub Actions CI](.github/workflows/ci.yml) 在 push / pull request 时运行后端检查、测试与前端构建。后端 job 使用 PostgreSQL 17 独立空库验证旧版数据升级、降级和再次升级。本地设置 `TEST_POSTGRES_URL` 可执行同样的迁移测试；未设置时 PostgreSQL 专项测试跳过。该测试拒绝非空库，**不要指向业务数据库**。

设计、操作流程、验证结果和后续计划统一整理在 [项目报告](docs/研知Research_项目报告.doc)。

## 升级与生产配置

升级前备份数据库、uploads 卷及原 `.env`，并保留原 `ENCRYPTION_KEY`。实验核验通过 `0011_research_comparisons` 接入统一历史，通过 `0012_comparison_target` 为新记录保存论文目标和可比性判断。旧核验快照沿用原来的内容和复核状态。迁移设计与兼容说明见 [项目报告](docs/研知Research_项目报告.doc) 第2、3节。

显式环境密钥优先于自动文件。多进程首次启动使用文件锁及原子写入，共享同一组随机密钥；文件损坏时要求恢复，避免静默换钥。备份数据库时同时备份密钥文件或显式环境配置。

生产必须按 `.env.example` 的注释设置独立凭据，启用 `COOKIE_SECURE=true`，限制 `ALLOWED_ORIGINS` 和 Adminer 入口。私有模型端点默认禁用，确需访问时设置 `ALLOW_PRIVATE_API_ENDPOINTS=true`。

`docker compose down` 停止服务；**带 `-v` 会删除数据库和包含默认密钥的持久卷**。不要在已有部署中随意更换加密密钥。

## 代码结构与约定

```text
backend/app/domain/              领域规则、协作约束与配置值
backend/app/application/repo/    仓库端口
backend/app/application/uow/     事务端口
backend/app/application/service/ 用例编排
backend/app/infrastructure/      SQL、研究团队、文件处理与搜索
backend/app/api/                 HTTP / SSE 适配
backend/alembic/versions/        增量迁移
frontend/src/components/        研究和设置界面
frontend/src/lib/               API、流解析、表单及历史恢复
.agent/skills/                  项目指定的可复用技能
```

后续开发遵循 [AGENTS.md](AGENTS.md)，复用本地 DDD / Pydantic AI skill 与必要参考。领域层独立于 FastAPI、SQLModel、Pydantic AI。未经任务授权，不推送、部署或调用付费模型。

## 课程提交材料

`docs` 仅保留四份最终文件，报告已合并500词英文摘要和设计图：

- [项目报告（Word DOC）](docs/研知Research_项目报告.doc)
- [三人汇报讲稿（Word DOC）](docs/研知Research_汇报讲稿.doc)
- [27页课程汇报（PPTX）](docs/研知Research_课程汇报.pptx)
- [备用演示（MP4）](docs/研知Research_备用演示.mp4)
