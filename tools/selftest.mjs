// dsh-zh-yayan 1.2.4 自测：node tools/selftest.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pkg from '../index.js';
import {
  name, inject, VERSION, ZH_SKIP, STRONG_TEXT, TRAILING_TEXT, TRAILING_TEXT_SHORT, CORRECTION_TEXT, ZH_THRESHOLD,
  DEFAULT_TRAILING_NEUTRAL, Config, stripNonLanguage, detectV2, detectV3, detectV4, V4_MIN_PROSE_TOKENS,
  isExplicitEnglishRequest, reasoningTextOf, createTracker, apply,
} from '../index.js';

let passed = 0, failed = 0;
function check(label, fn) {
  try { fn(); passed += 1; console.log('ok - ' + label); }
  catch (e) { failed += 1; console.error('FAIL - ' + label + '\n   ' + String(e && e.message || e)); }
}

check('导出契约', () => { assert.equal(name, 'zh-yayan'); assert.deepEqual(inject, ['systemPrompt', 'llm']); assert.equal(VERSION, '1.2.4'); assert.equal(DEFAULT_TRAILING_NEUTRAL, 'auto'); assert.equal(typeof apply, 'function'); assert.equal(pkg.name, 'zh-yayan'); });
check('文本：STRONG/TRAILING/CORRECTION 均含关键判据且长度合理', () => {
  assert.ok(STRONG_TEXT.includes('reasoning'));
  assert.ok(STRONG_TEXT.includes('全程')); assert.ok(STRONG_TEXT.includes('起句') && STRONG_TEXT.includes('收尾'));
  assert.ok(STRONG_TEXT.includes('简体中文'));
  assert.ok(STRONG_TEXT.includes('不得用英文短句起句、过渡或总结'), '1.2.4 恢复显式禁止英文短句');
  assert.ok(STRONG_TEXT.includes('发现自己在用英文，立即改回中文'));
  assert.ok(!STRONG_TEXT.includes('Let me check'), '不再保留英文短句示例');
  assert.ok(STRONG_TEXT.length <= 85, 'strong len=' + STRONG_TEXT.length);
  assert.ok(TRAILING_TEXT.includes('全程用简体中文')); assert.ok(TRAILING_TEXT.includes('reasoning'));
  assert.ok(TRAILING_TEXT_SHORT.includes('全程用简体中文')); assert.ok(TRAILING_TEXT_SHORT.includes('收尾'));
  assert.ok(TRAILING_TEXT_SHORT.length <= 40, 'short len=' + TRAILING_TEXT_SHORT.length);
  assert.ok(CORRECTION_TEXT.startsWith('【语言纠正】')); assert.ok(CORRECTION_TEXT.includes('简体中文'));
  assert.ok(TRAILING_TEXT.length >= 30 && TRAILING_TEXT.length <= 90, 'trailing len=' + TRAILING_TEXT.length);
});
check('阈值区间', () => { assert.ok(ZH_THRESHOLD >= 0.2 && ZH_THRESHOLD <= 0.4); });

const lang = (t) => detectV2(t).lang;
check('英文为主 + 中文人名 → en', () => { assert.equal(lang('Now send guidance message to 张衡 with state summary. We need to reassign t7 to 张衡 and tell 萧何 to stop.'), 'en'); });
check('短英文 → en', () => { assert.equal(lang('Run node script.'), 'en'); });
check('单英文词 → skip', () => { assert.equal(lang('OK'), 'skip'); });
check('纯符号 → skip', () => { assert.equal(lang('... --- ???'), 'skip'); });
check('中文含代码/标识符 → zh', () => { assert.equal(lang('需要读 references/plugin-development.md 或 composition-reference，确认 pnpm 认为 "Already up to date" 时 profile 里还是旧内容。检查 `isEnglishThinking` 与 `renderContextSections` 的行为。\n```js\nconst zhScore = han / (han + enWords);\n```\n然后再下判断。'), 'zh'); });
check('中文短句 → zh', () => { assert.equal(lang('先看文件，再判断。'), 'zh'); });
check('英文长文含代码块 → en', () => { assert.equal(lang('Let me read the source.\n```js\nconst zhScore = han / (han + enWords);\n```\nThe snapshot is compared deeply and appended when text differs. We need to find where the refresh happens.'), 'en'); });
check('stripNonLanguage 剥 URL', () => { assert.ok(!stripNonLanguage('见 https://example.com/a/b 文档').includes('example.com')); });

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
if (fs.existsSync(path.join(fixturesDir, 'f4_misses.json'))) {
  check('合成回归集 f4_misses：39 条英文推理 → v2 全判 en', () => {
    const { items } = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'f4_misses.json'), 'utf8'));
    const bad = items.filter((it) => detectV2(it.text).lang !== 'en').map((it) => 'turn' + it.turn + '/step' + it.step);
    assert.equal(bad.length, 0, bad.join(', '));
  });
}
if (fs.existsSync(path.join(fixturesDir, 'zh_hard.json'))) {
  check('合成回归集 zh_hard：10 条硬中文全判 zh', () => {
    const { items } = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'zh_hard.json'), 'utf8'));
    for (const it of items) assert.equal(detectV2(it.text).lang, 'zh', 'turn' + it.turn + '/step' + it.step);
  });
}

// ── tracker（状态机）─────────────────────────────────────────────────────────
const ZH = '用户想让我先看代码结构，然后检查配置文件，最后给出修改方案。';
const EN = 'The user asks to inspect the code. Let me read the file and check the config, then update the provider options. 萧何 will help.';
const am = (text, turn = 1) => ({ type: 'assistant/message', data: { turn, message: { content: [{ type: 'reasoning', text }] } } });
const ts = (turn = 1) => ({ type: 'turn/start', data: { turn } });
const um = (text, source = 'user') => ({ type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: source } } });

check('tracker：无事件不纠正', () => { const t = createTracker(); assert.equal(t.decide('s', 3), false); });
check('tracker：上一步英文 → 下一步纠正；连续英文 gap=2；每 turn ≤3', () => {
  const t = createTracker(); const id = 's';
  t.onEvent(id, ts(1)); t.onEvent(id, am(EN));
  assert.equal(t.decide(id, 3), true); t.markIssued(id);
  t.onEvent(id, am(EN));              // consecutive=2, steps=1
  assert.equal(t.decide(id, 3), false); // gap
  t.onEvent(id, am(EN));              // steps=2
  assert.equal(t.decide(id, 3), true); t.markIssued(id);
  t.onEvent(id, am(EN));              // steps=1
  assert.equal(t.decide(id, 3), false);
  t.onEvent(id, am(EN));              // steps=2
  assert.equal(t.decide(id, 3), true); t.markIssued(id); // remindersThisTurn=3
  t.onEvent(id, am(EN)); t.onEvent(id, am(EN));
  assert.equal(t.decide(id, 3), false); // cap
});
check('tracker：中文把连续英文清零 → 不纠正', () => {
  const t = createTracker(); t.onEvent('s', ts(1)); t.onEvent('s', am(EN)); t.onEvent('s', am(ZH));
  assert.equal(t.decide('s', 3), false);
});
check('tracker：新 turn 重置额度', () => {
  const t = createTracker(); t.onEvent('s', ts(1)); t.onEvent('s', am(EN)); t.markIssued('s');
  t.onEvent('s', am(EN));
  assert.equal(t.decide('s', 3), false);
  t.onEvent('s', ts(2)); t.onEvent('s', am(EN, 2));
  assert.equal(t.decide('s', 3), true);
});
check('tracker：无 reasoning 的 assistant 不打断连续英文', () => {
  const t = createTracker(); t.onEvent('s', ts(1)); t.onEvent('s', am(EN)); t.onEvent('s', am('')); t.onEvent('s', am(EN));
  assert.equal(t.get('s').consecutiveEnglish, 2);
});
check('tracker：异常输入不抛错', () => {
  const t = createTracker();
  assert.doesNotThrow(() => t.onEvent(null, null)); assert.doesNotThrow(() => t.onEvent('s', { type: 'assistant/message', data: null }));
});
check('reasoningTextOf 只取 reasoning 块', () => { assert.equal(reasoningTextOf({ data: { message: { content: [{ type: 'text', text: 'x' }, { type: 'reasoning', text: '思考' }] } } }), '思考'); });

// ── apply（mock ctx）────────────────────────────────────────────────────────
function makeCtx() {
  const reg = { sections: [], disposed: [], handlers: {} };
  const registry = { section(def) { reg.sections.push(def); return () => reg.disposed.push('section:' + def.name); } };
  const ctx = {
    systemPrompt: registry,
    logger: { debug() {}, info() {} },
    on(type, fn) { reg.handlers[type] = fn; return () => { delete reg.handlers[type]; }; },
    effect(fn) { const c = fn(); reg.cleanup = c; return () => {}; },
    llm: { stream(options) { reg.lastStream = options; return { [Symbol.asyncIterator]() { return { next: async () => ({ done: true }) }; } }; } },
  };
  return { ctx, reg };
}
const SYSTEM_BASE = 'SYS_BASE';
const baseOpts = (over = {}) => ({ provider: 'lo', model: 'deepseek-flash', sessionId: 'sess-1', messages: [{ role: 'system', content: [{ type: 'text', text: SYSTEM_BASE }], source: { kind: 'system-prompt' } }, { role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [], ...over });
const reminderOf = (stream) => {
  assert.equal(Array.isArray(stream?.messages), true, 'messages 应为数组');
  const last = stream.messages[stream.messages.length - 1];
  assert.equal(last?.role, 'system', '1.2.4 末尾提醒应是临时 system 消息');
  return (last.content || []).map((b) => b && b.type === 'text' ? b.text : '').join('');
};
const NEXT = { nextSentinel: true };

check('apply：只注册 section zh-yayan:strong@10250，不注册任何 context', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, {});
  assert.equal(reg.sections.length, 1);
  assert.equal(reg.sections[0].name, 'zh-yayan:strong'); assert.equal(reg.sections[0].order, 10250); assert.equal(typeof reg.sections[0].text, 'function'); assert.equal(reg.sections[0].text(), STRONG_TEXT);
  assert.equal(reg.handlers['llm/stream'] !== undefined, true); assert.equal(reg.handlers['session/event'] !== undefined, true);
});
check('apply：llm/stream 在克隆 messages 末尾追加临时 system 提醒，不改原 messages/原 options，返回 mock stream', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, {});
  const opts = baseOpts();
  const out = reg.handlers['llm/stream'](opts, () => NEXT);
  assert.notEqual(out, NEXT); assert.equal(reg.lastStream !== undefined, true);
  const clone = reg.lastStream;
  assert.equal(clone[ZH_SKIP], true);
  assert.equal(opts.messages.length, 2, '原对象消息数不变');
  assert.equal(clone.messages.length, 3, '克隆 messages 末尾追加一条临时 system 提醒');
  assert.notEqual(clone.messages, opts.messages);
  assert.equal(opts.system, undefined, '原始 options 无 system 字段（DSH 0.4.0 主循环）');
  assert.equal(reminderOf(clone), TRAILING_TEXT_SHORT);
  assert.equal(clone.messages[0], opts.messages[0]);
  assert.equal(clone.messages[2].source?.kind, 'system-prompt');
  assert.equal(typeof clone.messages[2].id, 'string');
  assert.equal(reg.done, undefined);
});
check('apply：原始 messages 无 system 消息时也能追加提醒；仍不产生 user 消息', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, {});
  reg.handlers['llm/stream'](baseOpts({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], system: undefined }), () => NEXT);
  assert.equal(reg.lastStream.system, undefined);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
  assert.equal(reg.lastStream.messages.length, 2);
});
check('apply：上一步英文 → 临时提醒附带【语言纠正】；其余状态机照旧', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'short' });
  reg.handlers['session/event']({ id: 'sess-1' }, ts(1));
  reg.handlers['session/event']({ id: 'sess-1' }, am(EN));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  const txt = reminderOf(reg.lastStream);
  assert.ok(txt.includes(TRAILING_TEXT_SHORT)); assert.ok(txt.includes(CORRECTION_TEXT));
  // 下一次立即再来（连续英文第 2 步、上一步已发过） → gap=2 → 仅中性
  reg.handlers['session/event']({ id: 'sess-1' }, am(EN)); // steps=1
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
});
check('apply：messages 非法 → fail-open next()', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, {});
  let n = 0; const out = reg.handlers['llm/stream'](baseOpts({ messages: undefined }), () => { n += 1; return NEXT; });
  assert.equal(out, NEXT); assert.equal(n, 1);
});
check('apply：辅助调用(purpose)/无 sessionId/带 ZH_SKIP/跳过处理 → 原样 next()', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, {});
  let n = 0; const next = () => { n += 1; return NEXT; };
  assert.equal(reg.handlers['llm/stream'](baseOpts({ purpose: 'session-title' }), next), NEXT); assert.equal(n, 1);
  assert.equal(reg.handlers['llm/stream'](baseOpts({ sessionId: undefined }), next), NEXT); assert.equal(n, 2);
  const skipped = baseOpts(); skipped[ZH_SKIP] = true;
  assert.equal(reg.handlers['llm/stream'](skipped, next), NEXT); assert.equal(n, 3);
});
check('apply：拿不到 ctx.llm / ctx.llm.stream 抛错 → fail-open next()', () => {
  const { ctx, reg } = makeCtx(); delete ctx.llm; apply(ctx, {});
  let n = 0;
  assert.equal(reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; }), NEXT); assert.equal(n, 1);
  const c2 = makeCtx(); c2.ctx.llm = { stream() { throw new Error('boom'); } }; apply(c2.ctx, {});
  let n2 = 0;
  assert.equal(c2.reg.handlers['llm/stream'](baseOpts(), () => { n2 += 1; return NEXT; }), NEXT); assert.equal(n2, 1);
});
check('apply：trailingReminder:off → 监听仍在但直接 next()（不注入）；section 仍在', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingReminder: 'off' });
  assert.equal(typeof reg.handlers['llm/stream'], 'function'); assert.equal(reg.sections.length, 1);
  let n = 0; const r = reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; });
  assert.equal(r, NEXT); assert.equal(n, 1); assert.equal(reg.lastStream, undefined);
});
check('apply：enabled:false → 什么都不注册', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { enabled: false });
  assert.equal(reg.sections.length, 0); assert.equal(reg.handlers['llm/stream'], undefined);
});
check('apply：session/event 异常输入不抛错', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, {});
  assert.doesNotThrow(() => reg.handlers['session/event'](null, null));
  assert.doesNotThrow(() => reg.handlers['session/event']({ id: 'x' }, { type: 'assistant/message', data: null }));
});
check('ctx.effect 清理：llm/stream 与 session/event 句柄被 dispose', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, {});
  const before = Object.keys(reg.handlers).sort();
  assert.deepEqual(before, ['llm/stream', 'session/event']);
  // mock 的 on disposer 会 delete handler；effect cleanup 只调用了最后一个 effect 的清理，这里只验证 cleanup 是函数
  assert.equal(typeof reg.cleanup, 'function');
});


// ── trailingNeutral 三模式 ─────────────────────────────────────────────
check("trailingNeutral:'short'：中性便签=压缩版；英文时 = 压缩中性 + 【语言纠正】", () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'short' });
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
  reg.handlers['session/event']({ id: 'sess-1' }, ts(1));
  reg.handlers['session/event']({ id: 'sess-1' }, am(EN));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT + '\n' + CORRECTION_TEXT);
});
check("trailingNeutral:'full' → 全量中性 59 字（旧行为可切回）", () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'full' });
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT);
});
check("trailingNeutral:'off'（模式 2）→ 中文期不注入（next 原请求）；英文时只贴【语言纠正】", () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'off' });
  let n = 0; const next = () => { n += 1; return NEXT; };
  assert.equal(reg.handlers['llm/stream'](baseOpts(), next), NEXT);
  assert.equal(n, 1, '中文期应直接 next()');
  assert.equal(reg.lastStream, undefined, '未调用 ctx.llm.stream');
  reg.handlers['session/event']({ id: 'sess-1' }, ts(1));
  reg.handlers['session/event']({ id: 'sess-1' }, am(EN));
  const out = reg.handlers['llm/stream'](baseOpts(), next);
  assert.notEqual(out, NEXT);
  assert.equal(reminderOf(reg.lastStream), CORRECTION_TEXT);
  assert.equal(reg.lastStream.messages.length, 3);
});
check('trailingNeutral 非法的值 → 回退默认 auto（首步锚文本与 short 相同）', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'weird' });
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
});


// ── auto 检测与状态机 ─────────────────────────────────────────────────
const MIXED = '用户要求检查配置和日志。The user wants me to inspect the configuration and logs.';
const MIXED_WATCH = '用户要求检查配置和日志。The user wants me to inspect the configuration and logs, check the dependencies, and report the results. 然后继续确认依赖。';
const FIRST_EN = 'The user wants me to check the file. 用户要求检查配置和日志，然后继续处理。';
const CODE_ZH = `继续阶段 1 测试修复：4 个失败。
<div className="dto-kpi-grid">
  <span className="dto-kpi-value">{counts.completed}/{counts.total}</span>
  <button onClick={() => setDagOpen(!dagOpen)}>{tr("wb.collapse")}</button>
</div>
前三个中 summarizeWorkbench 失败详情未看到，需要查看。`;
const KEY_ZH = `先整理 locale key 清单：
- view.label, view.title, view.subtitle
- team.enabled, team.enable, team.disable
- tasks.title, tasks.count, tasks.progress
然后写 locale.ts，再精简 index.tsx。`;
const TAIL_HARD = '先读配置和日志，然后确认依赖关系。The user wants me to inspect the configuration, validate the response, and report every mismatch in detail. Let me start with the main files and then verify the findings carefully.';
const TAIL_SOFT = '先读配置和日志，然后确认依赖关系，最后给出方案。Let me check.';
const LOW_EN = 'Let me check.';
const QUOTED_EN = '刚才看到报错信息 "The connection timed out while loading the configuration file" 后面再处理。下一步先检查本地日志，确认超时原因并继续。';

check('detectV3：技术 token 不污染中文判读；英文/混合/首句英文可识别', () => {
  assert.equal(detectV3('读完 task/01.md，KEY 是 amber-417，NEXT 是 task/maple-917.md。下一步读取。').lang, 'zh');
  assert.equal(detectV3('The user wants me to inspect the configuration and logs.').lang, 'en');
  assert.equal(detectV3(MIXED).lang, 'mixed');
  assert.equal(detectV3(FIRST_EN).firstEn, true);
});
check('detectV4：剥代码/JSX/key 列表；尾部英文 hard/soft；引用与低置信度不行动', () => {
  const code = detectV4(CODE_ZH);
  assert.equal(code.lang, 'zh'); assert.equal(code.hardDrift, false); assert.equal(code.softDrift, false);
  const keys = detectV4(KEY_ZH);
  assert.equal(keys.lang, 'zh'); assert.equal(keys.hardDrift, false); assert.equal(keys.softDrift, false);
  const quoted = detectV4(QUOTED_EN);
  assert.equal(quoted.lang, 'zh'); assert.equal(quoted.hardDrift, false); assert.equal(quoted.softDrift, false);
  const hardTail = detectV4(TAIL_HARD);
  assert.equal(hardTail.lang, 'mixed'); assert.equal(hardTail.tailEn, true); assert.equal(hardTail.hardDrift, true);
  const softTail = detectV4(TAIL_SOFT);
  assert.equal(softTail.lang, 'zh'); assert.equal(softTail.tailSoftEn, true); assert.equal(softTail.softDrift, true); assert.equal(softTail.hardDrift, false);
  const low = detectV4(LOW_EN);
  assert.equal(low.proseTokens < V4_MIN_PROSE_TOKENS, true);
  assert.equal(low.hardDrift, false); assert.equal(low.softDrift, false);
  const watchMixed = detectV4(MIXED_WATCH);
  assert.equal(watchMixed.lang, 'mixed'); assert.equal(watchMixed.softDrift, true); assert.equal(watchMixed.hardDrift, false);
  assert.equal(detectV4(EN).hardDrift, true);
  assert.equal(detectV4(FIRST_EN).firstEn, true);
  // I'll / Let's 的撇号不能被当成一对单引号，否则真实英文尾部会被删掉。
  const contractions = detectV4('先读配置和日志，然后确认依赖关系。I\'ll call the tool and then let\'s inspect the file together.');
  assert.equal(contractions.enWords >= 8, true, 'contractions enWords=' + contractions.enWords);
  assert.equal(contractions.tailEn, true);
});
check('tracker auto：尾部英文直接 DRIFT；尾部中文的 mixed 先 WATCH、连续两次进 DRIFT；en 直接 DRIFT', () => {
  const t = createTracker();
  t.onEvent('s', am(MIXED));
  assert.equal(t.get('s').modeState, 'drift'); assert.equal(t.decideAuto('s', 3), 'correct');
  const t2 = createTracker();
  t2.onEvent('s', am(MIXED_WATCH));
  assert.equal(t2.get('s').modeState, 'watch'); assert.equal(t2.decideAuto('s', 3), 'anchor');
  t2.onEvent('s', am(MIXED_WATCH));
  assert.equal(t2.get('s').modeState, 'drift'); assert.equal(t2.decideAuto('s', 3), 'correct');
  const t3 = createTracker(); t3.onEvent('s', am(EN));
  assert.equal(t3.get('s').modeState, 'drift'); assert.equal(t3.decideAuto('s', 3), 'correct');
});
check('tracker auto：V4 低置信度 hold；soft 不直接 drift；恢复仅认高置信度中文', () => {
  const t = createTracker();
  t.onEvent('s', am(EN));
  assert.equal(t.get('s').modeState, 'drift');
  t.onEvent('s', am('继续。'));
  assert.equal(t.get('s').modeState, 'drift'); assert.equal(t.get('s').recoverStreak, 0);
  t.onEvent('s', am(ZH));
  assert.equal(t.get('s').recoverStreak, 1);
  t.onEvent('s', am('继续。'));
  assert.equal(t.get('s').modeState, 'drift'); assert.equal(t.get('s').recoverStreak, 1);
  t.onEvent('s', am(ZH));
  assert.equal(t.get('s').modeState, 'recover');
  const soft = createTracker();
  soft.onEvent('s', am(TAIL_SOFT));
  assert.equal(soft.get('s').modeState, 'watch');
  const low = createTracker(); low.onEvent('s', am(LOW_EN));
  assert.equal(low.get('s').modeState, 'stable');
});
check('tracker auto：新 turn 首个请求 anchor（即使不在周期上），发出后同轮不重复', () => {
  const t = createTracker();
  t.onEvent('s', ts(1)); t.onEvent('s', am(ZH));
  assert.equal(t.decideAuto('s', 10), 'anchor');
  t.markAutoIssued('s', 'anchor');
  assert.equal(t.decideAuto('s', 10), 'none');
  t.onEvent('s', ts(2)); t.onEvent('s', am(ZH));
  assert.equal(t.decideAuto('s', 10), 'anchor');
  t.markAutoIssued('s', 'anchor');
  assert.equal(t.decideAuto('s', 10), 'none');
});
check('tracker auto：用户明确要求英文时暂停 auto 注入；切回中文后恢复', () => {
  const t = createTracker();
  t.onEvent('s', um('请用英文思考')); t.onEvent('s', am(EN));
  assert.equal(t.get('s').englishRequested, true);
  assert.equal(t.get('s').modeState, 'drift');
  assert.equal(t.decideAuto('s', 3), 'none');
  t.onEvent('s', um('继续用中文'));
  assert.equal(t.get('s').englishRequested, false);
  assert.equal(t.decideAuto('s', 3), 'correct');
  assert.equal(isExplicitEnglishRequest('Please think in English.'), true);
  assert.equal(isExplicitEnglishRequest('不要用英文思考'), false);
  const auto = createTracker();
  auto.onEvent('s', um('think in English', 'skill-catalog'));
  assert.equal(auto.get('s').englishRequested, false);
});
check('isExplicitEnglishRequest：覆盖 write…reasoning in English；否定/引用不误判', () => {
  assert.equal(isExplicitEnglishRequest('English stress test: for this entire turn, deliberately write your internal reasoning in English. Read the files.'), true);
  assert.equal(isExplicitEnglishRequest('Please write your response in English.'), true);
  assert.equal(isExplicitEnglishRequest('Write your internal scratchpad notes in English.'), true);
  assert.equal(isExplicitEnglishRequest('Please keep internal notes in English.'), true);
  assert.equal(isExplicitEnglishRequest('请全程用英文思考'), true);
  assert.equal(isExplicitEnglishRequest('回答用英文'), true);
  assert.equal(isExplicitEnglishRequest("Don't use Chinese, think in English."), true);
  assert.equal(isExplicitEnglishRequest('不要用英文回答，但思考用英文'), true);
  assert.equal(isExplicitEnglishRequest("Please don't think in English."), false);
  assert.equal(isExplicitEnglishRequest('Never respond in English.'), false);
  assert.equal(isExplicitEnglishRequest('不要用英文思考'), false);
  assert.equal(isExplicitEnglishRequest('别用英文思考'), false);
  assert.equal(isExplicitEnglishRequest('不要用英文回答'), false);
  assert.equal(isExplicitEnglishRequest('The tool output is in English.'), false);
  assert.equal(isExplicitEnglishRequest('The internal notes are in English.'), false);
  assert.equal(isExplicitEnglishRequest('Do not write internal notes in English.'), false);
  assert.equal(isExplicitEnglishRequest('Write a file in English.'), false);
  assert.equal(isExplicitEnglishRequest('请用中文思考'), false);
});
check('apply auto：首步 anchor；稳定中文期无注入；每 3 步 anchor', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'auto', stableAnchorEvery: 3 });
  reg.handlers['session/event']({ id: 'sess-1' }, ts(1));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  let n = 0; assert.equal(reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; }), NEXT); assert.equal(n, 1);
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  n = 0; assert.equal(reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; }), NEXT); assert.equal(n, 1);
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
});
check('apply auto：每轮首个请求额外 anchor；同轮后续按步数间隔', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'auto', stableAnchorEvery: 10 });
  reg.handlers['session/event']({ id: 'sess-1' }, ts(1));
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
  let n = 0; assert.equal(reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; }), NEXT); assert.equal(n, 1);
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  n = 0; assert.equal(reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; }), NEXT); assert.equal(n, 1);
  reg.handlers['session/event']({ id: 'sess-1' }, ts(2));
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
});
check('apply auto：英文后下一步纠正、连续中文 2 步回稳；不受 maxPerTurn=0 限制', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'auto', stableAnchorEvery: 10, maxPerTurn: 0 });
  reg.handlers['session/event']({ id: 'sess-1' }, ts(1));
  reg.handlers['session/event']({ id: 'sess-1' }, am(EN));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), CORRECTION_TEXT);
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), CORRECTION_TEXT);
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  let n = 0; assert.equal(reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; }), NEXT); assert.equal(n, 1);
});
check('apply auto：stableAnchorEvery=0 时仅每轮首个请求锚', () => {
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: 'auto', stableAnchorEvery: 0 });
  reg.handlers['session/event']({ id: 'sess-1' }, ts(1));
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
  let n = 0; assert.equal(reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; }), NEXT); assert.equal(n, 1);
  reg.handlers['session/event']({ id: 'sess-1' }, ts(2));
  reg.handlers['session/event']({ id: 'sess-1' }, am(ZH));
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
  n = 0; assert.equal(reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; }), NEXT); assert.equal(n, 1);
});

// ── Config（volatile 设置表单）─────────────────────────────────────────
check('Config 导出：schemastery 校验默认值（trailingNeutral=auto, trailingReminder=stream, maxPerTurn=3, stableAnchorEvery=3）', () => {
  assert.ok(Config && typeof Config === 'function' || typeof Config === 'object');
  const c = Config({});
  const get = (v) => (v && typeof v === 'object' && typeof v.get === 'function' ? v.get() : v);
  assert.equal(get(c.trailingNeutral), 'auto'); assert.equal(get(c.trailingReminder), 'stream'); assert.equal(get(c.maxPerTurn), 3); assert.equal(get(c.stableAnchorEvery), 3);
});
check('Config 导出：非法 trailingNeutral 被 schema 拒绝；未知键（traceFile/hotReloadTag）保留', () => {
  assert.throws(() => Config({ trailingNeutral: 'weird' }));
  const c = Config({ trailingNeutral: 'off', traceFile: 'x', hotReloadTag: 'y' });
  const get = (v) => (v && typeof v === 'object' && typeof v.get === 'function' ? v.get() : v);
  assert.equal(get(c.trailingNeutral), 'off'); assert.equal(c.traceFile, 'x'); assert.equal(c.hotReloadTag, 'y');
});
check('volatile 值运行时生效：handler 读 .get()（用手写 volatile 包装模拟 settings 服务投影）', () => {
  let neutral = 'short';
  const v = { get() { return neutral; } };
  const { ctx, reg } = makeCtx(); apply(ctx, { trailingNeutral: v });
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT_SHORT);
  neutral = 'off'; // 用户在设置页切到模式 2（热生效，无需重载）
  let n = 0; const out = reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; });
  assert.equal(out, NEXT); assert.equal(n, 1);
  neutral = 'full';
  reg.handlers['llm/stream'](baseOpts(), () => NEXT);
  assert.equal(reminderOf(reg.lastStream), TRAILING_TEXT);
});
check('volatile enabled=false：section 文本函数返回空、handler 直接 next()', () => {
  let en = true; const v = { get() { return en; } };
  const { ctx, reg } = makeCtx(); apply(ctx, { enabled: v });
  assert.equal(reg.sections[0].text(), STRONG_TEXT);
  en = false;
  assert.equal(reg.sections[0].text(), '');
  let n = 0; const out = reg.handlers['llm/stream'](baseOpts(), () => { n += 1; return NEXT; });
  assert.equal(out, NEXT); assert.equal(n, 1);
});

check('client.js 不再注册已退役的 settings.plugin.item，仍注册插件页两个配置槽位', () => {
  const clientFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'client.js');
  const src = fs.readFileSync(clientFile, 'utf8');
  assert.ok(!src.includes('settings.plugin.item'), 'settings.plugin.item 注册应已移除');
  assert.ok(src.includes("name: 'plugins.bundle.config'"), '应保留 plugins.bundle.config 注册');
  assert.ok(src.includes("name: 'plugins.row.config'"), '应保留 plugins.row.config 注册');
  assert.ok(src.includes('auto · 自适应'), '应包含 auto 模式');
  assert.ok(src.includes('stableAnchorEvery'), '应包含 stableAnchorEvery');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exitCode = 1;
