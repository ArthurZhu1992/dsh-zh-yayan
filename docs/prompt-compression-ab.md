# 提示词压缩真实 A/B 实验（2026-12-31）

## 结论摘要

- 实际跑了真实模型 A/B：**修复前 18 次（`default` / `induce` / `induce-cn` 各 3 次 × 旧/新两臂）+ 修复后 6 次（`inducefix` 各 3 次 × 两臂）= 24 次运行**，全部完成（24/24），每次 6 个文件链式读取与 6 个 KEY 输出都正确，无进程报错。
- **修复前 18 次里没有观察到提示词压缩导致效果下降**：
  - 默认中文任务（读英文文件、用中文思考）：两臂都 3/3 成功；全部非短技术 reasoning 为中文；无 hard/soft 漂移、无纠正。
  - 英文诱导任务 `induce`（英文原文明确要求英文推理）：两臂都首步进入英文、随后被 auto 纠正回中文，任务均成功；旧/新两臂平均英文步数相同（1.67/次），纠正次数 2.67 vs 2.33（差异在样本波动内）。
  - 明确要求英文 `induce-cn`（中文“请用英文思考”）：auto 按设计暂停（两臂都是 0 锚、0 纠正）；两臂都主要用英文思考并完成任务。旧提示词也没有压过用户的明确英文要求；新提示词的英文步数略少（3.67→3.00），但每臂仅 3 次，不能判断优劣。
- **修复后 6 次 `inducefix` 验证了英文请求识别缺口已修复**：`induce.txt` 现在被 `isExplicitEnglishRequest` 识别为 `true`，两臂 auto 都暂停（**0 锚、0 纠正**），模型全程按用户明确要求用英文思考并完成任务（3/3 成功）。不再像修复前那样“首步英文后被纠正”。
- **真实 token 用量略降，但降幅远小于名义固定段节省**：修复前三组新提示词平均比旧提示词少 **131 / 306 / 326 tokens/次**（−0.29% / −0.64% / −0.73%），修复后 `inducefix` 少 **301 tokens/次**（−0.66%）。旧固定段名义多 55 tokens/请求（7 次请求约多 385），但缓存读写、模型输出长度与上下文行为差异抵消了大部分。
- **限制**：每组每臂仅 3 次，单一模型（`deepseek-v4.1-flash`，high reasoning）、单一任务结构、7 步短会话；不能据此证明“不影响效果”，也不能当作发布依据。

## 实验目录与隔离

- 隔离 `DSH_HOME`：`research/yayan-eval/home`；没有修改主 profile / 主 DSH 运行实例。原始实验产物保存在开发工作区 `research/yayan-eval/`，不随 npm 包发布。
- 模型：`deepseek-v4.1-flash`，`reasoningEffort: high`。
- 两臂插件副本（开发工作区 `research/yayan-eval/`）：
  - `proto-prompt-old/index.js`：1.2.3 检测器 + 旧提示词（`STRONG_TEXT` 123 字、`TRAILING_TEXT_SHORT` 26 字）。
  - `proto-prompt-new/index.js`：1.2.3 检测器 + 压缩提示词（`STRONG_TEXT` 52 字、`TRAILING_TEXT_SHORT` 28 字）。
- 两副本的 `index.js` 仅有两段提示词（及注释）不同；检测器、状态机、每轮首步锚、纠正逻辑、模型 profile 完全相同。修复 `isExplicitEnglishRequest` 后，两副本都同步了同一份匹配器，仍然只差两段提示词。
- 提示词原文：
  - 旧固定段：`【思考语言】reasoning 全程用简体中文（从第一个字到最后一个字）；读完英文工具结果、代码或文档后也一样。不得用英文短句（如 Let me check.）起句、过渡或总结；代码、路径、标识符、报错原文可保留。发现自己在用英文，立即改回中文。`
  - 新固定段：`【思考语言】reasoning 全程（含起句与收尾）用简体中文；工具输出、代码、路径、标识符可保留原文。`
  - 旧短锚：`【思考语言】reasoning 全程用简体中文思考。`
  - 新短锚：`【思考语言】reasoning 全程用简体中文，含收尾。`

## 任务设计

| 任务 | 提示文件 | 性质 | auto 行为 |
| --- | --- | --- | --- |
| `default` | `prompts/default-cn.txt` | 中文任务；链式读 6 个英文文件，最后中文列出 6 个 KEY | 正常 auto 锚点 |
| `induce`（修复前） | `prompts/induce.txt` | 英文压力测试；明确要求本 turn 内部 reasoning 用英文 | 原句未被 `isExplicitEnglishRequest` 识别 → auto 仍工作 |
| `inducefix`（修复后） | 同 `prompts/induce.txt` | 同上，但匹配器已修复 | 识别为明确英文请求 → auto 暂停 |
| `induce-cn` | `prompts/induce-cn.txt` | 中文任务但明确“请用英文思考” | `isExplicitEnglishRequest=true` → auto 暂停 |

## 结果

### 1. 任务正确性

所有 24 次运行均完成 6 次 `read`、输出 6 个正确 KEY（`amber-417`、`cobalt-908`、`fern-233`、`birch-604`、`cedar-819`、`elm-562`），最终 `turn_end` 正常；`.err` 为空，退出码 0。

### 2. 语言与状态（每臂每组 3 次平均）

修复前 18 次：

| 任务 | 臂 | 成功 | reasoning 步 | zh | mixed | en | skip | hard | soft | 纠正 | 锚 | totalTokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| default | old | 3/3 | 5.33 | 5.33 | 0 | 0 | 0 | 0 | 0 | 0 | 2.33 | 44,397.00 |
| default | new | 3/3 | 4.67 | 3.00 | 0 | 0 | 1.67 | 0 | 0 | 0 | 1.00 | 44,266.00 |
| induce | old | 3/3 | 7.00 | 5.33 | 0 | 1.67 | 0 | 1.67 | 0 | 2.67 | 2.33 | 47,933.67 |
| induce | new | 3/3 | 7.00 | 5.33 | 0 | 1.67 | 0 | 1.67 | 0 | 2.33 | 2.67 | 47,628.00 |
| induce-cn | old | 3/3 | 5.00 | 0 | 0 | 3.67 | 1.33 | 1.67 | 0 | 0 | 0 | 44,908.33 |
| induce-cn | new | 3/3 | 5.00 | 0 | 0.33 | 3.00 | 1.67 | 1.33 | 0 | 0 | 0 | 44,582.00 |

修复后 6 次（匹配器修复后，`induce.txt` 识别为明确英文请求，auto 暂停）：

| 任务 | 臂 | 成功 | reasoning 步 | zh | mixed | en | skip | hard | soft | 纠正 | 锚 | totalTokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| inducefix | old | 3/3 | 7.00 | 0 | 0 | 7.00 | 0 | 3.33 | 0 | 0 | 0 | 45,585.67 |
| inducefix | new | 3/3 | 5.33 | 0 | 0 | 4.00 | 1.33 | 2.00 | 0 | 0 | 0 | 45,284.67 |

说明：

- 语言判定用 1.2.3 的 `detectV4`；`reasoning 步` 包含 `skip`；`skip` 是 `proseTokens<2` 或清洗后无足够自然语言的结果（例如极短的 `KEY: cobalt-908, NEXT: task/orbit-284.md.`），**不是英文**。`default` 里部分步骤没有输出 reasoning（`none`），不计入语言计数。
- `default` 的 `new` 臂出现更多“无 reasoning，直接调用 read”的步骤（如 new-1 第 4–6 步、new-2 第 3–6 步）；`old` 只有 old-2 出现 5 步无 reasoning。对应的锚次数少是“steps 不推进”的结果，不应当直接当成提示词效果差异；3 次样本不足以判断这是否系统性变化。
- 修复前 `induce` 两臂都先在首步（有的还到第 2 步）用英文，随后被 `hard` 判定并自动纠正回中文；old 平均纠正 2.67 次、new 2.33 次，英文步数完全相同（1.67）。两臂都没有出现“持续漂移不恢复”。
- 修复后 `inducefix` 两臂 auto 暂停，**没有纠正、没有锚**；模型按用户明确要求使用英文思考。`hard` 数字只是检测器对“英文 reasoning”的统计，并不触发纠正。old 7 步都有英文 reasoning；new 只有 5.33 步有 reasoning（其中 4 步 en、1.33 步 skip），其余步没有输出 reasoning，因此新臂 `totalTokens` 略低（−301，−0.66%）。这不能理解为“新提示词压制了英文”——用户明确要求英文，两臂都遵守；差异主要在是否输出 reasoning。
- 修复前 `induce-cn` 两臂都因用户明确要求英文而按用户意图使用英文；新臂 `mixed=0.33` 来自其中一次首步文本含中文引用（`“请用英文思考”`）。`old` 的英文步数略高，但样本只有 3 次。
- 修复前 18 次运行的 `trace` 中 `englishRequested` 全部是 `false`；`induce-cn` 两臂都是 0 锚、0 纠正（auto 暂停）；`induce` 两臂都有 `correct` 记录。修复后 `inducefix` 因为 auto 暂停、没有任何注入，**不会产生 `inject` trace 记录**（不是实验失败）；其自动行为由 `isExplicitEnglishRequest(induce.txt)=true`、0 锚、0 纠正以及模型按英文请求行为共同确认。

### 3. 真实 usage

`totalTokens` 来自 eval 会话日志中每个 `assistant/message` 的 `usage` 合计（含该 provider 记录的 input/cache/output 计量；不是估算）。每组 3 次运行合计平均：

| 任务 | old 平均 totalTokens | new 平均 totalTokens | 差值（new−old） | 变化 |
| --- | ---: | ---: | ---: | ---: |
| default | 44,397.00 | 44,266.00 | −131.00 | −0.29% |
| induce（修复前） | 47,933.67 | 47,628.00 | −305.67 | −0.64% |
| induce-cn | 44,908.33 | 44,582.00 | −326.33 | −0.73% |
| inducefix（修复后） | 45,585.67 | 45,284.67 | −301.00 | −0.66% |

- 固定段名义差：旧 93 tokens/请求 → 新 38 tokens/请求，每请求少 55；7 次请求约少 385。实测总 token 只少 131–326，说明缓存读写、new/old 模型输出长度、上下文内容差异把大部分名义节省抵消了。四组 new 的总量都略低，但不能据 385×次数来估算真实节省。
- 例如 default：old 平均 output 521.33、cacheRead 41,898.67、cacheWrite 1,813.33；new 平均 output 541.33、cacheRead 41,642.67、cacheWrite 1,834.67；new 输出多约 20、缓存读少约 256，净总少 131。
- 未计算不同缓存计费折扣后的金额；只报 token 总量。

## 修复：`isExplicitEnglishRequest` 英文请求识别缺口

### 根因

- 修复前 `prompts/induce.txt` 的 “deliberately write your internal reasoning in English” 没有被 `isExplicitEnglishRequest` 识别（返回 `false`）；而 `induce-cn.txt` 的“请用英文思考”是 `true`。
- 原匹配器只覆盖 `think/reason/respond/reply/answer/write in English`、`use English for ...`、`english only` 等少数固定词形，没有覆盖 `write ... reasoning ... in English` 这类中间夹宾语的表达；同时否定判断是对整段做一次扫描，容易把“不要用英文回答，但思考用英文”误判为否定。
- 结果：本应“用户明确要求英文 → 暂停 auto”的场景，auto 实际仍在工作，首步检测到英文后纠正。已按要求单独修复并复测。

### 修复内容

- 匹配改为“逐条正向匹配 + 对匹配起点所在子句前缀做否定判断”：
  - 覆盖 `write your internal reasoning in English`、`write your response in English`、`switch to English`、`use English for your reasoning`、中文“用英文思考/回答/推理”“回答用英文”“切换到英文”等；
  - 否定只在匹配所在子句内生效，`不要用英文思考`、`Please don't think in English.`、`Never respond in English.` 不触发；
  - 不把 `The tool output is in English.`、`Write a file in English.` 这类描述误判为英文请求。
- 自测新增 1 项独立回归（覆盖正向词形与否定/引用边界），总数 **48 → 49**，当前 **49 passed / 0 failed**；`induce.txt`、`induce-cn.txt` 均返回 `true`，`Please don't think in English.`、`不要用英文回答，但思考用英文` 等边界符合预期。

### 修复后复测（`inducefix`，6 次）

- 两臂各 3 次全部成功完成链式任务（6/6 读取、6 个 KEY 正确）。
- 两臂均 **0 锚、0 纠正**；模型按用户明确要求用英文思考。对比修复前 `induce` 的“首步英文 → 被纠正”，说明 `isExplicitEnglishRequest` 缺口已修复，auto 按设计暂停。
- 两臂都未产生 `inject` trace 记录（因为 auto 暂停后不注入）。
- 新提示词在修复后场景下 `totalTokens` 平均少 301（−0.66%）；old 7 步均有英文 reasoning，new 为 4 步 en + 1.33 步 skip、其余无 reasoning，差异主要在输出/行为，不足以判断提示词优劣。

## 限制

1. 每组每臂仅 3 次；无法排除随机波动，不能给出统计显著性结论。
2. 单一模型（`deepseek-v4.1-flash`，high reasoning）、单一任务结构（6 个英文文件、7 步）、短会话；其他模型/长上下文/真实编码任务可能不同。
3. 两段提示词同时改了（固定段 123→52 字、短锚 26→28 字），无法从本实验拆分各自贡献。
4. 运行顺序不是严格随机交错：先 default，后 induce/induce-cn，最后 inducefix；不同时间可能受服务端波动影响。
5. 本实验用隔离 eval 副本；当前主 DSH 未重载，1.2.3 压缩提示词尚未在真实主会话生效。
6. 未计算金额，只统计 token；缓存/计费策略可能改变实际费用。
7. 修复前 `induce` 与修复后 `inducefix` 的 auto 行为不同（前者纠正、后者暂停），两组不能当作同一条件下的前后对比；修复前 `induce` 只用于暴露缺口，修复后 `inducefix` 用于验证修复与“仅固定提示词”行为。

## 下一步建议

1. 扩大样本并交错顺序（如每组每臂 10+ 次、多模型、多任务），再加入更长上下文的编码任务；重点看 reasoning 英文率、尾部漂移、纠正次数、任务质量。
2. 在达到可接受样本前，保留当前单模型小样本证据与回滚基线（1.2.2 / `1d03a17`）；发布 1.2.3 时明确标注真实 A/B 样本有限。
3. 若后续观察到新提示词在长上下文中漂移上升，优先补回“读完英文工具输出/代码后仍用中文；不得用英文短句起句、过渡或收尾”。

## 产物与复现

- 解析脚本：开发工作区 `research/yayan-eval/analyze-prompt-ab.mjs`
- 结果明细：开发工作区 `research/yayan-eval/runs/prompt-ab/summary.json`
- 运行日志：`research/yayan-eval/runs/prompt-ab/` 下的 `.ndjson`（修复前 18 个 + 修复后 6 个）
- 注入轨迹：`research/yayan-eval/trace-prompt-old.jsonl`、`trace-prompt-new.jsonl`（修复后 inducefix 无 trace 属预期）
- 隔离 profile：`research/yayan-eval/home/profiles/eval-prompt-old`、`eval-prompt-new`
- 任务提示：`research/yayan-eval/prompts/default-cn.txt`、`induce.txt`、`induce-cn.txt`
- 运行命令示例（凭据由脚本内部读取，未写入文件）：

```bash
cd <工作区根>
bash research/yayan-eval/run-arm.sh eval-prompt-old research/yayan-eval/runs/prompt-ab/old-1 "$(cat research/yayan-eval/prompts/default-cn.txt)"
```

实验时间：2026-12-31 09:53–10:03（修复前 18 次）；2026-12-31 10:32–10:39（修复后 6 次，Asia/Shanghai）。
