# detectV4 / 1.2.3 本地验证记录

- 日期：2026-12-31（Asia/Shanghai）
- 对象：`dsh-zh-yayan` 1.2.3（本地验证记录；发布状态见 npm registry / GitHub Releases）
- 基线：`git 1d03a17`（tag `v1.2.2`）的检测器与状态机
- 本地源码：[index.js](../index.js)
- 实验副本：开发工作区 `research/yayan-eval/proto-detectv4/index.js`

## 结论

1. 已实现 `detectV4`：先剥离未围栏代码/JSX、key/标识符列表、纯英文引用，再按句统计自然语言；新增尾部证据（`tailEn` / `tailSoftEn`）、hard/soft 信号、低置信度 hold、每轮首步锚、用户明确要求英文时暂停 auto、trace 扩展字段。
2. 49 项 selftest 通过；`f4_misses` 39/39 仍判英文，`zh_hard` 10/10 仍判中文且无 hard/soft 信号。
3. `session-863...` 安装后窗口的反事实回放：V4 将自动纠正从 29 次增加到 43 次、漂移段 11→13；新增的 9 个 hard 步骤全部由尾部真实英文句触发，9 个 soft 为尾部短英文或整体 mixed。该窗口中未发现“纯中文 + 代码/JSX”被误升级的新增样本。
4. **需要更正前几轮的一个归因**：`t13s38`、`t13s24` 和贴出的 5.5 万字符思考，用最终 V4 清洗后仍判 `en`；它们开头中文之后确实包含大量真实英文/英文尾句，并非仅因未围栏 JSX 被误判。代码清洗仍是必要的噪声保护，但不能把这些真实漂移样本改判为中文。

## 实现要点

- `detectV4`：[index.js:294](../index.js#L294)
  - 行级清洗：去除围栏/行内代码、URL、路径、文件名、全大写标签、数字标识符、camelCase/点链/函数调用/下划线标识符、未围栏 JSX/代码行、纯英文引号内容、key 列表；中文行里的代码关键词单独剥离。
  - 保留自然语言后按 `。！？.!?` 换行切句；整段 `zhScore` 仍按 `<0.30=en / 0.30–0.65=mixed / ≥0.65=zh`。
  - `firstEn`：首句是自然英文句；`tailEn`：最后两句都是自然英文句，或末句自然英文且 ≥5 个英文词；`tailSoftEn`：末句短英文，或末句英文占比偏高但未构成硬尾部。
  - 只有在 `proseTokens ≥ 8` 时才产生 `hardDrift/softDrift`；更低样本量只 hold。
- `isExplicitEnglishRequest`：[index.js:379](../index.js#L379)
  - 只看真人 `user/message`（`source.kind === 'user'`）；逐条正向匹配“用英文思考/回答/推理”“think/reason/respond in English”“write your internal reasoning/response in English”“switch to English”等，再对匹配起点所在子句前缀做否定判断（“不要用英文思考”“don't think in English”不触发）；长粘贴文本只检查首尾指令区。
- 状态机：[index.js:397](../index.js#L397)
  - `hard`：`lang=en` / `firstEn` / `tailEn` → `DRIFT`。
  - `soft`：`mixed` / `tailSoftEn` → 先 `WATCH`，连续两次 soft 升级 `DRIFT`。
  - `DRIFT` 中恢复需连续 2 步高置信度中文（无 firstEn/tail 信号）；低置信度不计数、不改变状态。
  - `turn/start` 置 `turnAnchorPending`，每个 turn 首个请求 anchor 一次；`markAutoIssued` 清除，不重复。
  - 明确英文请求期间 `decideAuto` 返回 `none`；下一个真人中文请求清除该标志。
- 注入 trace 增加检测字段；版本、设置面板文案、README、CHANGELOG 已同步为本地 1.2.3。

## 验证数据

### 自测

```text
node tools/selftest.mjs
49 passed, 0 failed
```

原有 43 项中 3 项断言按新语义更新：

1. 末句/尾部英文现在可直接触发 `DRIFT`（原 `MIXED` 样本改由 soft 样本验证先 `WATCH`）。
2. 稳定期首步 anchor 的测试顺序改为真实 `turn/start → 请求` 顺序。
3. `stableAnchorEvery=0` 仍保留每轮首步锚。

新增 6 项：V4 清洗与尾部证据、低置信度 hold、每轮首步锚、英文请求暂停、V4 hard/soft 状态机、英文请求词形与子句级否定判断。

### 863 回放方法与限制

- 会话：`session-863ceb3b…`
- 窗口：`2026-12-30 13:52:39`（本地 1.2.2 安装完成）至该会话当前记录末尾 `17:29:00`；1430 个事件、196 个 `assistant/message` 请求，其中 192 条带 reasoning。
- 方法：基线（1d03a17 的 `detectV3` 与 tracker）和新版（`detectV4` 与 tracker）都从空状态开始；每个 `assistant/message` 请求前先 `decideAuto(sid,3)`，动作非 none 时 `markAutoIssued`，再喂入事件；其它事件按时间直接喂入。
- **这是反事实重放**：该会话没有历史 `traceFile` 注入记录，且回放不模拟模型收到提前纠正后的行为变化；不能当作线上真实注入次数。

### 汇总

| 指标（192 个 reasoning 步） | V3（1.2.2） | V4（1.2.3） |
| --- | ---: | ---: |
| hard 判定（`lang=en` 或 `firstEn`） | 12 | 21 |
| soft 判定 | — | 9 |
| 自动纠正 | 29 | 43 |
| 锚（reasoning 步） | 58 | 58 |
| 无注入 | 105 | 91 |
| 进入 DRIFT 段数 | 11 | 13 |

| 指标（196 个 assistant/message 请求） | V3 | V4 |
| --- | ---: | ---: |
| 锚 | 60 | 60 |
| 纠正 | 29 | 43 |
| 无注入 | 107 | 93 |

- V4 独有的纠正动作 14 次；其中一部分是提前进入 drift 后的恢复期纠正（需连续 2 步高置信中文）。
- 每轮首步锚理论上让非周期轮首多最多约 18 tokens/轮；本窗口 reasoning 步的锚次数仍为 58→58（部分轮次首步与周期位置重合，且 V4 更多时间处于 drift 的纠正状态）。

### 新增 hard/soft 触发（V3 未 hard、V4 hard/soft）

18 步逐条抽检如下；每格为清洗后最后两句（截断）。9 个 hard 全部为 `tailEn=true`；soft 中 5 个为尾部短英文/偏英，4 个为整体 mixed（`t7s11/t7s14/t13s4/t13s28`，其中 `t13s4` 尾部是中文）。

| 步骤 | V4 分类 | hard / soft | 尾部证据（最后两句） |
| --- | --- | --- | --- |
| t7s4 | zh 0.69 | hard | `Also check / for lots details and usage.` / `Do a quick bash read.` |
| t7s11 | mixed 0.59 | soft（整体 mixed） | `Also line and add .` / `Write patch.` |
| t7s14 | mixed 0.56 | soft（整体 mixed） | `Also check font path exists: run quickly in same command.` / `Let's patch.` |
| t8s1 | zh 0.94 | hard | `We already have history; now respond.` / `Let's call skill and bash together.` |
| t8s2 | zh 0.89 | soft（尾部短英文） | `路径在 asar 内；用 read 工具可能逐行；先尝试 grep 该文件。` / `Let me do.` |
| t9s1 | zh 0.77 | hard | `Present file maybe after writing.` / `Let me write.` |
| t10s1 | mixed 0.46 | soft（尾部短英文） | `Then implement.` / `Let's inspect files.` |
| t10s4 | mixed 0.55 | hard | `Let me just run commands to view exact blocks: …` / `Then craft patch.` |
| t10s7 | mixed 0.39 | soft（尾部短英文） | `Then banner hunk after header; settings hunk at end.` / `Let's apply.` |
| t10s12 | mixed 0.59 | hard | `Maybe before reload, run for old logic; then plugin reload; then docs.` / `Let me inspect final snippets quickly …` |
| t10s15 | mixed 0.63 | hard | `To save turns, call … and simultaneously read policy doc sections …` / `Let's first discover provider.` |
| t10s17 | mixed 0.54 | soft（尾部短英文） | `First read policy lines …; maybe lines around for text.` / `Then patch.` |
| t10s19 | mixed 0.47 | soft（尾部短英文） | `Good.` / `Let's patch .` |
| t13s1 | mixed 0.36 | hard | `Let's proceed stepwise.` / `First, theme tokens + react- check.` |
| t13s4 | mixed 0.51 | soft（整体 mixed） | `写完整。` / `开始写。` |
| t13s9 | mixed 0.41 | hard | `For glass blur and background.` / `Let me write.` |
| t13s28 | mixed 0.58 | soft（整体 mixed） | `Test for apply unaffected.` / `Now write .` |
| t15s8 | zh 0.93 | hard | `Not needed.` / `Let me do the thumbnail + .` |

结论：新增 hard 触发都是中文为主、尾部出现英文句的真实漂移；soft 触发也都有英文尾部或整体中英混合。抽检中没有看到仅由代码/JSON/JSX 触发的样本。

### 长文本与旧样本复核

- 贴出的约 5.5 万字符思考（`t13s24` 正文去掉末尾问题）：V4 判 `en`，`zhScore=0.286`，`han=622`，`enWords=1553`，`proseTokens=2175`，`firstEn=false`，`tailEn=true`，`hardDrift=true`。
- `t13s38`：V4 判 `en`，`zhScore=0.104`，`han=56`，`enWords=483`，`proseTokens=539`，`firstEn=false`，`tailEn=true`，`hardDrift=true`。其尾部是 `Good sign: … Let me fix tests.` 等英文句。
- 因此，先前“这两步是代码噪声造成误判”的判断撤回；正确说法是：这些推理在中文开头后实际切换到了英文，V3 判 en 属真阳性。V4 的代码清洗在纯中文夹代码/JSX/key 列表的合成样本上验证有效（`CODE_ZH`、`KEY_ZH`、`QUOTED_EN` 均判 zh 且无 hard/soft），但不会把这些真实英文样本改判。
- `zh_hard` 回归集 10/10 判 zh、hard/soft 均为 0；`f4_misses` 39/39 仍判 en。

## 代价与风险

- **纠正频率上升**：本窗口反事实回放从 29 增至 43（+14），漂移段 11→13。原因是更早发现尾部英文（9 个新增 hard）以及 drift 恢复仍需连续 2 步高置信中文。
- **额外锚成本**：每个 turn 首个请求最多多一次 18-token 短锚；本窗口总量未增加，但轮次短、周期锚重合少的会话会增加；可能影响 prompt cache。
- **提示词压缩（2026-12-31 追加；后续真实 A/B 见 [prompt-compression-ab.md](prompt-compression-ab.md)）**：`STRONG_TEXT` 93→38 tokens/请求、`TRAILING_TEXT_SHORT` 17→18 tokens/次；按本报告旧回放动作估算，1.2.3 窗口固定层 196×38=7,448、注入层 60×18+43×44=2,972，合计 10,420 tokens（压缩前 21,140）。旧动作数来自压缩前事件；提示词改写后模型行为可能变化，真实效果以该 A/B 报告为准。
- **启发式仍可能误判**：尾部短英文、领域术语、引用/代码残留、超长英文历史；低置信度 hold 会减少小样本误报，但也可能延迟短英文漂移的处理。
- **本报告是反事实回放**：没有该会话的 `traceFile` 真实注入记录；后续另做了 24 次隔离 eval 小规模真实 A/B（修复前 18 次 + 修复后 6 次，见 [prompt-compression-ab.md](prompt-compression-ab.md)），但每组每臂仅 3 次，仍不能当作发布依据。
- **未生效**：本地源码已是 1.2.3，但当前 DSH 运行实例未重启/未重载，仍是已装入的 1.2.2 代码；需要插件重载或重启 DSH 后 1.2.3 才生效。
- **提交/发布状态**：本记录所属的 1.2.3 改动与文档更新已写入本地工作区；实际发布与 tag 状态以 npm registry 和 GitHub Releases 为准。

## 建议下一步

1. 重载插件（或在方便时重启 DSH），在真实会话中测试 1.2.3 设置面板与注入；建议临时配置 `traceFile` 采集真实 `inject` 记录。
2. 做更大规模的真实 A/B：对比 1.2.2 与 1.2.3 的纠正率、漂移恢复步数、误纠正（用户手动标注），并据此评估是否需要继续收紧或放宽尾部检测。
3. 若真实数据表明纠正过频：优先收紧 `tailEn`（例如要求末句 ≥8 词或最后三句中的连续英文）或降低 drift 期纠正频率，而不是放宽代码清洗。
4. 回滚基线：1.2.2 提交 `1d03a17` / tag `v1.2.2` 仍保留。
