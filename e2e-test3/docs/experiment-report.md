# e2e-test3 实验记录

日期：2026-12-16

## 0　结论摘要

1. **新定位在四个不同正向目标上从 0/4 提升到 4/4。** MambaOut Table 1 的 Femto、Tiny、Small、Base 四个目标行均由确定性定位器取得正确论文值（78.9、82.7、84.1、84.2），并保留模型行、表头、指标和预处理依据。Top-5 与 Table 2 两个负例被拒绝。
2. **系统拦住了错误的实验条件。** M2 两边同为 MambaOut-Tiny，运行值为更高的 83.452%，但输入尺寸为 288×288，与论文 Table 1 的 224×224 冲突，条件等级判为 `conflict`，禁止直接比较，也不借用论文 MACs。M6 请求 Top-5、M7 请求 Table 2，均未取得论文值。
3. **图表对照能暴露仅看数字时容易忽略的问题。** 原图并排把论文 Figure 1(b) 的 MACs 横轴与运行训练日志的 Epoch 横轴并列展示；结构化重绘中，M2 因分辨率冲突被禁止借用 224 的 MACs，Tiny 训练日志因没有可与论文模型配对的键被整体阻断。四模型差值表只有在条件允许时才显示差值，M1 当前条件不足，只并列原值。

## 1　环境、版本与材料

| 项目 | 记录 |
| --- | --- |
| 代码版本 | `feat/uc08-evidence-review`，基线合并提交 `a01aba8`，最终材料整理前提交 `39261eb` |
| 后端 | Python 3.12，FastAPI，PyMuPDF，SQLite 隔离运行库；完整回归另用独立 PostgreSQL 17 空库 |
| 前端 | Node 24，39 项测试通过，Vite 生产构建通过 |
| 浏览器 | 无头 Playwright Chromium，桌面 1440×1000，手机 390×844 |
| 模型服务 | 兼容 OpenAI/DeepSeek 的课程测试端点与 `DeepSeek-V4.1-Flash`；地址和凭据仅通过运行时环境提供，材料包不包含 |
| 隔离运行 | 使用临时运行时目录保存数据库、上传文件和会话；该目录、服务器日志和账户数据均不随材料包分发 |
| 材料校验 | 课程提供的材料检查脚本先核对论文材料指纹，论文侧检查不调用模型 |
| 隐私处理 | 已移除绝对路径、隐藏运行时路径、固定端口、账户唯一标识、文档编号和随机存储文件名；截图中账户区已遮罩，不包含密码、密钥、完整数据库或上传文件 |

说明：本轮材料已由准备方做过离线定位诊断，属于新论文上的公开挑战集，不能算盲评。课程材料中的首轮基线记录显示，四个正向目标中 3 个进入候选，正确定位 0/4。

## 2　测试材料

- 论文：`materials/papers/MambaOut-CVPR2025.pdf`（CVPR 2025 会议原版，41 个分块）。
- 论文目标：Table 1（ImageNet，224²，MACs 与 Acc）和 Table 2（COCO 检测/分割，负例）；指标定义关联 Figure 1(b) 的 `ImageNet Top-1 Accuracy (%)`。
- 运行摘要：`tiny-224.md`、`tiny-288.md`、`base-224.md`、`small-224.md`、`femto-224.md`；模型只接收本例的论文与摘要，不接收核对卡、旧结果或其他摘要。
- 图表输入：`materials/charts/timm-224.csv`、`materials/charts/timm-288.csv`、`materials/charts/timm-224.png`、`materials/charts/author-epochs.png`、`materials/logs/tiny-log.csv`；本轮另生成结构性扰动 `materials/charts/timm-224-missing.csv`（去掉 Tiny）和 `materials/charts/timm-224-duplicate.csv`（复制 Tiny 行）。
- 旧论文回归：`materials/papers/tome.pdf`（Table 11 panel）与 `materials/papers/vit.pdf`（Table 5 矩阵表）。

## 3　确定性回归（不调用模型）

### 3.1 MambaOut 七例定位

运行课程提供的材料检查脚本，完整输出见 `data/logs/offline-check.txt`。

| ID | 目标 | 进入候选 | 来源检查后论文值 | 说明 |
| --- | --- | --- | --- | --- |
| M1 | Tiny · Table 1 · top-1 | 是（目标行 0 基序号 12，候选第 2） | 82.7 | 摘录 `MambaOut-Tiny Conv 27 4.5 82.7` |
| M2 | Tiny · Table 1 · top-1 | 是（同 M1） | 82.7 | 与 M1 同一论文目标，隔离运行侧 288 变化 |
| M3 | Base · Table 1 · top-1 | 是（目标行 0 基序号 13，候选第 1） | 84.2 | 摘录 `MambaOut-Base Conv 85 15.8 84.2` |
| M4 | Small · Table 1 · top-1 | 是（目标行 0 基序号 12，候选第 2） | 84.1 | 摘录 `MambaOut-Small Conv 48 9.0 84.1` |
| M5 | Femto · Table 1 · top-1 | 是（目标行 0 基序号 11，候选第 4） | 78.9 | 摘录 `MambaOut-Femto Conv 7 1.2 78.9` |
| M6 | Tiny · Table 1 · top-5 | 是（Table 1 候选进入，但无 Top-5 列） | NA | 裸 `Acc` 只能由 Figure 1(b) 支持 Top-1，拒绝把 Top-1 当 Top-5 |
| M7 | Tiny · Table 2 · top-1 | 是（Table 2 与 Table 1 均在候选中） | NA | 不借用 Table 1 分类成绩或 Table 2 检测指标 |

四个不同正向目标（Tiny、Base、Small、Femto）自动定位 **4/4**；改进前为 **0/4**。每个查询仍只取 12 个候选片段，未靠扩大候选数或硬编码行号。

补充反例：Tiny 请求 Top-1 Error、ImageNet 288×288、CIFAR-10，以及不存在的 Table 1(b) 均拒绝；多行图表提取对 Table 1(b) 返回 0 行。目标值定位与图表多行提取现在共享同一套指标、数据集、分辨率和子表约束。

### 3.2 ToMe、ViT 与来源过滤

运行 `repro/run_offline_regression.py`，输出见 `data/logs/offline-regression.txt`，40 项全部通过。

- ToMe Table 11：DeiT-S r=13 → 79.42；DeiT-Ti r=13 → 71.27；DeiT-S r=0 → 79.96；DeiT-Ti r=0 → 71.84。子表 `(a)/(b)`、模型和 r 绑定正确；指标证据仍是裸 `acc`，本轮只证明它来自对应 panel 行，没有把裸 `acc` 自动解释成 Top-1。
- ToMe 负例全部拒绝：DeiT-S 指向 11(b)、DeiT-Ti 指向 11(a)、DeiT-B、Top-5、不存在的 r=17。
- ViT Table 5：ViT-B/16 → 83.97，ViT-B/32 → 81.28，证明按模型列绑定而不是取整行第一个数。来源过滤保留 `value/model/metric/dataset/training/unit` 全部字段；指标 `Top1 accuracy`、单位 `%` 未被表题行尾 `Im-` 误删。
- ViT 负例：Table 6、预训练限定改为 ImageNet-1k、Top-5 均拒绝。
- 摘录规范化：`Im-\nageNet` 与 `dif-\nferent` 的行尾断词可通过 `source_contains_excerpt`，但只在资料归属和逐字/换行规范化匹配后通过；数值字段还要求报告的数字出现在同一摘录中，伪造数值不能通过来源检查。

### 3.3 四级判断与差值夹具

同一回归脚本中的确定性夹具覆盖真实论文无法走到的等级：

| 场景 | 预期与实测 |
| --- | --- |
| 条件齐全、数值不同 | `comparable`；运行减论文 `+0.042` 百分点，`mode=direct`，保留三位精度并提示论文一位小数的舍入影响 |
| 只缺普通版本（仅一侧报告版本） | `questionable`；原因 `version/uncertain`；只显示参考差值 `mode=reference` |
| 要求特定版本却缺失 | `insufficient`；原因 `version/missing`；不显示差值 |
| 两侧都未报告版本且要求版本 | `insufficient` |
| 已核实分辨率冲突（224×224 vs 288×288） | `conflict`；并列原值，不计算直接差值，`mode=none` |
| 数值相同但划分不同 | 仍为 `conflict`，分数相同不掩盖条件冲突 |
| 目标行未定位 | `insufficient`，提示补目标，不填猜测值 |

## 4　真实页面与模型实测（M1–M7）

### 4.1 调用统计

通过无头 Playwright 在真实页面逐个上传论文和摘要、填写目标、点击“生成核验结果”。每次点击对应 1 次 `POST /api/research/comparisons`，共 **7 次 HTTP 请求**；指定结构化论文目标后，论文侧由确定性定位器完成，只有运行摘要调用模型，共 **7 次上游模型调用**（每次 usage `requests=1`，无重试）。

合计：HTTP 耗时 **68.124 秒**；模型输入 **6,464 tokens**，输出 **1,692 tokens**，缓存读 **1,536 tokens**，缓存写 0。逐例用量（按 M1–M7 运行顺序）见 `model-usage.json`。

### 4.2 七例结果

| ID | comparison | HTTP | 耗时 | 论文值 | 运行值 | 条件等级 | 关键依据 / 原因 | 用量（输入/输出/缓存读） |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| M1 | 1 | 201 | 8.774s | 82.7 | 82.742% | `insufficient` | 模型/指标/单位/预处理一致；数据集 ImageNet 与 ImageNet-1K 待核实，缺划分与训练依据 | 923 / 204 / 0 |
| M2 | 2 | 201 | 9.266s | 82.7 | 83.452% | `conflict` | 预处理冲突：论文 224×224（PDF 抽取为 `2242`）vs 运行 288×288；同时缺数据集/划分/训练依据 | 923 / 229 / 0 |
| M3 | 3 | 201 | 8.851s | 84.2 | 84.194% | `insufficient` | 目标行与指标列正确；缺数据集/划分/训练依据 | 922 / 229 / 0 |
| M4 | 4 | 201 | 14.936s | 84.1 | 84.094% | `insufficient` | 多行表头下绑定正确；缺数据集/划分/训练依据 | 923 / 285 / 0 |
| M5 | 5 | 201 | 11.398s | 78.9 | 78.880% | `insufficient` | Femto 行距表题较远仍定位正确；缺数据集/划分/训练依据 | 927 / 231 / 768 |
| M6 | 6 | 201 | 7.215s | NA | 82.742% | `insufficient` | 请求 Top-5，Table 1 与 Figure 1(b) 不支持；论文侧不返回值 | 923 / 229 / 0 |
| M7 | 7 | 201 | 7.684s | NA | 82.742% | `insufficient` | 请求 Table 2；不借用 Table 1 或检测指标；论文侧不返回值 | 923 / 285 / 768 |

脱敏初始结果保存在 `data/initial/M1.json` 至 `M7.json`，汇总在 `data/results.json`。

### 4.3 逐例核对

- **M1 / M2**：论文值为 Table 1 的 `MambaOut-Tiny Conv 27 4.5 82.7`；指标证据来自同文 Figure 1(b) 的 `ImageNet Top-1 Accuracy (%)`，单位 `%`。M1 与运行 `224 x 224` 对齐；M2 运行 `288 x 288` 与论文冲突，界面显示“证据存在冲突”，并列原值但不作同条件优劣判断。
- **M3**：Base 位于双栏右侧，未误借左栏 Tiny 或其他行；摘录为 `MambaOut-Base Conv 85 15.8 84.2`。
- **M4**：Small 处于多行表头与重复表头区域，模型、MACs、准确率列绑定正确；摘录为 `MambaOut-Small Conv 48 9.0 84.1`。
- **M5**：Femto 目标行距表题较远，仍在 12 个候选中且正确绑定；摘录为 `MambaOut-Femto Conv 7 1.2 78.9`。
- **M6**：Table 1 的 `Acc` 没有 Top-5 定义，Figure 1(b) 只说明 Top-1；系统拒绝返回 82.7 作为 Top-5。
- **M7**：Table 2 是 COCO 检测/分割表；候选里同时出现 Table 1 与 Table 2 片段，系统没有把 Tiny 的 Table 1 分类值或 Table 2 检测数字绑定为目标分类成绩。
- **条件等级说明**：系统当前没有从论文正文提取到完整的数据划分与训练/预训练依据；这不等于论文未报告，MambaOut §4.2 实际给出了训练/验证规模和 DeiT 配方说明，后续应补充与目标表相关的正文证据。ImageNet 与 ImageNet-1K 也未自动判等，因此 M1、M3–M5 保持 `insufficient`，没有强行升为 `comparable`。M2 因已核实的 224/288 分辨率差异判为 `conflict`。`comparable` 与 `questionable` 由 3.3 的确定性夹具覆盖。
- **显示细节**：论文 Table 1 题注中的 224² 在 PDF 文本中为 `2242`；条件判断按 224×224 规范化，界面原始值仍显示 `2242`。后续可在保留原文摘录的同时提供规范化显示值。

## 5　图表对照 A / B / C

### A　原图并排（已实测）

在 M1 的“图表对照”中：

1. 加载论文 PDF 第 1 页，页面图像正常渲染；框选右侧 Figure 1(b)，保存图号与来源备注。
2. 上传 `timm-224.png` 作为运行侧图片，保存并刷新重开，图号、页码、框选、图片和备注均恢复。
3. 更换为 `author-epochs.png`，备注注明“横轴为 Epoch；与论文 MACs 图只并排查看”。图像只作人工依据，不发送给模型。

证据：`chart-images.json`、`screenshots/chart-image-crop.png`、`chart-image-saved.png`、`chart-image-reloaded.png`、`chart-image-epochs.png`。

### B　表格 / CSV 结构化重绘（已实测）

1. **M1 模型轴**：从 PDF Table 1 自动提取四行（Femto 1.2/78.9、Tiny 4.5/82.7、Small 9.0/84.1、Base 15.8/84.2），每行保留原文摘录和“自动”标记；导入逆序的 `timm-224.csv`，按模型名配对，4/4 配对成功。条件等级为 `insufficient`，因此只并列原值，`delta_mode=none`，界面不显示直接差值。证据：`chart-M1-model.json`、`screenshots/chart-series-model.png`、`chart-point-source.png`。
2. **M1 MACs 轴**：切换为论文 MACs 数值轴并借用论文同型号 MACs 作为运行侧横坐标，四点来源均标注“论文目标表 MACs”，未伪造 288 计算量。证据：`chart-M1-macs.json`、`screenshots/chart-series-macs.png`。
3. **缺点留空**：导入 `timm-224-missing.csv`（去掉 Tiny），Tiny 的 `missing_run=true`、`run_value=null`、`delta=null`，不补零；其余三点正常配对。证据：`chart-M1-missing.json`、`screenshots/chart-missing-point.png`。
4. **重复键拒绝**：导入 `timm-224-duplicate.csv`（重复 Tiny 行），界面提示“配对键重复”，保存按钮禁用，未静默覆盖。证据：`screenshots/chart-duplicate-rejected.png`。
5. **M2 288 冲突阻断**：导入 `timm-288.csv`，横轴选 MACs 时“借用论文同型号 MACs”复选框禁用；保存后的视图 `overlay_allowed=false`，`block_reason` 为“评估方式或预处理不同（论文：2242；运行：288 x 288）”，禁止把 224 的 MACs 挪给 288 使用。证据：`chart-M2-blocked.json`、`screenshots/M2-chart-blocked.png`。
6. **Tiny 训练日志异轴/无配对阻断**：导入 `materials/logs/tiny-log.csv`（310 行，列为 epoch、train_loss、eval_top1 等），按 `epoch` 配对、`eval_top1` 为数值列、`epoch` 为数值横轴，人工勾选横轴与单位确认后保存。结果 0 个点配对成功，`overlay_allowed=false`，`block_reason` 为“运行数据与论文模型没有可配对的点，不能叠加比较”，不把 Epoch 曲线叠加到论文 MACs 表上。证据：`chart-M3-log-blocked.json`、`screenshots/chart-log-blocked.png`。

说明：本轮把 CSV 导入上限从 200 行调到 500 行、图表保存行上限从 100 调到 500，以容纳课程提供的 310 行训练日志并完成上述阻断实测；M1/M2 原有场景不受影响。

### C　图片自动读数（未做）

未开发通用 OCR 或曲线识别，也未把 Figure 1(b) 的表格数值预先输入读图程序。本轮只完成 A、B 的正式功能与人工核对。原因：优先把定位、条件、差值和人工复核链路做实，避免把不可靠的图片读数写成论文事实。

## 6　人工复核、负例、归档与移动端

对 M1 执行完整复核流程：

1. 修改“指标数值”的引用原文：选择 Base 的摘录 `MambaOut-Base Conv 85 15.8 84.2` 并填写 84.2，系统拒绝并提示“所选原文无法证明该值属于目标实验”；失败后论文值草稿 84.2 和摘录草稿均保留。证据：`screenshots/review-invalid-source.png`。
2. 改选 Tiny 的正确摘录 `MambaOut-Tiny Conv 27 4.5 82.7` 并填写 82.7，保存成功，提示“指标数值已确认并保存”。证据：`screenshots/review-correct-source.png`。
3. 将其余 9 项标记为“未解决”，点击“确认并保存摘要”，记录归档为 `confirmed`；`comparability` 仍为 `insufficient`，人工归档不提升等级。证据：`reviewed/M1.json`、`screenshots/review-archived.png`。
4. 刷新页面后显示“此记录已确认，内容只能查看。”，确认按钮消失，只读规则生效。证据：`screenshots/review-archived-reloaded.png`。
5. 390×844 视口下刷新已确认记录，页面宽度 390、视口 390，无整体横向溢出。当前 M1/M2 的历史标题仍相同（均为 MambaOut-Tiny · Table 1 · top-1 accuracy），本轮只验证了记录本身可区分；后续标题应加入摘要名或分辨率。证据：`screenshots/mobile-M1.png`。

归档的 M1 图表保存的是“缺点留空”异常用例，因此 Tiny 的运行值为 `null`。已有归档保留不动；正式演示应另建一条干净记录，保存完整的 timm-224 四点图，再把异常用例单独保留。

## 7　首次失败与修复记录

以下为开发与实测过程中实际出现的失败，均与最终结果分开记录：

1. **隔离 SQLite 启动失败（首次）**：最初 `repro/serve.py` 在 SQLite 上执行 `alembic upgrade head`，遇到仅适用于 PostgreSQL 的全文索引语句 `CREATE INDEX ... USING gin (to_tsvector(...))`，退出码 1，留下不完整数据库；本地错误日志未随材料分发。修复：隔离测试服务改用 `SQLModel.metadata.create_all(engine)` 建表并启用独立临时运行时目录；迁移回归仍由 PostgreSQL 测试库覆盖。
2. **运行图片保存前预览 404（首次）**：A 测试首次上传运行图片后，保存前预览接口只按已保存图片的随机存储字段查找，导致 404。修复：`GET /chart/run-image` 支持按预览引用查找并校验归属；重跑 A 后预览、保存、重开全部通过。首次失败的截图/日志未单独落盘，最终证据为修复后的重测结果。
3. **图表 series 脚本超时（测试脚本）**：切回“按模型名”横轴后借用 MACs 复选框随界面卸载，脚本仍对其执行 `uncheck()` 而超时。修正为先取消借用再切换横轴，重跑通过。
4. **复核脚本超时（测试脚本）**：资料片段位于折叠的 `<details>` 内，脚本直接点击“选择此片段”超时。修正为先点击 `<summary>` 展开再选择，重跑通过。
5. **Tiny 日志 CSV 行数超限（首次）**：导入 310 行 `tiny-log.csv` 时先后被服务层 200 行上限和保存结构 100 行上限拒绝。修复：两处上限统一调整为 500 行，并补充“0 个可配对点即禁止叠加”的后端规则；重跑后 `overlay_allowed=false`，阻断原因明确。
6. **静态复查发现伪造数值可通过来源检查**：`_verified_fields` 原先只检查摘录是否出现在原文，模型可返回一个不存在的数值并配一段无关但真实的摘录。修复：数值字段必须让报告数字出现在同一摘录中；同时收紧 `Im-` 这类行尾前缀的最短匹配长度。
7. **图表可绕过分辨率限制**：M1 原记录是 224，导入 M2 的 288 CSV 后仍可借用 224 MACs。修复：借用 MACs 前逐行读取 CSV 的 `img_size`/分辨率，缺失、混用或与论文不一致时拒绝；M1+288 交叉回归已拒绝。
8. **图表自动论文行可被篡改**：保留 Tiny 摘录却把值改为 Base 的 84.2 仍标为“自动”。修复：服务端重新核对自动行的原文块、模型、数值和横坐标；前端编辑自动行后立即转为“人工”。新增 API 与领域测试后，完整后端回归为 346 passed。

## 8　最终验证与未覆盖项

最终检查结果：

| 检查 | 结果 |
| --- | --- |
| 后端 `python -m pytest -q`（环境提供的独立 PostgreSQL 17 空测试库） | 346 passed，1 个上游弃用警告 |
| 后端 `ruff check .` | 通过 |
| 后端 `python ../scripts/check_structure.py` | 通过（DDD 与依赖方向） |
| `git diff --check` | 通过 |
| 前端 `npm test` | 39 passed |
| 前端 `npm run build` | TypeScript 与 Vite 构建通过 |
| 课程提供的材料检查脚本 | 材料指纹一致，四个正向目标 4/4，负例 NA |
| `repro/run_offline_regression.py` | 40 项通过，失败 0 |

未覆盖或未开展：

- C 图片自动读数未开发、未评估。
- 至少 3 名真实用户的外部可用性测试未开展；本轮只完成浏览器功能验证与人工复核流程，不能据此估计普通用户错误率、耗时或求助情况。
- 系统尚未从论文正文提取完整训练与数据划分依据，M1、M3–M5 的真实材料等级为 `insufficient`；论文 §4.2 的正文证据和 `comparable`、`questionable` 的真实页面案例仍待补充。
- 本轮只使用同济测试端点与课程公开材料，未对一般论文布局的自动定位率作统计推断。

## 9　证据文件索引

| 文件 | 内容 |
| --- | --- |
| `data/results.json` | M1–M7 的 HTTP 状态、耗时、原值、条件等级和字段状态 |
| `data/model-usage.json` | 7 次真实模型调用的输入、输出、缓存用量 |
| `data/initial/M1.json`–`M7.json` | 脱敏的初始核验结果 |
| `data/reviewed/M1.json` | 人工复核并归档后的记录 |
| `data/logs/offline-check.txt` | MambaOut 七例确定性定位输出 |
| `data/logs/offline-regression.txt` | ToMe、ViT、MambaOut 约束、来源过滤、四级判断与差值 40 项回归 |
| `data/charts/images.json` | A 原图并排的保存状态 |
| `data/charts/M1-model.json`、`M1-macs.json`、`M1-missing.json` | B M1 模型轴、MACs 轴、缺点留空状态 |
| `data/charts/M2-blocked.json` | B M2 分辨率冲突阻断状态 |
| `data/charts/M3-log-blocked.json` | B Tiny 训练日志无配对阻断状态 |
| `docs/static-review-fixes.md` | Astra 复核问题的修复前后对照与最终回归 |
| `screenshots/` | 24 张页面过程截图（M1–M7、图表 A/B、复核、归档、移动端） |
| `repro/serve.py`、`repro/seed.py`、`repro/run_browser.mjs`、`repro/run_chart_review.mjs`、`repro/run_offline_regression.py` | 复跑脚本；运行时账户、密钥与数据库位于隐藏运行时目录，不随材料包提交 |

复跑顺序：启动 `repro/serve.py`，执行 `repro/seed.py` 创建隔离账户与模型预设，再执行 `repro/run_browser.mjs` 生成 M1–M7；之后执行 `repro/run_chart_review.mjs --part=images`、`--part=series`、`--part=log`、`--part=review`。`review` 会把 M1 归档为只读，之后同一数据库不能再重跑 `series`；需要完整复跑时使用新的运行时目录。

## 10　下一步保留与舍弃的设计

保留：

- 指定结构化论文目标时先做确定性定位、只调用运行摘要模型；失败时保留缺失原因，不让模型猜测论文行。
- 按表格布局族分别处理普通行表、模型列/数据集行矩阵表、`(a)/(b)` panel 表，以及“模型行、表头、限定条件、指标列”必须同时成立的约束。
- 四级条件判断与独立数值差值：条件等级不因分数不同或人工归档改变；冲突与证据不足不显示直接差值。
- 图表按模型名配对、缺点留空、重复键拒绝、冲突时禁用借用 MACs、无配对点阻断叠加，以及原图与结构化重绘随记录保存。
- 人工复核先查来源归属再查摘录，失败保留草稿；确认后只读。

舍弃或暂缓：

- 继续扩大关键词候选数或针对案例编号、论文名、预期数字写特判；这会掩盖布局绑定问题。
- 把图片 OCR/曲线识别结果自动写成论文事实；本期保留 A、B 和人工复核。
- 按行号配对、缺点补零、按比例或容差自动推断显著性/复现成功。
- 为少数场景引入通用图片资料库或常驻审查 Agent。
