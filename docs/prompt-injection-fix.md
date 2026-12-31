# 1.2.4 提示词注入通道修复记录（1.2.3 回归）

## 结论

- **1.2.3 的注入通道改错了位置**：1.2.3 合并版把 `llm/stream` 的短锚/【语言纠正】追加到 `clone.system`，注释写的是“请求级 system 末尾”。但 DSH 0.4.0-rc.2 的主循环请求**没有 `options.system`**（系统提示以 system 消息放在 `messages` 开头）；`@deepseek-ai/dsh-llm-pi-ai` 的 `splitSystemPrompt()` 会把 `options.system` 与开头 system 消息拼成 `systemPrompt`，顺序是 `[options.system, ...leading system messages]`——**`options.system` 实际位于系统提示最前面，而不是尾部**。动态纠正因此离当前步骤最远，模型基本忽略。
- **1.2.4 修复**：不再写 `options.system`，改为在克隆请求的 `messages` 末尾追加一条临时 `system` 消息（`{ role:'system', content:[{type:'text',text}], source:{kind:'system-prompt'} }`），然后 `ctx.llm.stream(clone)`。不改原 `options`/原 `messages`/session 日志，不产生 user 消息。DSH 适配器对支持 mid-conversation system 的模型发送原生尾部 system；不支持的模型（如本机 `deepseek-flash`）转为末尾 `<system-reminder>` 消息，接近旧版末尾提醒的强度。
- **1.2.4 同时恢复固定强段约束**：`STRONG_TEXT` 重新加入“不得用英文短句起句、过渡或总结”“发现自己在用英文，立即改回中文”（52 → 84 字，估算 38 → 67 tokens/请求）。
- **不是用户设置问题**：该会话所在 profile 的 `cordis.patch.yml` 没有 `dsh-zh-yayan` 覆盖项，生效的是默认 `trailingNeutral: auto`、`trailingReminder: stream`；已安装 `dsh-zh-yayan@1.2.3`，`index.js` 与 1.2.3 源码哈希一致（`e3321454…`）；DSH 为 0.4.0-rc.2。
- 用户明确要求英文的识别（`englishRequested`）只由真人 `user/message`（`source.kind === 'user'`）更新；该会话全部真人消息为中文，重放结果 `englishRequested=false`。

## 真实会话证据（`session-d8645b9d-716c-44f2-8101-55a236398af6`）

1. 会话的 7 条 `system/message` 中，12-31 10:48 出现 `zh-yayan:strong` 文本替换为新压缩强段；14:02 DSH 重启并加载 profile 中 14:00 安装的 1.2.3 包（实体目录、哈希与 1.2.3 源码一致），之后注入通道变为 `clone.system`。
2. 用 1.2.3 的 `detectV4`/`createTracker` 按真实事件顺序重放该会话：
   - 16:50:06、16:50:45、16:51:29、16:51:57、16:52:29 等步的下一请求动作均为 `correct`（`DRIFT` 状态持续）；
   - 但实际下一段 reasoning 仍为英文/混合（16:50:45 en、16:51:29 en、16:51:57 mixed、16:52:29 en）；
   - 说明检测与决策仍在工作，问题是纠正提醒被放到 system 提示开头后约束力失效，而不是“没有触发”。
3. 语言统计（`detectV4`；分母为有自然语言内容的 reasoning 步）：

| 范围 | reasoning 步 | 英文 | 英文占比 | hardDrift | hard 占比 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 12-31 14:02 前（1.2.3 旧包/user 注入期） | 38 | 2 | 5% | 6 | 16% |
| 12-31 14:02 后（1.2.3 新包/system 开头注入期） | 170 | 30 | 18% | 53 | 31% |
| 其中 T26（16:20–16:36） | 25 | 9 | 36% | 13 | 52% |
| 其中 T27（16:49–16:53） | 5 | 3 | 60% | 4 | 80% |

同期 `session-94ebc2e5…`：14:02 前 5%（2/42）→ 后 43%（35/82）；当前主会话 14:02 后也出现大量英文步（主要发生在本轮排查的长上下文推理中）。这些对比有时间窗/任务差异，不能单独作因果证明，但方向与注入位置错误一致。

4. `d8645` 的 `request/header` 与 `request/context` 显示模型全程为 `deepseek-flash`（reasoningEffort high），不是模型切换导致。其上下文长期英文资料密集（CJK/英数混合），属于旧版末尾 user 提醒曾能拉回、新版 system 开头提醒失效的场景。

## DSH 0.4.0-rc.2 请求结构（源码核对）

- `dsh-agent-loop/src/agent.ts` 构造主循环请求（739–746 行）：

```js
const request = markAgentLoopRequest(Object.freeze({
  ...header.config,
  messages: boundaryMessages,
  toolHistory: session.toolHistory(),
  ...(header.tools !== undefined ? { tools: header.tools } : {}),
  sessionId: this.session.id,
  signal,
}));
```

没有 `system` 字段；system prompt 是 `messages` 开头的一条 system 消息（`system/message` 事件）。

- `dsh-llm-pi-ai/src/context.ts` 的 `splitSystemPrompt()`（122–131 行）：

```js
const text = [options.system];
let end = 0;
for (const message of options.messages) {
  if (message.role !== 'system') break;
  text.push(systemText(message.content));
  end++;
}
const systemPrompt = text.filter(Boolean).join('\n\n');
```

因此 1.2.3 的 `clone.system = text` 实际被合并到 systemPrompt 的最前面（`options.system` 在 leading system 消息之前），而不是末尾。

- 同文件 `appendSharedHistory()`（190–215 行）：非开头的 system 消息若模型不支持 mid-conversation system，会被包成 `user` 角色的 `<system-reminder>`；这正是 1.2.4 放在 `messages` 末尾的 system 消息在 `deepseek-flash` 上走到的路径。

## 代码改动

1.2.3（问题版本）的 `llm/stream` 关键片段：

```js
const system = typeof options.system === 'string' ? options.system : '';
const clone = Object.assign({}, options);
clone.system = system ? `${system}\n${text}` : text;
clone[ZH_SKIP] = true;
```

1.2.4：

```js
if (!Array.isArray(options.messages)) return next();
const messages = options.messages.slice();
messages.push({
  role: 'system',
  id: `zh-yayan-reminder-${randomUUID()}`,
  content: [{ type: 'text', text }],
  source: { kind: 'system-prompt' },
});
const clone = Object.assign({}, options);
clone.messages = messages;
clone[ZH_SKIP] = true;
```

其它条件不变：`options.purpose` 非空跳过、无 `sessionId` 跳过、`ZH_SKIP`/`AsyncLocalStorage` 防重入、fail-open、不写 session/UI/历史。自测断言从“读取 `clone.system` 尾部”改成“读取 `clone.messages` 末尾的临时 system 消息”，并断言原 `messages`/原 `options` 不变、末尾消息 `role/source/id` 正确、`messages` 非法时 fail-open。

## 1.2.3 旧 A/B 的盲区

- 旧 A/B（2026-12-31，`research/yayan-eval/runs/inject-ab/`）只用了 `deepseek-v4.1-flash`，且 `induce-en` 未触发真实漂移，所以没有测到“真实漂移时 system 级纠正”的效果。
- 旧 A/B 把新注入实现描述为“system 尾追加”，但隔离 harness 没有覆盖 DSH 主循环 `messages` 与 pi-ai `splitSystemPrompt` 的真实合并顺序；实际 DSH 中 `options.system` 落在 systemPrompt 最前。
- `induce-noreq` 暴露的 `isExplicitEnglishRequest` 词形缺口已修，与本回归无关。

## 1.2.4 隔离验证（DSH 0.4.0-rc.2 + deepseek-flash，high reasoning）

环境：`research/yayan-eval` 隔离 `DSH_HOME`；profile `eval-inject-head`（旧行为：`clone.system` + 52 字强段，等价 1.2.3 注入路径）与 `eval-inject-124`（1.2.4：`messages` 末尾 system + 84 字强段）；两臂均 `deepseek-flash`。任务：`default-cn`（6 文件链）与 `task-long`（10 文件链），每臂各 3 次，共 **12 次**。

| 任务 | 臂 | 成功（KEY 全对） | 有效 reasoning 步 | 中文 / 英文 / skip | hardDrift | 纠正次数 |
| --- | --- | ---: | ---: | --- | ---: | ---: |
| default-cn | head | 3/3 | 14 | 14 / 0 / 3 | 0 | 0 |
| default-cn | tail（1.2.4） | 3/3 | 21 | 21 / 0 / 0 | 0 | 0 |
| task-long | head | 3/3 | 22（+2 skip） | 22 / 2 / 2 | 2（2 次 run） | 10（1 次 run） |
| task-long | tail（1.2.4） | 3/3 | 23 | 23 / 0 / 0 | 0 | 0 |

- 旧臂 38 个有效 reasoning 步中 2 步英文（约 5%），均出现在长任务首步（hard），随后被纠正回中文；新臂 44 个有效 reasoning 步全部中文。
- 短任务两臂均全中文；所有 12 次运行均正确输出全部 KEY；新臂在真实 DSH 0.4.0-rc.2 的 `llm/stream`/pi-ai 适配器路径上成功注入且无调用错误。
- 限制：每臂每任务仅 3 次，两臂同时存在“强段 52→84 字”的差异，不能把差异只归因于通道；`deepseek-flash` 输出随机性较大；隔离短/长任务未复现用户长会话的 140K 上下文漂移，因此不能声称“已彻底解决所有真实漂移”，只能确认通道修复在真实适配器上生效且未退化。需要在用户主实例重装/重载 1.2.4 后再做线上观察。

## 限制与后续

1. 本修复依赖 DSH 适配器对“末尾 system 消息”的转换：支持 mid-convo system 的模型收到原生 system；不支持的模型收到末尾 `<system-reminder>`（本机 `deepseek-flash` 属于后者）。若未来 DSH 改变该转换行为，需要重新核对。
2. 临时提醒仍不落 session 日志，重放/重建请求不含它；换来的请求级临时约束不是历史事实。
3. `STRONG_TEXT` 恢复到 84 字/≈67 tokens 后，固定层成本上升（此前 52 字/≈38）；设置面板与 README 的成本表已同步。
4. 主 DSH 需重装 1.2.4 并重载插件/重启后生效；旧 1.2.3 仍会在 `options.system` 开头提醒，建议升级。

## 产物

- 插件源码、自测、README、CHANGELOG：仓库根目录
- 隔离 profile：`research/yayan-eval/home/profiles/eval-inject-head`、`eval-inject-124`
- 原型：`research/yayan-eval/proto-inject-new`（旧 system 开头）、`proto-inject-124`（1.2.4 修复）
- 运行结果：`research/yayan-eval/runs/inject-124/`（12 个 ndjson；`head-*` / `tail-*`）
- 注入轨迹：`research/yayan-eval/trace-inject-head.jsonl`、`trace-inject-124.jsonl`
- 真实会话原始日志：`~/.dsh/sessions/--home-arthur-…--/session-d8645b9d-716c-44f2-8101-55a236398af6/session.v4.jsonl.zstd`
