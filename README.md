# dsh-zh-yayan · 雅言

> 子所雅言，《诗》《书》、执礼，皆雅言也。——《论语·述而》

所思所言，皆成中文。DSH 起笔即中文，一线到底——主 agent、子智能体、团队与后台任务的推理与思考一律简体中文：中文思考、中文推理、思考中文，一条规矩；说得出，就查得到。

**三层机制**：固定 system 强段落 + 每个模型请求前经 `llm/stream` 在请求 system 尾部临时追加的提醒（不改 messages、不落盘、不进 UI、不累积历史）+ 上一步思考判英文时按需追加【语言纠正】。

- 插件名：`dsh-zh-yayan`　版本：**1.2.4**　License：MIT
- 运行要求：DSH `>=0.3.0-rc.3 <0.5.0-0`、Node `>=22.15`

## 机制

| 层 | 位置 | 内容 | 成本（插件估算：中文 1 token/字，其他 4 字符≈1） |
| --- | --- | --- | --- |
| 固定层 | system section `zh-yayan:strong@10250` | `STRONG_TEXT`（52 字：reasoning 全程（含起句与收尾）用简体中文…） | **38 tokens/请求**（固定不变） |
| 尾部临时层 | `ctx.on('llm/stream')` | 克隆每个主循环请求，把临时提醒追加到请求级 `system` 末尾（不改 `messages`、不产生 user 消息）：`auto`=自适应（默认；每轮首步/每 N 步短锚、尾部英文提前发现、漂移期每步纠正）、`short`=28 字、`full`=59 字、`off`=中文期不贴；需纠正时再追加 `CORRECTION_TEXT`（56 字） | short **≈18**；full **≈46**；off 0；纠正 **+44**。不进 session 日志、不进 UI、不触发 runtime-context 快照 |
| 策略 | `ctx.on('session/event')` 驱动 per-session tracker | auto 使用 `detectV4`（自然语言清洗 + 句级/尾部证据 + 低置信度 hold；每轮首步锚）；`short/full/off` 保留 detector v2（剥代码/URL/路径，词级汉字占比 <0.30 判 en）、每 turn ≤ `maxPerTurn`（默认 3，0–50）、连续英文隔步（gap=2）、新 turn 重置 | 0 tokens |

**每请求成本**（含固定 38）：

| `trailingNeutral` | 中文期 | 纠正期（+44） |
| --- | --- | --- |
| `auto`（默认，每轮首步 + 每 3 步锚点） | ≈44 | 82/步（漂移期） |
| `short` | ≈56 | ≈100 |
| `full` | ≈84 | ≈128 |
| `off` | 38 | ≈82 |

- 100 步的稳定中文会话额外总量（含固定强段）：`auto`（每 3 步锚）≈4.4K；每轮首个请求另可能 +18 tokens（若未与周期锚重合）。历史消息 **0 增长**。

### auto 自适应状态机（1.2.4 默认）

- 检测：`detectV4` 在原有路径/文件名/标签清洗之上，再剥离未围栏代码/JSX、key/标识符列表和纯英文引号片段，只对剩余自然语言按句统计：`zhScore = 汉字数 / (汉字数 + 英文词数)`（`<0.30=en`、`0.30–0.65=mixed`、`≥0.65=zh`）；`firstEn` 看首句自然英文，`tailEn` 为末两句自然英文或末句 ≥5 个英文词，`tailSoftEn` 为末句短英文/尾部偏英。样本量 `proseTokens < 8` 时只 hold 不动状态。
- 状态：`STABLE → WATCH（soft：mixed 或尾部短英文）→ DRIFT（hard：整体 en / firstEn / tailEn，或连续 2 次 soft）→ RECOVER（连续 2 步高置信度 zh，且无 firstEn/tail 信号）→ STABLE`；低置信度步不计数、不改变状态。
- 注入：每轮首个请求 anchor（同轮只发一次，之后按步数）；稳定期每 `stableAnchorEvery` 步 anchor；`DRIFT` 下一步起每步只贴 `CORRECTION_TEXT`；不占用 `maxPerTurn`。
- 用户明确要求英文（真人 `user/message` 含“用英文思考/回答”“think in English”等）时暂停 auto 注入；切回中文后恢复。
- `traceFile` 的 `inject` 记录新增 `detectLang`、`zhScore`、`firstEn`、`tailEn`、`tailSoftEn`、`proseTokens`、`confidence`、`hardDrift`、`softDrift`、`englishRequested`，便于校准。
- 实测证据见下方「1.2.4 验证记录」；旧 `short/full/off` 仍可用，但默认已切为 `auto`。
- 防重入：克隆请求带 `Symbol.for('dsh.zh-yayan.injectSkip')` + `AsyncLocalStorage`；其它 `llm/stream` 监听器见标记应直接 `next()`。
- 失败路径 fail-open：`ctx.llm` 不可用 / 抛错 → 原样 `next()`，不影响主请求。
- 只对主循环请求生效：`options.purpose` 非空（如会话标题）或无 `sessionId` → 不注入。
- 启停：用插件页的运行开关（禁用 = 运行时卸载，完全不注入）。配置里旧的 `enabled: false` 仍被兼容读取，但已不在设置面板/schema 中。

## 设置（插件详情页面板）

在「插件 → dsh-zh-yayan」详情页的设置面板（或行 Configure）可直接修改，**改完点「保存」即热生效**（DSH settings 的 volatile 偏好，写回 profile 的 `cordis.patch.yml`，无需重启）。DSH 0.4 起配置入口统一在插件页，不再提供设置里的插件卡片。

| key | 可选值 | 默认 | 说明 |
| --- | --- | --- | --- |
| `trailingNeutral` | `auto` / `short` / `full` / `off` | `auto` | `auto`=自适应（默认）；short=压缩版；full=完整版；off=仅英文时纠正 |
| `stableAnchorEvery` | 0–20 | 3 | auto 稳定期每 N 个有效 reasoning 步追加一次短锚；0=关闭周期锚（仍保留每轮首步锚） |
| `trailingReminder` | `stream` / `off` | `stream` | `llm/stream` 尾部临时提醒通道；`off` 只保留 system 强段落 |
| `maxPerTurn` | 0–50 | 3 | 同一个 turn 内最多追加【语言纠正】的次数；0 = 永不纠正；连续英文隔步、新 turn 重置、中文清零（已用次数不回退） |

> 设置面板的挂载槽位：`plugins.bundle.config`（key `dsh-zh-yayan`）、`plugins.row.config`（key `dsh-zh-yayan#dsh-zh-yayan`）。旧的 `settings.plugin.item` 自 DSH 0.1.6 起已退役（0.3/0.4 均不存在），本插件不再注册它。事实上如果要改的是「启停」，请用插件页的运行开关，而不是配置。

不写进配置的高级覆盖（留给开发/实验）：`strongText`、`trailingText`、`correctionText`、`sectionOrder`、`maxPerTurn` 初值、`traceFile`（注入轨迹 JSONL，仅排查用）。

## 安装

### 发布到 npm 后（推荐给互联网环境）

```bash
npm publish --access public            # 在解包后的目录里；或 npm publish dsh-zh-yayan-1.2.4.tgz
```

然后在 DSH 的插件页安装 `dsh-zh-yayan`（或 profile 内 `pnpm add dsh-zh-yayan`），启用即可。

### 直接用本地 tgz（无需发 npm）

在 DSH 插件页选择从本地/离线 tarball 安装 `dsh-zh-yayan-1.2.4.tgz`；或解压/装进 profile 的 `node_modules/dsh-zh-yayan`。装完在插件页启用并重载窗口。

### 依赖说明

- Host 侧：`@deepseek-ai/schemastery`（^3.18.1，已在 `dependencies` 声明；npm 安装会拉取）。
- Client 侧：`react`、`@deepseek-ai/dsh-client-ui-settings`、`@deepseek-ai/dsh-client-ui-plugin-manager`、`@deepseek-ai/dsh-client-ui-primitives` 由 DSH 客户端模块表提供（`dsh.client.inject` 已声明，不需要 npm 安装）。

## 验证

```bash
npm test            # node tools/selftest.mjs —— 50 项
```

1.2.4 验证记录（2026-12-31，本地实验与真实 A/B；发布状态见 npm / GitHub Release）：

- selftest **50 passed / 0 failed**；原有 43 项中 3 项断言按新语义更新（整句英文尾部直接 DRIFT、每轮首个请求锚），新增 V4 清洗/尾部证据、低置信度 hold、每轮首步锚、英文请求放行、英文请求词形与子句级否定判断 6 个用例；另新增“无原始 system 时仍能追加”边界用例；`induce.txt`、`induce-cn.txt` 均被 `isExplicitEnglishRequest` 识别为 `true`。
- 修复 1.2.4 注入方式：1.2.3 在 `llm/stream` 中把短锚/纠正作为 `role:'user'` 临时消息追加到 `messages`，模型会把提醒当用户输入并可能在思考/输出中复述（真实会话日志中 572 个 assistant 步骤有 80 条命中提醒文本）；DSH 详细视图又展示思考与 system 更新。1.2.4 改为追加到请求级 `system` 末尾，`messages` 不变、不再产生 user 消息；真实 A/B 与根因见 [docs/prompt-injection-fix.md](docs/prompt-injection-fix.md)。
- 注入方式 A/B（2026-12-31，隔离 eval，18 次）：旧 1.2.3（`messages` user 注入）vs 新 1.2.4（`system` 尾追加），3 任务 × 2 臂 × 3 次；全部输出 6 个正确 KEY（旧臂 1 次重复读取文件）。`default-cn` 两臂均无英文漂移；新臂普通任务思考中提醒词命中 0（旧 0.33/次）。`induce-noreq` 暴露“internal/scratchpad notes in English”未识别；已补 `isExplicitEnglishRequest` 词形与回归断言。`induce-en` 未触发漂移，**system 级纠正在真实漂移下的拉回效果仍缺更大样本验证**。详见 [docs/prompt-injection-fix.md](docs/prompt-injection-fix.md)。
- `isExplicitEnglishRequest` 补充识别 `write/keep … internal|scratchpad … notes/reasoning/thinking … in English` 等“内部草稿用英文”的请求，同时仍排除否定句与“internal notes are in English”这类描述句。
- 现有回归集：`f4_misses` 39/39 仍判 en；`zh_hard` 10/10 仍判 zh 且无 hard/soft 信号。
- `session-863ceb3b…` 安装后完整窗口回放（192 个 reasoning 步，反事实重放）：V3 hard 12 → V4 hard 21、V4 soft 9；自动纠正 29 → 43 次，漂移段 11 → 13；新增 9 个 hard 步骤均由尾部英文句触发，9 个 soft 步骤为尾部短英文或整体 mixed，抽检未见纯中文+代码噪声触发的新增升级。回放不是线上 `traceFile` 注入记录，且不模拟模型受纠正后的行为变化。详细数据见 [docs/detect-v4-863-replay.md](docs/detect-v4-863-replay.md)。
- 提示词压缩（本地）：`STRONG_TEXT` 从 123 字压到 52 字（估算 93 → 38 tokens/请求），去掉英文短句示例和重复自检句，保留“全程（含起句与收尾）”；`TRAILING_TEXT_SHORT` 从 26 字变为 28 字（估算 17 → 18 tokens），加入“含收尾”。
- 真实模型 A/B（2026-12-31，隔离 eval，deepseek-v4.1-flash，high reasoning）：修复前 3 类任务 × 旧/新提示词两臂 × 每臂每组 3 次 = 18 次；修复后补跑 `inducefix` 两臂各 3 次 = 6 次，共 24 次；全部完成且 6 个 KEY 正确。默认中文任务两臂均 3/3 成功、无英文/漂移/纠正；修复前 `induce` 两臂都首步英文后被 auto 纠正回中文（英文步数同为 1.67/次，纠正 2.67 vs 2.33）；`induce-cn` 两臂 auto 暂停、均主要用英文（用户明确要求）；修复后 `inducefix` 两臂均 **0 锚、0 纠正**、按用户明确要求用英文思考。未观察到压缩导致明显效果退化；真实 `totalTokens` 平均少 131 / 306 / 326 / 301 次（−0.29%～−0.73%），小于名义固定段节省 385。每格仅 3 次，样本有限，不能当作统计显著或发布依据。详见 [docs/prompt-compression-ab.md](docs/prompt-compression-ab.md)。
- 英文请求识别缺口已修复并复测：`isExplicitEnglishRequest` 原未识别 `prompts/induce.txt` 的 “write your internal reasoning in English”；现改为逐条正向匹配 + 匹配子句前缀否定判断，覆盖 `write ... reasoning in English`、`switch to English` 等词形，同时排除 `don't think in English`、`请勿用英文思考` 等否定句。修复后 `inducefix` 两臂 auto 暂停（0 锚、0 纠正），验证有效。
- 本次验证包括本地自测、863 反事实回放、2026-12-31 提示词压缩与注入方式小规模真实 A/B；1.2.4 的发布状态见 npm registry 与 GitHub Releases。

本机验证记录（DSH 0.3.0-rc.3，deepseek-flash，2026-12-19）：

- selftest 37 passed / 0 failed；`cordis_inspect Config.listConfigs`：`include:dsh-zh-yayan` → `status: "schema"`。
- `trailing.jsonl` 注入轨迹与 `stream.jsonl` 模型调用 **1:1**（观察器按 skip 标记跳过克隆，无重复记账）；`inject` 记录含 `neutralMode`、`corrective`、`textLen`（short 中性 26、short+纠正 83、full 46/…）。
- session 日志：本版生效后 runtime-context 快照新增 **0**；含 trailing 文本的 `user/message` **0** 条（确实不落盘）。
- 运行数据（2026-12-19 11:28 截止）：本版全窗口 217 次主循环 zh 186 / en 11 / none 20（en 5.6%）；其中 5 个常规会话 197 次主循环 **0 英文**；本会话（超长上下文 ~750k input、deepseek-flash）20 次 11 英文，仍会英文。
- 桌面端设置面板在插件详情页渲染成功（用户截图确认），修复了 Config 未挂载（`export default` 导致 `status: absent`）与按钮文字丢失两个问题；**“点保存→写回 profile”的完整链路未在本地拿到最终文件证据，请上线前实测一次**。

DSH 0.4.0-rc.1 复验（2026-12-27，deepseek-flash）：

- selftest 38 passed / 0 failed；`cordis_inspect Config.listConfigs`：`include:dsh-zh-yayan` → `status: "schema"`。
- Client 槽位 `plugins.bundle.config` 与 `plugins.row.config` 均 `active`；插件详情页设置面板渲染正常。
- 当前会话观察到注入的【思考语言】便签（`llm/stream` 生效）；`settings.plugin.item` 注册已移除。
- `engines.dsh` 放宽为 `>=0.3.0-rc.3 <0.5.0-0`。

DSH 0.4.0-rc.1 / 1.2.2 复验（2026-12-30，deepseek-v4.1-flash + deepseek-flash）：

- selftest 43 passed / 0 failed；新增 `detectV3`、auto 状态机（stable/watch/drift/recover）、首步锚与 `stableAnchorEvery=0` 用例。
- 隔离 headless profile 不配置 `trailingNeutral` 时，实际默认即为 `auto`；中文链式任务 7 步 reasoning 全中文，英文诱导任务第 1 步 en、第 2 步起 zh，trace 记录 `anchor → correct → correct → anchor`，状态 `stable → drift → recover → stable`。
- 隔离 A/B 对照（原型阶段）：`short` 6/6 会话全中文；`off` 英文提问首步 3/3 失守；`auto` 常规与英文诱导均能回稳；无插件对照在英文任务下 7/7 步英文。
- 多轮续跑 `--session-id` 每轮是新进程，tracker 内存状态不跨进程保留；跨轮纠正仍需同进程多输入验证。

## 已知限制 / 风险

1. **请求级 system 提醒不落 session 日志**：重放/重建请求不含这 18–90 tokens 的提醒（偏离「请求是 session 日志纯函数」的严格不变量）；换来不刷屏、不占历史、不累积。1.2.4 起提醒追加在请求级 `system` 末尾，不改 `messages`；1.2.3 曾以 user 消息注入，模型可能在思考中复述提醒（已由 1.2.4 取代）。
2. **效果取决于模型与历史长度**：常规会话接近 0 英文；超长中英混合上下文 + deepseek-flash 仍可能出现英文（短中性便签 18 tokens 压不住强惯性时，可切 `full` 或换模型）。
3. **detector v4（auto）仍为启发式**：中英混排、代码/术语密集、引用内容或尾部短英文都可能误判或提前纠正；尾部 `hard` 证据让纠正更积极（863 回放 29 → 43 次），代码噪声仍可能抬高 `hard` 判定；旧 `short/full/off` 继续使用 detector v2。提示词只能降低漂移概率，不能保证模型一定遵守。
4. **界面保存链路**在本地未点验到最终落盘（Host settings / configEditor 由 DSH 提供）；如保存失败，面板底部会显示红字错误或「Host 拒绝写入」。
5. 观察/实验用的 `traceFile` 仅开发者工具，正式环境可不配。
6. **英文请求识别已加固但仍是启发式**：已覆盖 `write ... reasoning in English`、`switch to English`、中文“用英文思考/回答”等常见表达，并按匹配所在子句做否定判断；但非常规词形、跨句引用或多语言混写仍可能误判或漏判。发现漏识别时，可在用户请求里使用更直接的“请用英文思考/回答”等表述。真实 A/B 记录见 [docs/prompt-compression-ab.md](docs/prompt-compression-ab.md)。
7. **请求级 system 尾部提醒会影响 system 前缀缓存**：短锚/纠正文本随请求变化；若对 prompt cache 或费用敏感，可把 `trailingReminder` 设为 `off`（只保留固定强段）或把 `stableAnchorEvery` 设为 0（只保留每轮首步锚）。

## 开发

```bash
node tools/selftest.mjs     # 需要 @deepseek-ai/schemastery（在 DSH profile 的 node_modules 或先 npm install）
```

源码结构：`index.js`（Host 插件：system 段 + tracker + llm/stream 注入 + Config schema）、`client.js`（浏览器端设置面板，手写 ES module 注册到 `window.__ModuleLoader__`）、`cordis.patch.yml`（bundle 补丁）、`locale/`、`icon.svg`、`tools/`（自测 + 合成回归语料 fixtures）。

## License

MIT © 2026 ArthurZhu1992
