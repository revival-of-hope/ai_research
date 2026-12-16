# 架构、接口与数据升级

## 统一研究工作台

问答、深度研究和实验核验共用资料库、模型预设和会话历史。问答仍由一次 Responses 调用完成；深度研究继续执行计划、研究、审阅和报告流程；实验核验保留独立的复核界面与领域规则，但作为研究工作台内的一类任务管理。

`domain` 只包含规则和值对象；`application/service` 编排用例；仓库负责查询和持久化；Unit of Work 管理提交、回滚和会话生命周期；`infrastructure` 实现 SQL、文件和模型适配；`api` 处理 HTTP 和 SSE。领域及应用层不导入 FastAPI、SQLModel 或 Pydantic AI。

研究与实验核验通过 `infrastructure/repo/resources.py` 共用模型预设解析、密钥解密、地址校验和已选资料所有权检查。核验调用模型期间不持有数据库事务，返回后重新验证资料和模型归属，再原子保存会话与核验结果。

## HTTP 契约

以下路径均以 `/api` 为前缀，除健康检查和登录注册外均需要登录。精确请求结构以应用的 `/api/docs` 为准。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /research/conversations` | 统一历史，包含 `kind` 和 `comparison_id` |
| `GET /research/conversations/{id}` | 问答消息 |
| `GET /research/conversations/{id}/runs` | 研究执行记录 |
| `PATCH /research/conversations/{id}` | 重命名研究或核验历史 |
| `DELETE /research/conversations/{id}` | 删除历史及关联消息、执行记录或核验结果，保留资料 |
| `POST /research/ask/stream` | 快速问答或深度研究，SSE 返回 |
| `GET /research/comparisons` | 已保存的实验核验 |
| `POST /research/comparisons` | 用 `paper_document_id`、`run_document_id`、`provider_id`、`metric` 及可选 `target` 创建核验 |
| `GET /research/comparisons/{id}` | 核验字段、原文、复核状态、目标和整体判断 |
| `GET /research/comparisons/{id}/evidence/{side}/{key}` | 查看对应原文，`side` 为 `paper` 或 `run` |
| `GET /research/comparisons/{id}/source-chunks/{side}?q=...` | 在本次所选资料中查找引用，最多返回 12 个片段 |
| `PATCH /research/comparisons/{id}` | 保存逐项修改，或用 `confirm: true` 最终确认 |
| `GET/POST /documents` | 共用资料列表和上传 |
| `GET /documents/search` | 资料搜索 |
| `DELETE /documents/{id}` | 删除本人资料 |

实验核验返回 `conversation_id`。统一历史通过该关联计算 `kind="comparison"`、`comparison_id`，普通研究为 `kind="research"`；数据库不重复保存任务类型。重命名返回同样的元数据。核验会话不能直接传给问答接口；继续讨论会新建研究会话并复用所选资料。

`/api/comparisons` 及其子路径保留为旧客户端兼容入口，调用相同处理器，不在 OpenAPI 中重复展示。前端使用 `/research/comparisons`；旧 `/comparison` 页面会跳转到新入口。可用 `?comparison={id}` 打开核验，或 `?conversation={id}` 打开问答。

SSE 保留 `meta`、计划和活动事件、正文增量、来源、用量、`done` 与 `error`。完成后停止读取尾流；失败或取消不能保存为成功回答。事件中不展示或持久保存模型私密思考。

## 调用统计与运行边界

已移除单次研究的 `requests`、`searches`、`tool_calls`、`total_tokens` 配额配置与拒绝逻辑，同时显式将 Pydantic AI `UsageLimits` 的累计限制设为 `None`，防止默认 50 次请求上限继续生效。调用次数和已返回的 token 用量仍记录在原有 usage 结构中。

数据库模型及历史迁移没有限额专用列，因此没有为了“清理限额”删除账户、消息、资料或用量字段，也不改写旧 usage JSON。保留协作人数、派生深度、并发、单请求超时和研究总超时；快速问答仍是一次模型调用。上游自己的额度、上下文长度和单次输出限制仍然适用。

## 数据迁移

升级前备份数据库、上传目录及原加密密钥，执行：

```bash
cd backend
uv run --frozen alembic upgrade head
```

`0011_research_comparisons` 为旧快照补入统一历史。执行 `0012_comparison_target` 后，新核验在同一快照保存 `target` 和 `comparability`；`0013_comparison_chart` 增加可选 `chart` 快照。旧九项与十项快照中的新增列为空，读取原记录时仍使用当时保存的字段、摘录和复核状态。

新核验与对应会话在同一事务创建，保存失败则一起回滚。修改核验时使用行锁，并更新会话活跃时间。删除统一历史先删除关联核验，再删除会话，避免外键冲突。资料不会随会话删除。

降级到 `0010` 仅移除关联列、约束和索引，保留核验数据及已创建的会话标题，避免删除用户重命名内容；再次升级会重新创建关联历史，旧的空会话可能仍在列表中。需要回退时应先备份，并在测试副本验证，不以降级替代备份恢复。

## 实验核验的证据边界

核验共用 120 秒时限。指定结构化论文目标时，先由确定性定位器在论文候选片段内核实目标值，再只调用运行摘要提取器，模型调用从两次降为一次；论文定位失败时保留缺失原因，不把模型猜测当成目标行。没有结构化目标时保留论文与运行两侧的正常抽取路径。模型返回空内容时允许在剩余时限内重试一次；已有输出却无法核实引用时不重试。模型只接收已选资料的候选片段，没有联网和执行代码工具。每份最多 12 个片段，每个最多 3000 字符。

内部比较键仍为 `dataset`、`version`、`split`、`model`、`training`、`preprocessing`、`metric`、`value`、`unit`、`seed`，字段状态为 `aligned`、`mismatch`、`unknown`。后端统一生成 `comparability`，其中 `status` 为 `conflict`、`insufficient`、`questionable` 或 `comparable`，`reasons` 提供字段、类型和说明。明确冲突优先，仍返回缺项；核心条件一致但版本、随机种子等适用次要信息未确认时为 `questionable`。数值比较独立计算：运行侧减论文侧，百分数用百分点，保留原显示精度，论文只有一位小数时提示舍入影响；冲突和证据不足时不显示直接差值。

训练条件按预训练来源比较，忽略被否定的预训练描述；裁剪方式和输入分辨率必须在两侧具有同一组可比属性。模型名按大小写和有依据的简称规范化，缺少 patch size、宽度后缀、权重或训练配方时保留待核实，不因写法差异直接判冲突。指标简称、数据集和划分的规范化都在领域规则内完成。旧九项记录仍可读取，不凭缺失的训练条件宣称所有实验条件一致。

可选 `target` 包含 `model`、`table`、`qualifier`，适用于论文侧。目标检索在既有片段预算内优先保留目标行、表头、表题和分组。结构化定位返回有原文依据的字段，无法区分多行或绑定指标列时保留待复核。只填写 `metric` 时使用原关键词检索。

结构化定位覆盖模型位于行首的普通结果表、模型后带类型文本、多行/重复表头、模型位于列头且数据集位于行首的矩阵表，以及 PDF 显式保留 `(a)/(b)` 并排 panel 的表题表。只有目标模型、表号或子表、行参数、指标列和表题分组能够唯一绑定到同一数值时才返回论文结果；裸 `Acc` 只接受 accuracy 请求，Top-1 Error、非匹配数据集或不同分辨率必须拒绝。其他布局仍使用候选片段和人工复核。

人工修改引用时先检查资料归属，再检查逐字匹配及 PDF 换行规范化，指定目标时还检查摘录能否支持该实验。数值字段必须让报告数字出现在同一摘录中；`Im-`、`dif-` 等行尾断词不会导致指标或单位被误删，但过短的前缀不视为有效匹配。修改后重新计算关联字段并检查待复核状态，再进行归档。资料删除后保留已保存的摘录，PDF 页码仅在摘录唯一匹配某页时提供。

## 图表对照

复核页增加一个“图表对照”区域。原图模式由后端按用户拥有的论文 PDF 渲染指定页，运行侧上传 PNG/JPG；用户可以并排缩放、框选论文局部、填写图号和来源备注，保存后随核验记录重开。图像只作为人工依据，不发送给模型。

结构化模式允许从论文目标表提取或人工核实少量多行数据，并导入运行 CSV。配对按模型名或相同参数值进行，禁止按行号连接；缺失型号留空，重复键拒绝保存，不补零。横轴可用模型名或论文 MACs，借用论文 MACs 时必须逐行检查 CSV 的分辨率列并与论文预处理核对；缺失或不一致时禁止借用和自动叠加。自动提取的论文行必须能由原文块、摘录、模型、数值和横坐标重新核实；用户编辑后转为人工行，服务端仍拒绝被篡改的自动行。差值仅在条件与尺度允许时显示；点击数据点可回看论文摘录和 CSV 原始行。

```mermaid
sequenceDiagram
    participant UI as 核验页
    participant S as 核验服务
    participant DB as PostgreSQL
    participant A as 两侧抽取
    UI->>S: 提交资料、指标和可选论文目标
    S->>DB: 验证归属并检索候选
    S->>A: 并发抽取
    A-->>S: 候选原值与摘录
    Note over S: 核对目标证据并计算判断
    S->>DB: 复查归属，事务保存快照与历史
    S-->>UI: 字段、证据、判断与原因
    UI->>S: 保存人工复核
    S->>DB: 锁定记录并检查新引用
    Note over S: 更新判断与关联项复核状态
    S-->>UI: 返回保存后的快照
```

```mermaid
stateDiagram-v2
    state "待复核" as Pending
    state "已核实" as Checked
    state "未解决" as Unresolved
    [*] --> Pending
    Pending --> Checked: 确认该项
    Pending --> Unresolved: 标记未解决
    Unresolved --> Checked: 核实后确认
    Checked --> Unresolved: 重新标记
    Checked --> Pending: 相关依据或判断变化
    Unresolved --> Pending: 相关依据或判断变化
    note right of Checked
      所有项目已检查后可归档
      未解决项随只读快照保留
    end note
```
