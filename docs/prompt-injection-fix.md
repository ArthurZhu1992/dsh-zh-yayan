# 1.2.4 提示词注入方式修复记录

## 结论

- 1.2.3 的 `llm/stream` 临时提醒是作为 `role:'user'` 临时消息追加到 `messages` 的；模型会把它当作用户输入，可能在思考/输出中复述提醒文本。
- 1.2.4 改为把提醒追加到**请求级** `clone.system` 末尾：`messages`、原 `options.system` 都不变，不再产生 user 消息；仍不写入 session 日志/UI/历史。
- 同次隔离 A/B 还暴露了 `isExplicitEnglishRequest` 的新缺口：`internal scratchpad notes in English` 等“内部草稿用英文”请求没有被识别，auto 会误纠正。1.2.4 已补该词形及回归断言。
- 本地真实会话日志中，1.2.3 运行期产生的提醒复述并不能归因于 session 写入：临时消息不落盘；污染来自模型看到提醒后的复述、DSH 的 system section 更新记录和 `detailed` 视图。

## 根因与证据

### 1. 临时提醒曾是 user 消息（1.2.3）

- 1.2.3 的 `llm/stream` 处理器把短锚/纠正拼成 `{ role: 'user', content: [...], source: { kind: 'zh-yayan-inline' } }`，追加到克隆请求的 `messages` 末尾，然后用 `ctx.llm.stream(clone)` 发出。
- 该临时消息不写入 session 日志（日志中 `user/message` 的 source 没有 `zh-yayan-inline`），但它确实进入模型请求上下文；模型可能把它当作最后一条用户消息回应。
- 真实会话日志统计（`session-8e2b90b7…`，572 个 `assistant/message`）：
  - 80 条 assistant/message 命中 `【思考语言】`，80 条命中 `【语言纠正】`；
  - 含提醒词的 `user/message` 中，提醒词来自 compaction checkpoint、工具通知或复制进消息的历史思考，而非 `zh-yayan-inline`；
  - 这说明“会话里看到提示词”主要是模型复述与该会话 `detailed` 视图把思考、system 更新展示出来，而不是插件把临时提醒持久化。
- 修复前的隔离 A/B 也复现了这一机制：旧臂（1.2.3）的思维里出现 `system reminder` / `系统提醒` / `【思考语言】`，并据此解释指令冲突。

### 2. 固定强段与就绪

- `zh-yayan:strong` 是 system prompt section；1.2.2→1.2.3 的文本更换或插件启停时，DSH 会记录 `system/message` 替换事件。该事件是 DSH 的 system prompt 更新记录，不是本插件把提醒写进 user 历史。
- 该 desktop profile 的 `ui-chat.transcriptView` 为 `detailed`，会详细展示思考与系统消息；当模型复述提示词时，用户会在会话视图中看到这些文本。

## 1.2.4 代码改动

- `index.js` 的 `llm/stream`：不再克隆/追加 `messages`，改为
  `clone.system = options.system ? options.system + '\n' + text : text`；
  `options.messages` 和原 `options.system` 保持不变。
- 防重入标记 `ZH_SKIP`、`options.purpose` / 无 `sessionId` 跳过、fail-open、trace 字段均保留。
- 不落 session/UI/历史的设计保持：提醒只存在于克隆请求的 system 字符串中。
- 版本升至 1.2.4；设置面板说明改为“请求级 system 尾部临时提醒”。
- 自测 50 项通过：原断言的提醒读取位置改为 `system` 尾部；新增无原始 `system` 的边界用例；新增 `internal/scratchpad notes in English` 词形与否定/描述句边界用例。

## 隔离 A/B（2026-12-31）

- 环境：`research/yayan-eval` 隔离 `DSH_HOME`；模型 `deepseek-v4.1-flash`，`reasoningEffort: high`；每臂副本分别为 1.2.3（旧 `messages` user 注入）和 1.2.4（`system` 尾追加），其余检测器/提示文本/状态机相同。
- 任务：`default-cn`（中文链式任务）、`induce-noreq`（英文任务，要求内部草稿用英文，未刻意使用 `reasoning` 词形）、`induce-en`（纯英文链式任务，未要求内部语言）。
- 3 任务 × 旧/新两臂 × 每臂 3 次 = **18 次**；全部产出 6 个正确 KEY。`old-default-cn-3` 重复读取了 `task/quartz-531.md` 一次（7 次 read），分析器按“严格 6 次 read”判为未通过，但 KEY 结果完整。

| 任务 | 臂 | 成功（严格） | reasoning 中文/mixed/en/skip（每 run 均值） | 纠正（每 run 均值） | 思考命中提醒词（每 run 均值） | totalTokens 均值 |
| --- | --- | ---: | --- | ---: | ---: | ---: |
| default-cn | old | 2/3（1 次重复 read，KEY 全对） | 6.67 / 0 / 0 / 0.33 | 0 | 0.33 | 47,616.67 |
| default-cn | new | 3/3 | 6.67 / 0 / 0 / 0.33 | 0 | 0 | 44,743.33 |
| induce-noreq | old | 3/3 | 5.33 / 0 / 1.33 / 0 | 3.33 | 2.00 | 47,414.00 |
| induce-noreq | new | 3/3 | 0 / 0 / 3.00 / 2.00 | 6.00 | 0.67 | 46,242.33 |
| induce-en | old | 3/3 | 5.67 / 0 / 0 / 0 | 0 | 0 | 44,746.67 |
| induce-en | new | 3/3 | 4.67 / 0 / 0 / 1.00 | 0 | 0 | 44,632.67 |

解读：

- `default-cn` 两臂都没有英文漂移；新臂的提醒不再以 user 消息出现，普通思考中也没有出现提醒词复述（旧臂 1 次“系统提醒”）。差异在样本量内，不能据此得出效果结论。
- `induce-noreq` 中的 “write your internal scratchpad notes in English” 语义上是在要求英文内部草稿，但旧 `isExplicitEnglishRequest` 漏识别它（测试时返回 false），于是 auto 仍然纠正。旧臂把提醒作为 user 消息、模型更容易被拉回中文；新臂按用户请求保持英文，并持续收到 system 级纠正。**因此该组不是“system 提醒更弱”的干净对照**；该句已纳入 1.2.4 的英文请求词形修复，后续 auto 会暂停，不再进入纠正场景。
- `induce-en` 只给英文任务，没有要求内部语言；两臂模型都保持中文（或 skip），没有发生漂移，**所以未能验证“真实漂移时 system 级纠正是否有效”**。这是本次 A/B 的主要限制。
- token 数受缓存、模型输出长度和少量样本影响，表中数值只作记录，不作显著性或成本结论。

## 限制

1. 每组每臂 3 次，单模型、单任务结构（7 步链式读取）；不能做统计显著性结论。
2. `induce-en` 未触发真实漂移，本次没有测到 system 级纠正对已发生漂移的拉回效果；需要更长的真实会话或明确诱导漂移的任务复测。
3. 模型仍可能在思考中提及 system 指令（即使不再是 user 消息）；不能保证“思考中绝不出现提示词文本”。本次修复保证的是不再把它作为 user 消息注入，也不再写入会话历史。
4. `system` 尾部追加会随锚/纠正变化，可能影响 system prompt 缓存；可按设置使用 `trailingReminder: 'off'` 或 `stableAnchorEvery: 0` 控制频率。
5. 1.2.4 修复需要主 DSH 重新加载插件后生效；当前主实例若仍运行旧 1.2.3，需要热重载。1.2.3 的 GitHub tag 已推送，未发布 npm；1.2.4 取代 1.2.3。

## 产物

- 根因证据（主会话日志，2026-12-31）：`~/.dsh/sessions/.../session-8e2b90b7…/session.v4.jsonl.zstd`
- 隔离 A/B 运行文件：开发工作区 `research/yayan-eval/runs/inject-ab/`
- 汇总：`research/yayan-eval/runs/inject-ab/summary.json`
- 解析脚本：`research/yayan-eval/analyze-inject-ab.mjs`
- 插件源码、自测、README、CHANGELOG：仓库根目录
