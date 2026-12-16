# e2e-test3 实验交付包

本目录记录第三轮端到端核验实验，覆盖论文目标定位、实验条件判断、数值差值、图表对照、人工复核与归档。目录内保留脱敏后的结果、截图、公开论文、输入夹具和复跑脚本，不包含账户凭据、API Key、数据库、上传目录或本机绝对路径。

## 先看什么

1. `docs/experiment-report.md`：完整实验报告、七例结果、图表测试、失败与修复记录。
2. `docs/static-review-fixes.md`：复核发现的两个高优先级问题及修复验收。
3. `data/results.json`：M1–M7 的状态、耗时、论文值、运行值和条件等级。
4. `screenshots/`：真实页面过程截图。
5. `data/logs/offline-regression.txt`：40 项确定性回归结果。

核心结果：

| 检查 | 结果 |
| --- | --- |
| MambaOut 四个正向目标 | 0/4 → 4/4 |
| Top-5、错误表号等负例 | 均被拒绝 |
| 真实模型调用 | 7 次，每例一次 |
| HTTP 耗时 | 合计 68.124 秒 |
| Token | 输入 6,464，输出 1,692 |
| ToMe、ViT、MambaOut 离线回归 | 40/40 通过 |
| 后端完整回归 | 346 passed |
| 前端测试 | 39 passed |

## 目录结构

```text
e2e-test3/
├── README.md
├── MANIFEST.sha256
├── docs/
│   ├── experiment-report.md
│   └── static-review-fixes.md
├── data/
│   ├── results.json
│   ├── model-usage.json
│   ├── initial/
│   ├── reviewed/
│   ├── charts/
│   └── logs/
├── materials/
│   ├── SOURCES.md
│   ├── papers/
│   ├── summaries/
│   ├── charts/
│   └── logs/
├── screenshots/
└── repro/
    ├── serve.py
    ├── seed.py
    ├── run_browser.mjs
    ├── run_chart_review.mjs
    └── run_offline_regression.py
```

各目录职责：

| 路径 | 内容 |
| --- | --- |
| `docs/` | 实验结论、证据说明、修复记录和未覆盖项 |
| `data/initial/` | M1–M7 初始核验结果快照 |
| `data/reviewed/` | M1 人工复核并归档后的结果 |
| `data/charts/` | 原图并排、结构化重绘、冲突阻断等图表状态 |
| `data/logs/` | 离线定位与 40 项回归的原始文本输出 |
| `materials/papers/` | MambaOut、ToMe、ViT 三篇公开论文 |
| `materials/summaries/` | M1–M5 使用的运行摘要 |
| `materials/charts/` | CSV、运行图片和结构扰动输入 |
| `materials/logs/` | 310 行训练日志夹具 |
| `screenshots/` | 24 张真实页面截图，账户区域已遮罩 |
| `repro/` | 隔离服务、种子数据、浏览器与离线回归脚本 |

## 快速启动

### 1. 只跑确定性回归

这是最快且不需要模型凭据的启动方式。先确保仓库后端依赖已安装，并在仓库根目录运行：

```powershell
python testplace/e2e-test3/repro/run_offline_regression.py
```

脚本会自动从仓库根目录加载 `backend/`，论文和夹具均从本目录的 `materials/` 读取。正常输出以 `总计失败项：0` 结束。

如果后端使用仓库虚拟环境：

```powershell
backend\.venv\Scripts\python.exe testplace/e2e-test3/repro/run_offline_regression.py
```

### 2. 启动真实页面复跑

浏览器复跑会调用外部模型，需要自行提供测试端点和凭据。先构建前端，并确保当前 Node 环境可以导入 `playwright`。如果 Playwright 位于自定义模块目录，用 `E2E_PLAYWRIGHT_MODULE` 指定该目录。

设置模型环境变量：

```powershell
$env:E2E_MODEL_BASE_URL = "https://your-test-endpoint/v1"
$env:E2E_MODEL_NAME = "your-test-model"
$env:E2E_MODEL_API_KEY = "your-test-key"
$env:E2E_PROVIDER_LABEL = "E2E Test Model"
$env:E2E_PROVIDER_TYPE = "deepseek"
```

启动隔离服务：

```powershell
python testplace/e2e-test3/repro/serve.py
```

默认地址为 `http://127.0.0.1:8765`。端口可设置 `E2E_PORT`。运行时数据库、会话和上传文件写入本目录的 `.runtime/`，不会写回仓库业务数据库。

在第二个终端创建隔离账户和模型预设：

```powershell
python testplace/e2e-test3/repro/seed.py
```

生成 M1–M7：

```powershell
node testplace/e2e-test3/repro/run_browser.mjs
```

生成图表原图、CSV、训练日志和人工复核流程：

```powershell
node testplace/e2e-test3/repro/run_chart_review.mjs --part=images,series,log
node testplace/e2e-test3/repro/run_chart_review.mjs --part=review
```

复跑结果默认写入 `.runtime/output/`，不会覆盖本目录中已经整理的证据快照。需要独立重跑时，可设置不同的 `E2E_RUNTIME_DIR` 和 `E2E_OUTPUT_DIR`。

注意：`review` 会归档 M1 并使其变为只读。完整流程应先运行 `series` 和 `log`，最后运行 `review`。

## 常用环境变量

| 变量 | 作用 |
| --- | --- |
| `E2E_MODEL_BASE_URL` | 外部模型兼容端点 |
| `E2E_MODEL_NAME` | 模型名 |
| `E2E_MODEL_API_KEY` | 测试凭据，仅运行时读取 |
| `E2E_PROVIDER_TYPE` | 模型提供方类型，默认 `deepseek` |
| `E2E_PROVIDER_LABEL` | 页面中的模型预设名称 |
| `E2E_PORT` | 隔离服务端口，默认 `8765` |
| `E2E_RUNTIME_DIR` | 临时数据库、会话和上传目录 |
| `E2E_OUTPUT_DIR` | 浏览器复跑输出目录 |
| `E2E_SERVER_LOG` | 服务日志文件，用于汇总模型用量 |
| `E2E_PLAYWRIGHT_MODULE` | 自定义 Playwright 模块目录 |
| `E2E_CHROMIUM_EXECUTABLE` | 自定义 Chromium 可执行文件 |
| `E2E_REPO_ROOT` | 非标准目录布局下的仓库根目录 |

## 数据与隐私

- 不包含密码、API Key、会话 Token、SQLite/PostgreSQL 数据、上传文件或服务器运行日志。
- 不包含本机绝对路径、用户目录、全局 Node 安装路径或固定 Playwright 浏览器路径。
- JSON 中已移除账户、文档、提供方等运行时编号，以及随机图片存储文件名。
- 截图中的隔离账户区域已统一遮罩。
- `materials/` 只包含公开论文和本次测试所需的输入夹具。

## 结果边界

- `comparable` 与 `questionable` 只有确定性夹具，没有真实页面案例。
- 系统尚未从论文正文提取 MambaOut §4.2 的训练与验证依据。
- 图表阅读模式和差值图尚未改版。
- 至少 3 名真实用户的外部可用性测试尚未开展。
- 已归档 M1 保存的是“缺点留空”的异常图表，Tiny 的运行值为 `null`。该记录用于验证异常处理，不应作为完整演示图。
