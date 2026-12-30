/**
 * dsh-zh-yayan 1.2.2 — 固定 system 强段落 + llm/stream 尾部临时提醒（不进 session/UI/历史）+ 按需【语言纠正】；默认 auto 自适应策略。
 *
 * 结构：
 *   - 固定层：system section zh-yayan:strong@10250（压缩强段落 STRONG_TEXT，123 字，≈93 tokens/请求，固定不变）。
 *   - 临时层：在 `llm/stream` waterfall 中克隆主循环请求，在 messages 末尾临时追加一条 user 便签：
 *       trailingNeutral='auto'（默认）→ 首步/稳定期每 N 步短锚；DRIFT 期每步 CORRECTION_TEXT
 *       trailingNeutral='short'        → 每请求 TRAILING_TEXT_SHORT（26 字 ≈17 tokens）
 *       trailingNeutral='full'         → 每请求 TRAILING_TEXT（59 字 ≈46 tokens）
 *       trailingNeutral='off'          → 中文期不贴；仅需纠正时贴 CORRECTION_TEXT
 *       需纠正时再追加 CORRECTION_TEXT（【语言纠正】56 字 ≈44 tokens）
 *     然后 ctx.llm.stream(clone)；原请求对象（冻结）与 session 日志完全不动。
 *     不再使用 systemPrompt.context（不产生 runtime-context 快照、不落盘、不进 UI、不累积历史）。
 *   - 策略：ctx.on('session/event') 喂 per-session tracker；auto 使用 detector v3（technical token 归一化，en/mixed/zh 三档 + firstEn），
 *       stable/watch/drift/recover 状态机；short/full/off 保留 detector v2 与每 turn maxPerTurn 上限。
 *   - 防重入：克隆请求打 Symbol.for('dsh.zh-yayan.injectSkip') + AsyncLocalStorage；其它 llm/stream 监听器应据此跳过。
 *   - 失败路径全部 fail-open：ctx.llm 不可用 / 克隆或调用抛错 → 原样 next()。
 *   - 设置面板（client.js）：注册 plugins.bundle.config / plugins.row.config；
 *     4 个 volatile 热偏好：trailingNeutral / trailingReminder / maxPerTurn / stableAnchorEvery，保存即写回 profile，无需重启。
 *   - 启停：由插件页运行开关负责（禁用=运行时卸载）。旧的 config.enabled === false 仍被兼容读取为软关闭，但不再暴露在 schema/UI。
 *   - 取舍：临时消息不落 session，重放/重建请求时不含它；换来 ≈110 tokens/请求（short 中文期）、0 历史累积、0 UI 刷屏。
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import z from '@deepseek-ai/schemastery';

export const name = 'zh-yayan';
export const inject = ['systemPrompt', 'llm'];
export const VERSION = '1.2.2';

/** 克隆请求上的防重入标记（其它插件据此跳过二次处理/统计）。 */
export const ZH_SKIP = Symbol.for('dsh.zh-yayan.injectSkip');

/** 固定层：system prompt 尾部压缩强段落（与 1.2.0 同文，含「全程」）。 */
export const STRONG_TEXT =
  '【思考语言】reasoning 全程用简体中文（从第一个字到最后一个字）；读完英文工具结果、代码或文档后也一样。' +
  '不得用英文短句（如 Let me check.）起句、过渡或总结；代码、路径、标识符、报错原文可保留。发现自己在用英文，立即改回中文。';

/** 每请求临时追加的简短强提醒（中性版，≈40 tokens）。 */
export const TRAILING_TEXT =
  '【思考语言】reasoning 全程用简体中文思考；读完英文工具结果、代码后同样用中文；代码、路径、标识符可保留原文。';

/** 压缩版中性提醒（默认模式 1，约 18–20 tokens）。trailingNeutral:'short' 使用 */
export const TRAILING_TEXT_SHORT = '【思考语言】reasoning 全程用简体中文思考。';

/**
 * trailingNeutral 模式：
 *   'short'（默认，模式 1）—— 每请求贴压缩中性便签（≈16–18 tokens）；上一步英文时再 +【语言纠正】
 *   'full'               —— 每请求贴全量中性便签（原 59 字 ≈46 tokens）
 *   'off'（模式 2）       —— 中文期不贴任何便签；仅上一步判英文时贴【语言纠正】（44 tokens）
 */
export const DEFAULT_TRAILING_NEUTRAL = 'auto';

/**
 * 设置表单 schema（schemastery）：DSH 的设置服务只投影 .volatile() 字段，
 * 且入口必须导出 Config 才会在插件详情页出现可写表单。
 * 这 4 个字段都是热偏好：改完立即生效，无需重启 / 无需改 cordis.patch.yml。
 * 其它键（traceFile / hotReloadTag / 文本覆盖）不属于 live preference，留在 patch 里。
 */
export const Config = z.object({
  trailingReminder: z.union(['stream', 'off']).default('stream').volatile().description('llm/stream 尾部临时提醒：stream=启用；off=关闭（只保留 system 强段落）'),
  trailingNeutral: z.union(['auto', 'short', 'full', 'off']).default('auto').volatile().description('中性便签模式：auto=自适应（默认）；short=压缩版；full=完整版；off=仅英文时纠正'),
  maxPerTurn: z.number().default(3).volatile().description('每轮最多追加【语言纠正】次数'),
  stableAnchorEvery: z.number().default(3).volatile().description('自适应模式稳定期的锚点间隔（步）；0 表示仅首步锚'),
});

/** 读取配置值：兼容 volatile 包装（.get()）与普通值。 */
function cfgVal(v, fallback) {
  try {
    if (v && (typeof v === 'object') && typeof v.get === 'function') { const x = v.get(); return x === undefined ? fallback : x; }
    return v === undefined ? fallback : v;
  } catch { return fallback; }
}

function normalizeNeutral(v) {
  if (v === 'full' || v === true) return 'full';
  if (v === 'off' || v === false) return 'off';
  if (v === 'short') return 'short';
  return 'auto';
}


/** 上一步英文时追加的简短纠正（≈40 tokens）。 */
export const CORRECTION_TEXT =
  '【语言纠正】上一步 reasoning 用了英文；这一步从第一个字起全程用简体中文思考，工具输出、代码只是资料。';

export const ZH_THRESHOLD = 0.30;
export const MIXED_THRESHOLD = 0.65;
export const RECOVER_STEPS = 2;
export const WATCH_STREAK = 2;
export const STABLE_ANCHOR_EVERY = 3;
export const MAX_REMINDERS_PER_TURN = 3;
export const DEFAULT_SECTION_ORDER = 10250;

export function stripNonLanguage(text) {
  let t = String(text ?? '');
  t = t.replace(/```[\s\S]*?```/g, ' ');
  t = t.replace(/`[^`\n]*`/g, ' ');
  t = t.replace(/https?:\/\/[^\s)）]+/g, ' ');
  t = t.replace(/\b[A-Za-z]:\\[^\s]+/g, ' ');
  t = t.replace(/(?:^|\s)\/[A-Za-z0-9_.\-]+\/[^\s]+/g, ' ');
  // Keep natural-language ratios honest: relative paths, filenames, all-caps
  // labels (KEY/NEXT/API) and digit-bearing identifiers are technical tokens,
  // not evidence that the reasoning prose is English.
  t = t.replace(/\b[\w.-]+(?:\/[\w.-]+)+\b/g, ' ');
  t = t.replace(/\b[\w-]+\.(?:md|ts|tsx|js|jsx|json|py|yml|yaml|toml|txt|sh|css|scss|html|xml|csv|log|lock)\b/g, ' ');
  t = t.replace(/\b[A-Z][A-Z0-9_]{1,}\b/g, ' ');
  t = t.replace(/\b\w*[-_.]?\d[\w.-]*\b/g, ' ');
  return t;
}

export function detectV2(text) {
  const raw = String(text ?? '');
  if (raw.trim() === '') return { lang: 'skip', han: 0, enWords: 0, zhScore: 0 };
  const t = stripNonLanguage(raw);
  const han = (t.match(/[\u4e00-\u9fff]/g) || []).length;
  const enWords = (t.match(/[A-Za-z]{2,}/g) || []).length;
  if (han + enWords < 2) return { lang: 'skip', han, enWords, zhScore: 0 };
  const zhScore = han / (han + enWords);
  return { lang: zhScore < ZH_THRESHOLD ? 'en' : 'zh', han, enWords, zhScore };
}

function firstSentenceOf(text) {
  const t = stripNonLanguage(text).trim();
  if (!t) return '';
  const m = t.match(/^[^。！？.!?\n]{0,200}/);
  return (m ? m[0] : t.slice(0, 200)).trim();
}

/** Adaptive detector: three language bands plus a first-sentence escape hatch. */
export function detectV3(text) {
  const raw = String(text ?? '');
  if (raw.trim() === '') return { lang: 'skip', han: 0, enWords: 0, zhScore: 0, firstEn: false };
  const t = stripNonLanguage(raw);
  const han = (t.match(/[\u4e00-\u9fff]/g) || []).length;
  const enWords = (t.match(/[A-Za-z]{2,}/g) || []).length;
  const first = firstSentenceOf(raw);
  const fh = (first.match(/[\u4e00-\u9fff]/g) || []).length;
  const fe = (first.match(/[A-Za-z]{2,}/g) || []).length;
  const firstEn = fh === 0 && fe >= 2;
  if (han + enWords < 2) return { lang: 'skip', han, enWords, zhScore: 0, firstEn };
  const zhScore = han / (han + enWords);
  const lang = zhScore < ZH_THRESHOLD ? 'en' : zhScore < MIXED_THRESHOLD ? 'mixed' : 'zh';
  return { lang, han, enWords, zhScore, firstEn };
}

export function reasoningTextOf(event) {
  const parts = event?.data?.message?.content;
  if (!Array.isArray(parts)) return '';
  return parts.filter((p) => p && p.type === 'reasoning' && typeof p.text === 'string').map((p) => p.text).join('\n');
}

/**
 * per-session 语言/额度跟踪（由 session/event 驱动；状态纯内存，240 条上限 LRU）。
 * 追平 1.2.0 的状态机语义：上一步英文才纠正；每 turn ≤ maxPerTurn；连续英文隔步（gap=2）；新 turn 重置。
 */
export function createTracker(maxStates = 256) {
  const states = new Map();
  function get(id) {
    let s = states.get(id);
    if (s) { states.delete(id); states.set(id, s); return s; }
    s = {
      lastLang: null, consecutiveEnglish: 0, remindersThisTurn: 0, stepsSinceLastReminder: 0, lastTurn: null,
      modeState: 'stable', stableSteps: 0, watchStreak: 0, driftStreak: 0, recoverStreak: 0,
      steps: 0, anchorCount: 0, correctiveCount: 0,
    };
    states.set(id, s);
    if (states.size > maxStates) states.delete(states.keys().next().value);
    return s;
  }
  return {
    get,
    size() { return states.size; },
    /** 处理 session/event（subject 为 Session，有 id）。任何异常吞掉。 */
    onEvent(sid, event) {
      try {
        if (!sid || !event || typeof event !== 'object') return;
        const s = get(sid);
        if (event.type === 'turn/start') {
          s.lastTurn = event.data?.turn ?? s.lastTurn;
          s.remindersThisTurn = 0;
          s.stepsSinceLastReminder = 0;
          return;
        }
        if (event.type !== 'assistant/message') return;
        const text = reasoningTextOf(event);
        if (!text.trim()) return;
        const lang = detectV2(text).lang;
        s.lastLang = lang;
        if (lang === 'en') s.consecutiveEnglish += 1;
        else if (lang === 'zh') s.consecutiveEnglish = 0;
        // 仅统计有 reasoning 的步；reminder 发出后每一步 +1（用于 gap）
        if (s.remindersThisTurn > 0 || s.stepsSinceLastReminder > 0) s.stepsSinceLastReminder += 1;

        // Adaptive state machine (used when trailingNeutral='auto').
        const d = detectV3(text);
        if (d.lang !== 'skip') {
          s.steps += 1;
          const driftSignal = d.lang === 'en' || d.firstEn;
          const isMixed = d.lang === 'mixed';
          const isZh = d.lang === 'zh';
          if (s.modeState === 'drift') {
            if (driftSignal || isMixed) { s.driftStreak += 1; s.recoverStreak = 0; }
            else if (isZh) {
              s.recoverStreak += 1;
              s.driftStreak = 0;
              if (s.recoverStreak >= RECOVER_STEPS) { s.modeState = 'recover'; s.stableSteps = 0; }
            }
          } else if (s.modeState === 'watch') {
            if (driftSignal) { s.modeState = 'drift'; s.driftStreak = 1; s.watchStreak = 0; }
            else if (isMixed) {
              s.watchStreak += 1;
              if (s.watchStreak >= WATCH_STREAK) { s.modeState = 'drift'; s.driftStreak = 1; s.watchStreak = 0; }
            } else if (isZh) { s.modeState = 'stable'; s.stableSteps = 1; s.watchStreak = 0; }
          } else {
            // stable or recover
            if (driftSignal) { s.modeState = 'drift'; s.driftStreak = 1; s.stableSteps = 0; s.recoverStreak = 0; s.watchStreak = 0; }
            else if (isMixed) { s.modeState = 'watch'; s.watchStreak = 1; s.stableSteps = 0; }
            else if (isZh) { s.modeState = 'stable'; s.stableSteps += 1; s.recoverStreak = 0; }
          }
        }
      } catch { /* ignore */ }
    },
    /** 是否应在本请求追加【语言纠正】。 */
    decide(sid, maxPerTurn) {
      const s = sid ? states.get(sid) : null;
      if (!s || s.consecutiveEnglish <= 0) return false;
      if (s.remindersThisTurn >= maxPerTurn) return false;
      const gap = s.consecutiveEnglish >= 2 ? 2 : 1;
      if (s.remindersThisTurn > 0 && s.stepsSinceLastReminder < gap) return false;
      return true;
    },
    /** 本次请求发出纠正后记账。 */
    markIssued(sid) {
      const s = sid ? states.get(sid) : null;
      if (!s) return;
      s.remindersThisTurn += 1;
      s.stepsSinceLastReminder = 0;
    },
    /** Adaptive decision: 'none' | 'anchor' | 'correct'. */
    decideAuto(sid, every = STABLE_ANCHOR_EVERY) {
      const s = sid ? states.get(sid) : null;
      if (!s) return 'anchor';
      if (s.modeState === 'drift') return 'correct';
      if (s.modeState === 'watch') return 'anchor';
      if ((s.steps || 0) === 0) return 'anchor';
      if (every > 0 && s.steps % every === 0) return 'anchor';
      return 'none';
    },
    markAutoIssued(sid, action) {
      const s = sid ? states.get(sid) : null;
      if (!s) return;
      if (action === 'correct') { s.correctiveCount += 1; s.remindersThisTurn += 1; s.stepsSinceLastReminder = 0; }
      else if (action === 'anchor') { s.anchorCount += 1; }
    },
  };
}

export function apply(ctx, config = {}) {
  const settings = config && typeof config === 'object' ? config : {};
  if (cfgVal(settings.enabled, true) === false) return;

  const registry = ctx?.systemPrompt;
  if (!registry || typeof registry.section !== 'function') return;

  const strongText = typeof settings.strongText === 'string' && settings.strongText.trim() !== '' ? settings.strongText : STRONG_TEXT;
  const trailingFull = typeof settings.trailingText === 'string' && settings.trailingText.trim() !== '' ? settings.trailingText : TRAILING_TEXT;
  const correctionText = typeof settings.correctionText === 'string' && settings.correctionText.trim() !== '' ? settings.correctionText : CORRECTION_TEXT;
  const maxPerTurn = Number.isFinite(settings.maxPerTurn) ? settings.maxPerTurn : MAX_REMINDERS_PER_TURN;
  const sectionOrder = Number.isFinite(settings.sectionOrder) ? settings.sectionOrder : DEFAULT_SECTION_ORDER;
  const traceFile = typeof settings.traceFile === 'string' && settings.traceFile ? settings.traceFile : null;

  const debug = (message, meta) => { try { ctx?.logger?.debug?.(message, meta); } catch { /* ignore */ } };
  const trace = (obj) => {
    if (!traceFile) return;
    try { fs.mkdirSync(path.dirname(traceFile), { recursive: true }); fs.appendFileSync(traceFile, JSON.stringify({ ts: new Date().toISOString(), ...obj }) + '\n', 'utf8'); } catch { /* ignore */ }
  };

  const tracker = createTracker();
  const als = new AsyncLocalStorage();

  // ── 固定 system 强段落（唯一注册；不再有 context）──────────────────────────
  try {
    if (typeof ctx?.effect === 'function') {
      let disposers = [];
      ctx.effect(() => {
        try {
          disposers.push(registry.section({ name: 'zh-yayan:strong', order: sectionOrder, interpolate: false,
            text: () => (cfgVal(settings.enabled, true) === false ? '' : strongText) }));
        } catch (error) { debug('[zh-yayan] section 注册失败', { error: String(error?.message ?? error) }); }
        return () => { for (const d of disposers.splice(0)) { try { if (typeof d === 'function') d(); } catch { /* ignore */ } } };
      }, 'zh-yayan:registrations()');
    } else {
      try { registry.section({ name: 'zh-yayan:strong', order: sectionOrder, interpolate: false, text: () => (cfgVal(settings.enabled, true) === false ? '' : strongText) }); } catch { /* ignore */ }
    }
  } catch (error) { debug('[zh-yayan] 注册异常', { error: String(error?.message ?? error) }); }

  // ── 每会话语言状态跟踪（session/event）────────────────────────────────────
  try {
    if (typeof ctx?.on === 'function') {
      if (typeof ctx?.effect === 'function') ctx.effect(() => ctx.on('session/event', (subject, event) => { try { tracker.onEvent(subject?.id, event); } catch { /* ignore */ } }), 'zh-yayan:tracker()');
      else ctx.on('session/event', (subject, event) => { try { tracker.onEvent(subject?.id, event); } catch { /* ignore */ } });
    }
  } catch (error) { debug('[zh-yayan] session/event 监听失败', { error: String(error?.message ?? error) }); }

  // ── llm/stream：尾部临时提醒（不进 session / UI / 历史）─────────────────────
  {
    const handler = (options, next) => {
      try {
        if (!options || typeof options !== 'object') return next();
        if (cfgVal(settings.enabled, true) === false) return next();
        if (cfgVal(settings.trailingReminder, 'stream') === 'off') return next();
        if (options[ZH_SKIP] || als.getStore()?.skip) return next();
        if (options.purpose !== undefined && options.purpose !== null) return next();
        const sid = typeof options.sessionId === 'string' && options.sessionId ? options.sessionId : null;
        if (!sid) return next();
        const llm = ctx.llm;
        if (!llm || typeof llm.stream !== 'function') return next();
        const neutralMode = normalizeNeutral(cfgVal(settings.trailingNeutral, DEFAULT_TRAILING_NEUTRAL));
        const neutralText = neutralMode === 'full' ? trailingFull : neutralMode === 'short' ? TRAILING_TEXT_SHORT : '';
        const mt = Number(cfgVal(settings.maxPerTurn, maxPerTurn));
        const maxNow = Number.isFinite(mt) ? Math.max(0, Math.min(50, mt)) : maxPerTurn;
        const auto = neutralMode === 'auto';
        const autoEveryRaw = Number(cfgVal(settings.stableAnchorEvery, STABLE_ANCHOR_EVERY));
        const autoEvery = Number.isFinite(autoEveryRaw) ? Math.max(0, Math.min(20, Math.round(autoEveryRaw))) : STABLE_ANCHOR_EVERY;
        const autoAction = auto ? tracker.decideAuto(sid, autoEvery) : 'none';
        const corrective = auto ? autoAction === 'correct' : tracker.decide(sid, maxNow);
        let text = '';
        if (auto) {
          if (autoAction === 'correct') text = correctionText;
          else if (autoAction === 'anchor') text = TRAILING_TEXT_SHORT;
        } else if (corrective) text = neutralText ? neutralText + '\n' + correctionText : correctionText;
        else if (neutralText) text = neutralText;
        if (!text) return next();
        const messages = Array.isArray(options.messages) ? options.messages.slice() : [];
        messages.push({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'zh-yayan-inline' } });
        const clone = Object.assign({}, options);
        clone.messages = messages;
        clone[ZH_SKIP] = true;
        let stream;
        try { stream = als.run({ skip: true }, () => llm.stream(clone)); } catch (error) {
          trace({ event: 'inject-error', sessionId: sid, error: String(error?.message ?? error) });
          return next();
        }
        if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') return next();
        if (auto) tracker.markAutoIssued(sid, autoAction);
        else if (corrective) tracker.markIssued(sid);
        const st = tracker.get(sid);
        trace({ event: 'inject', sessionId: sid, autoMode: auto, autoAction, corrective, neutralMode, textLen: text.length, state: st.modeState, steps: st.steps, remindersThisTurn: st.remindersThisTurn, consecutiveEnglish: st.consecutiveEnglish, stepsSinceLastReminder: st.stepsSinceLastReminder });
        return stream;
      } catch (error) {
        try { trace({ event: 'inject-fail', error: String(error?.message ?? error) }); } catch { /* ignore */ }
        return next();
      }
    };
    try {
      if (typeof ctx?.effect === 'function') ctx.effect(() => ctx.on('llm/stream', handler), 'zh-yayan:llm-stream()');
      else ctx.on('llm/stream', handler);
    } catch (error) { debug('[zh-yayan] llm/stream 监听失败', { error: String(error?.message ?? error) }); }
  }
}
