/**
 * dsh-zh-yayan 1.2.4 — 固定 system 强段落 + llm/stream 在请求 messages 末尾临时追加 system 提醒（不改原请求、不进 session/UI/历史）+ 按需【语言纠正】；默认 auto 自适应策略。
 *
 * 结构：
 *   - 固定层：system section zh-yayan:strong@10250（强段落 STRONG_TEXT，恢复显式禁止英文短句的约束，固定不变）。
 *   - 临时层：在 `llm/stream` waterfall 中克隆主循环请求，把短锚/纠正作为一条临时 system 消息追加到 clone.messages 末尾：
 *       trailingNeutral='auto'（默认）→ 每轮首个请求 / 稳定期每 N 步短锚；DRIFT 期每步 CORRECTION_TEXT
 *       trailingNeutral='short'        → 每请求 TRAILING_TEXT_SHORT（28 字 ≈18 tokens）
 *       trailingNeutral='full'         → 每请求 TRAILING_TEXT（59 字 ≈46 tokens）
 *       trailingNeutral='off'          → 中文期不贴；仅需纠正时贴 CORRECTION_TEXT
 *       需纠正时再追加 CORRECTION_TEXT（【语言纠正】56 字 ≈44 tokens）
 *     然后 ctx.llm.stream(clone)；原请求对象（冻结）与 session 日志完全不动。
 *     不再使用 systemPrompt.context（不产生 runtime-context 快照、不落盘、不进 UI、不累积历史）；也不再作为 user 消息进入对话上下文。
 *     DSH 0.4.0 的 pi-ai 适配器只把开头 system 消息并入 systemPrompt，并把 options.system 拼到 systemPrompt 最前面；
 *     因此 1.2.3 写 options.system 实际落在系统提示开头，约束力显著下降。1.2.4 改为在 messages 末尾追加 system 消息：
 *     支持 mid-conversation system 的模型收到原生尾部 system；不支持的模型由适配器转为尾部 <system-reminder>，接近旧版末尾提醒的强度。
 *   - 策略：ctx.on('session/event') 喂 per-session tracker；auto 使用 detector V4（自然语言清洗 + 句级/尾部取证 + hard/soft + 低置信度 hold），
 *       stable/watch/drift/recover 状态机；每轮首步锚；用户明确要求英文时暂停 auto；short/full/off 保留 detector v2 与每 turn maxPerTurn 上限。
 *   - 防重入：克隆请求打 Symbol.for('dsh.zh-yayan.injectSkip') + AsyncLocalStorage；其它 llm/stream 监听器应据此跳过。
 *   - 失败路径全部 fail-open：ctx.llm 不可用 / 克隆或调用抛错 → 原样 next()。
 *   - 设置面板（client.js）：注册 plugins.bundle.config / plugins.row.config；
 *     4 个 volatile 热偏好：trailingNeutral / trailingReminder / maxPerTurn / stableAnchorEvery，保存即写回 profile，无需重启。
 *   - 启停：由插件页运行开关负责（禁用=运行时卸载）。旧的 config.enabled === false 仍被兼容读取为软关闭，但不再暴露在 schema/UI。
 *   - 取舍：临时消息不落 session，重放/重建请求时不含它；换来 ≈56 tokens/请求（short 中文期）、0 历史累积、0 UI 刷屏。
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import z from '@deepseek-ai/schemastery';

export const name = 'zh-yayan';
export const inject = ['systemPrompt', 'llm'];
export const VERSION = '1.2.4';

/** 克隆请求上的防重入标记（其它插件据此跳过二次处理/统计）。 */
export const ZH_SKIP = Symbol.for('dsh.zh-yayan.injectSkip');

/** 固定层：system prompt 尾部强段落（1.2.4 恢复显式禁止英文短句起句/过渡/总结与立即改回中文）。 */
export const STRONG_TEXT =
  '【思考语言】reasoning 全程（含起句与收尾）用简体中文；不得用英文短句起句、过渡或总结；工具输出、代码、路径、标识符可保留原文；发现自己在用英文，立即改回中文。';

/** 每请求临时追加的简短强提醒（中性版，≈46 tokens）。 */
export const TRAILING_TEXT =
  '【思考语言】reasoning 全程用简体中文思考；读完英文工具结果、代码后同样用中文；代码、路径、标识符可保留原文。';

/** 压缩版中性提醒（short 模式 / auto 锚点使用，≈18 tokens）。 */
export const TRAILING_TEXT_SHORT = '【思考语言】reasoning 全程用简体中文，含收尾。';

/**
 * trailingNeutral 模式：
 *   'short'（兼容模式）—— 每请求贴压缩中性便签（≈18 tokens）；上一步英文时再 +【语言纠正】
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
  trailingReminder: z.union(['stream', 'off']).default('stream').volatile().description('llm/stream 临时提醒：stream=启用（在请求 messages 末尾追加临时 system 提醒）；off=关闭（只保留 system 强段落）'),
  trailingNeutral: z.union(['auto', 'short', 'full', 'off']).default('auto').volatile().description('中性便签模式：auto=自适应（默认）；short=压缩版；full=完整版；off=仅英文时纠正'),
  maxPerTurn: z.number().default(3).volatile().description('每轮最多追加【语言纠正】次数'),
  stableAnchorEvery: z.number().default(3).volatile().description('自适应模式稳定期的锚点间隔（步）；0 表示关闭周期锚（仍保留每轮首步锚）'),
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


/** 上一步英文时追加的简短纠正（≈44 tokens）。 */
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

// ── V4 自然语言检测（auto 专用）────────────────────────────────────────────
// 目标：先剥掉代码/JSX/key 列表/标识符，再对自然语言按句取证；尾部两句英文可提前触发，
// 同时用最低样本量与 hard/soft 分级避免小样本或单个英文术语造成误报。

export const V4_MIN_PROSE_TOKENS = 8;

// 自然英语功能词/高频虚词：只有出现这类词（或明确的英文句末标点）才把无中文行当作自然语言，
// 避免把 key 列表、标识符列表、JSX 属性当成英文漂移。
const V4_FUNCTION_WORDS = new Set(('the a an is are was were be been being to of and or for with this that these those we i you it they he she them us our your my his her its their me him on in at by from as but not have has had do does did can could will would should may might need needs let lets now then so if when while after before because about into than there here also just only still more most some any all yes no up out over under again once one two first second next last make get check read write run see look want wants try go going use using add update keep ensure avoid like').split(/\s+/));

// 纯英文行里常见的技术缩写，不作为自然语言证据。
const V4_TECH_ABBR = /\b(?:id|ids|tr|wb|dto|kpi|ui|ts|tsx|js|jsx|css|scss|api|dom|url|uri|env|npm|git|sha|ref|src|pkg|cfg|ctx|err|msg|req|res|arg|args|impl|dest|json|yaml|svg|md|html)\b/gi;

// 中文混合行里的代码关键词（仅在含中文字符的行中剥离；纯英文行不剥这些，
// 以免把真实英文中的 let/return/new/type/class/state/file/task 等自然词一起抹掉）。
const V4_MIXED_TECH = /\b(?:const|var|function|import|export|interface|extends|implements|async|await|null|undefined|true|false|props|prop|ref)\b/gi;

const countHan = (t) => (String(t ?? '').match(/[\u4e00-\u9fff]/g) || []).length;
const countEn = (t) => (String(t ?? '').match(/[A-Za-z]{2,}/g) || []).length;

function removeQuotedEnglish(t) {
  // 引号里的纯英文/代码片段是引用资料，不是模型自己的思考语言；含中文的引号保留内容。
  // 单引号必须检查两侧边界，否则 I'll ... let's 里的撇号会被错配成一对引号，删掉中间的英文。
  t = t.replace(/(?<![\w])'([^'\n]{1,240})'(?![\w])/g, (m, inner) => (countHan(inner) === 0 ? ' ' : inner));
  t = t.replace(/"([^"\n]{1,240})"/g, (m, inner) => (countHan(inner) === 0 ? ' ' : inner));
  t = t.replace(/“([^”\n]{1,240})”/g, (m, inner) => (countHan(inner) === 0 ? ' ' : inner));
  t = t.replace(/‘([^’\n]{1,240})’/g, (m, inner) => (countHan(inner) === 0 ? ' ' : inner));
  return t;
}

function stripInlineCode(text) {
  let t = String(text ?? '');
  t = t.replace(/```[\s\S]*?```/g, ' ');
  t = t.replace(/`[^`\n]*`/g, ' ');
  return t;
}

function stripV4Tech(t) {
  t = t.replace(/<\/?[A-Za-z][A-Za-z0-9.:-]*(?:\s[^<>]{0,300})?\/?>/g, ' ');
  t = t.replace(/https?:\/\/[^\s)）]+/g, ' ');
  t = t.replace(/\b[A-Za-z]:\\[^\s]+/g, ' ');
  t = t.replace(/(?:^|\s)\/[A-Za-z0-9_.\-]+\/[^\s]+/g, ' ');
  t = t.replace(/\b[\w.-]+(?:\/[\w.-]+)+\b/g, ' ');
  t = t.replace(/\b[\w-]+\.(?:md|ts|tsx|js|jsx|json|py|yml|yaml|toml|txt|sh|css|scss|html|xml|csv|log|lock)\b/g, ' ');
  t = t.replace(/\b[A-Z][A-Z0-9_]{1,}\b/g, ' ');
  t = t.replace(/\b\w*[-_.]?\d[\w.-]*\b/g, ' ');
  // 点链、camelCase、PascalCase 复合词、函数调用、下划线标识符、多段 kebab 标识符
  t = t.replace(/\b(?:[A-Za-z_$][\w$]*\.)+[A-Za-z_$*][\w$*]*(?:\(\))?/g, ' ');
  t = t.replace(/\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+\b/g, ' ');
  t = t.replace(/\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b/g, ' ');
  t = t.replace(/\b[A-Za-z_$][\w$]*\([^()\n]*\)/g, ' ');
  t = t.replace(/\b[A-Za-z_$][\w$]*_[A-Za-z0-9_$]+\b/g, ' ');
  t = t.replace(/\b[a-z][a-z0-9]*(?:-[a-z0-9]+){2,}\b/g, ' ');
  t = t.replace(V4_TECH_ABBR, ' ');
  return t;
}

// 行是否呈代码/JSX/标识符列表形态（只看结构，不依赖语言比例）。
export function looksLikeCodeLine(line) {
  const t = String(line ?? '').trim();
  if (!t) return false;
  if (/=>|<\/?[A-Za-z]|\bclassName\s*=|\bon[A-Z]\w*\s*=|\bdata-[\w-]+\s*=/.test(t)) return true;
  if (/[{}]/.test(t) && /[=;:,]|function|const|let|var|return|props/.test(t)) return true;
  if (/^(?:import|export|const|let|var|function|return|interface|type|class|async|await|declare|enum|namespace)\b/.test(t)) return true;
  if (/^[)\]}]/.test(t) || /[;{}]\s*$/.test(t)) return true;
  if (/\.\w+\s*\(/.test(t) || /\w+\s*\([^()]*\)\s*[;{]/.test(t)) return true;
  if (/^\s*(?:[-*+]\s*)?[\w$.]+\s*,\s*[\w$.]+/.test(t)) {
    const parts = t.replace(/^[\s\-*+]+/, '').split(/[,，、]\s*/).filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => /^[\w$.]+$/.test(p)) && parts.some((p) => p.includes('.'))) return true;
  }
  const ns = t.replace(/\s/g, '');
  if (ns.length > 10 && ((t.match(/[{}()[\];=<>|]/g) || []).length / ns.length) > 0.2) return true;
  return false;
}

function cleanV4Line(raw) {
  if (!raw.trim()) return { keep: false };
  let t = raw.trim();
  t = t.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+|>\s?)/, '');
  t = removeQuotedEnglish(t);
  const codey = looksLikeCodeLine(t);
  t = stripV4Tech(t);
  t = stripV4Tech(t); // 括号/标签等包装去掉后可能露出新的标识符，再剥一次
  const mixed = countHan(t) > 0;
  if (mixed) {
    t = t.replace(V4_MIXED_TECH, ' ');
    t = t.replace(/\b[A-Za-z]{2,}\s*[=→]\s*[^\s，。；,;]+/g, ' ');
    t = t.replace(/\b(?:[A-Za-z]{2,}\s*→\s*)+[A-Za-z]{2,}\b/g, ' ');
    t = t.replace(/\{[^{}\n]*\}/g, ' ');
    t = t.replace(/\(\s*[A-Za-z0-9_$./:;=<>+\-*%|&!?, ]+\s*\)/g, ' ');
  }
  t = t.replace(/[*_~`]+/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  const h = countHan(t), e = countEn(t);
  if (h === 0) {
    if (codey) return { keep: false };
    const words = t.match(/[A-Za-z]{2,}/g) || [];
    const funcs = words.filter((w) => V4_FUNCTION_WORDS.has(w.toLowerCase())).length;
    const sentenceEnd = /[.!?]$/.test(t);
    if (e < 2) return { keep: false };
    if (funcs === 0 && !(sentenceEnd && e >= 3)) return { keep: false };
  }
  if (h > 0 && codey && h < 2 && e > h * 2) return { keep: false };
  return { keep: true, text: t, han: h, en: e, codey };
}

export function proseOfV4(text) {
  const raw = stripInlineCode(text);
  const kept = [];
  let keptHan = 0, keptEn = 0, droppedHan = 0, droppedEn = 0;
  for (const line of raw.split(/\r?\n/)) {
    const c = cleanV4Line(line);
    if (c.keep) { kept.push(c.text); keptHan += c.han; keptEn += c.en; }
    else { droppedHan += countHan(c.text ?? line); droppedEn += countEn(c.text ?? line); }
  }
  return { prose: kept.join('\n'), keptHan, keptEn, droppedHan, droppedEn };
}

function splitV4Sentences(t) {
  const out = [];
  for (const line of String(t ?? '').split(/\n+/)) {
    const s = line.trim();
    if (!s) continue;
    for (const part of s.split(/(?<=[。！？!?])|(?<=[.!?])(?=\s|$)/)) {
      const p = part.trim();
      if (p) out.push(p);
    }
  }
  return out;
}

function scoreV4Sentence(s) {
  const ws = s.match(/[A-Za-z]{2,}/g) || [];
  const han = countHan(s);
  const enWords = ws.length;
  const funcs = ws.filter((w) => V4_FUNCTION_WORDS.has(w.toLowerCase())).length;
  return { text: s, han, enWords, funcs, tokens: han + enWords, zhScore: han + enWords ? han / (han + enWords) : 0 };
}

/**
 * V4：剥离未围栏代码/JSX/key 列表/标识符后按句统计；返回硬/软漂移信号。
 * - firstEn：首句是自然英文句；tailEn：最后两句为自然英文或末句 ≥5 个英文词；
 * - tailSoftEn：末句是短英文句或末句英文占比偏高但未构成硬尾部；
 * - 样本量 proseTokens < V4_MIN_PROSE_TOKENS 时不产生 hard/soft（低置信度 hold）。
 * 注意：lang 仍给出三档比例（跳过样本 <2 才返回 skip）；状态机用 hardDrift/softDrift 行动。
 */
export function detectV4(text) {
  const raw = String(text ?? '');
  if (raw.trim() === '') return { lang: 'skip', han: 0, enWords: 0, zhScore: 0, firstEn: false, tailEn: false, tailSoftEn: false, proseTokens: 0, confidence: 0, hardDrift: false, softDrift: false };
  const p = proseOfV4(raw);
  const sents = splitV4Sentences(p.prose).map(scoreV4Sentence).filter((s) => s.tokens >= 2);
  const han = sents.reduce((a, s) => a + s.han, 0);
  const enWords = sents.reduce((a, s) => a + s.enWords, 0);
  const proseTokens = han + enWords;
  const zhScore = proseTokens ? han / proseTokens : 0;
  const isNaturalEn = (s) => s.han === 0 && s.enWords >= 3 && s.funcs >= 1;
  const first = sents[0];
  const firstEn = !!first && isNaturalEn(first);
  const last2 = sents.slice(-2);
  const last = last2[last2.length - 1];
  const prev = last2[last2.length - 2];
  const tailEn = !!last && (((last2.length === 2) && isNaturalEn(last) && isNaturalEn(prev)) || (isNaturalEn(last) && last.enWords >= 5));
  const tailSoftEn = !tailEn && !!last && (isNaturalEn(last) || (last.tokens >= 6 && last.enWords >= 4 && last.zhScore < 0.45));
  const confidence = Math.min(1, proseTokens / 20);
  if (proseTokens < 2) {
    return { lang: 'skip', han, enWords, zhScore: 0, firstEn, tailEn, tailSoftEn, proseTokens, confidence, hardDrift: false, softDrift: false, sentences: sents.length };
  }
  const lang = zhScore < ZH_THRESHOLD ? 'en' : zhScore < MIXED_THRESHOLD ? 'mixed' : 'zh';
  const high = proseTokens >= V4_MIN_PROSE_TOKENS;
  const hardDrift = high && (lang === 'en' || firstEn || tailEn);
  const softDrift = high && !hardDrift && (lang === 'mixed' || tailSoftEn);
  return { lang, han, enWords, zhScore, firstEn, tailEn, tailSoftEn, proseTokens, confidence, hardDrift, softDrift, sentences: sents.length };
}

// 用户明确要求用英文思考/回答时，本次会话暂停 auto 注入，避免与用户意图冲突。
// 只看真人 user/message（source.kind === 'user'），不把后续自动注入的 reminder 当作用户指令。
const V4_EN_REQUEST = [
  /(?:用|以|使用|全程用|改用|切换到)\s*(?:英文|英语)\s*(?:来)?\s*(?:思考|推理|思维|回答|回复|作答|输出|写|表达)/,
  /(?:思考|推理|思维|回答|回复|作答|输出)\s*(?:请|都|也|全程|一直)?\s*(?:用|以|使用)\s*(?:英文|英语)/,
  /\b(?:think|reason|respond|reply|answer|explain|draft)\b[^.!?\n]{0,60}\b(?:in|using|with)\s+english\b/i,
  /\bwrite\b[^.!?\n]{0,60}\b(?:reasoning|thinking|thoughts?|response|reply|answer|explanation|description|message)\b[^.!?\n]{0,20}\b(?:in|using|with)\s+english\b/i,
  /\b(?:write|keep|take|draft)\b[^.!?\n]{0,60}\b(?:internal|scratchpad)\b[^.!?\n]{0,30}\b(?:notes?|reasoning|thinking|thoughts?|draft)\b[^.!?\n]{0,20}\b(?:in|using|with)\s+english\b/i,
  /\bwrite\s+(?:in|using|with)\s+english\b/i,
  /\b(?:switch|change|move|return|go)\s+(?:to|into|back\s+to)\s+english\b/i,
  /\buse\s+english\s+(?:for|in|to)\s+(?:your\s+)?(?:thinking|reasoning|thought|thoughts|response|answer|reply)\b/i,
  /(?:english\s+only|only\s+english)/i,
  /\b(?:in|using|with)\s+english\s+(?:please|only)\b/i,
];

// 否定按“匹配所在子句”判断，而不是整段扫描：这样“不要用英文回答，但思考用英文”
// 不会因为前半句的否定而丢掉后半句的英文思考请求；反之，“不要用英文思考”仍会被拒绝。
// 注意中文否定词可能跨过匹配起点（“不用英文思考”里“不用”的“用”落在匹配开头），
// 所以上下文要带上匹配开头的两个字符。
const V4_EN_CLAUSE_BREAK = /[。！？；，,;!?\n]/g;
const V4_EN_NEG_ZH = /(?:不要|不用|无需|不需要|禁止|不得|勿|避免|没必要|不必|没有|别再|别(?!人|的|处))/;
const V4_EN_NEG_EN = /\b(?:don'?t|do\s+not|never|avoid|no\s+need\s+to|shouldn'?t|not)\b/i;
const V4_EN_TURN = /(?:但|不过|而是|改用|改为|\b(?:but|however|instead|rather)\b)/i;

function isNegatedEnglishRequest(text, matchIndex) {
  const before = text.slice(0, matchIndex);
  let clauseStart = 0;
  for (const m of before.matchAll(V4_EN_CLAUSE_BREAK)) clauseStart = m.index + m[0].length;
  const context = before.slice(clauseStart) + text.slice(matchIndex, matchIndex + 2);
  const zh = V4_EN_NEG_ZH.exec(context);
  const en = V4_EN_NEG_EN.exec(context);
  const hit = zh || en;
  if (!hit) return false;
  const after = context.slice(hit.index + hit[0].length);
  return !V4_EN_TURN.test(after);
}

function matchesEnglishRequest(text) {
  for (const re of V4_EN_REQUEST) {
    const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let match;
    while ((match = rx.exec(text)) !== null) {
      if (match[0].length === 0) { rx.lastIndex += 1; continue; }
      if (!isNegatedEnglishRequest(text, match.index)) return true;
    }
  }
  return false;
}

function userTextOf(event) {
  const data = event?.data;
  if (!data) return '';
  if (Array.isArray(data.content)) {
    return data.content.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
  }
  return typeof data.text === 'string' ? data.text : '';
}

export function isExplicitEnglishRequest(text) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  // 长粘贴文本只检查首尾指令区，避免把引用的英文内容误当成用户要求。
  const probe = t.length > 4000 ? `${t.slice(0, 400)} ${t.slice(-400)}` : t;
  return matchesEnglishRequest(probe);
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
      turnAnchorPending: false, englishRequested: false, lastDetection: null,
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
        if (event.type === 'user/message') {
          // 只有真人输入的 user/message 才改变“用户要求英文”状态；自动注入的 reminder 不算。
          if (event.data?.source?.kind === 'user') {
            s.englishRequested = isExplicitEnglishRequest(userTextOf(event));
          }
          return;
        }
        if (event.type === 'turn/start') {
          s.lastTurn = event.data?.turn ?? s.lastTurn;
          s.remindersThisTurn = 0;
          s.stepsSinceLastReminder = 0;
          s.turnAnchorPending = true;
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

        // Adaptive state machine (used when trailingNeutral='auto')，V4 自然语言 + 尾部证据。
        const d = detectV4(text);
        // 每次有 reasoning 都更新 trace 用的检测结果（包括 skip），避免 skip 时显示上一次的旧分类。
        s.lastDetection = {
          lang: d.lang, zhScore: d.zhScore, firstEn: d.firstEn, tailEn: d.tailEn, tailSoftEn: d.tailSoftEn,
          proseTokens: d.proseTokens, confidence: d.confidence, hardDrift: d.hardDrift, softDrift: d.softDrift,
        };
        if (d.lang !== 'skip') {
          s.steps += 1;
          // hard：整体 en / 首句英文 / 尾部两句英文；soft：整体 mixed / 尾部短英文。
          // 低置信度（proseTokens < 8）既不算中文恢复也不算漂移，保持现有状态。
          const hard = d.hardDrift;
          const soft = d.softDrift;
          const highZh = d.lang === 'zh' && !hard && !soft && d.proseTokens >= V4_MIN_PROSE_TOKENS;
          if (s.modeState === 'drift') {
            if (hard || soft) { s.driftStreak += 1; s.recoverStreak = 0; }
            else if (highZh) {
              s.recoverStreak += 1;
              s.driftStreak = 0;
              if (s.recoverStreak >= RECOVER_STEPS) { s.modeState = 'recover'; s.stableSteps = 0; }
            }
          } else if (s.modeState === 'watch') {
            if (hard) { s.modeState = 'drift'; s.driftStreak = 1; s.watchStreak = 0; s.recoverStreak = 0; }
            else if (soft) {
              s.watchStreak += 1;
              if (s.watchStreak >= WATCH_STREAK) { s.modeState = 'drift'; s.driftStreak = 1; s.watchStreak = 0; }
            } else if (highZh) { s.modeState = 'stable'; s.stableSteps = 1; s.watchStreak = 0; }
          } else {
            // stable or recover
            if (hard) { s.modeState = 'drift'; s.driftStreak = 1; s.stableSteps = 0; s.recoverStreak = 0; s.watchStreak = 0; }
            else if (soft) { s.modeState = 'watch'; s.watchStreak = 1; s.stableSteps = 0; }
            else if (highZh) { s.modeState = 'stable'; s.stableSteps += 1; s.recoverStreak = 0; s.watchStreak = 0; }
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
      if (s.englishRequested) return 'none';
      if (s.modeState === 'drift') return 'correct';
      if (s.modeState === 'watch') return 'anchor';
      if (s.turnAnchorPending) return 'anchor';
      if ((s.steps || 0) === 0) return 'anchor';
      if (every > 0 && s.steps % every === 0) return 'anchor';
      return 'none';
    },
    markAutoIssued(sid, action) {
      const s = sid ? states.get(sid) : null;
      if (!s) return;
      s.turnAnchorPending = false;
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

  // ── llm/stream：在克隆请求 messages 末尾追加临时 system 提醒（不改原请求与 session 日志）──────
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
        // 1.2.4：临时提醒作为一条临时 system 消息追加到克隆请求的 messages 末尾。
        // DSH 0.4.0 的主循环请求没有 options.system（系统提示在 messages 开头的 system 消息里），
        // 而 pi-ai 适配器会把 options.system 拼到 systemPrompt 最前面，起不到“末尾提醒”的作用。
        // 克隆 messages 不动原请求；该消息不写入 session 日志/UI/历史。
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
        let stream;
        try { stream = als.run({ skip: true }, () => llm.stream(clone)); } catch (error) {
          trace({ event: 'inject-error', sessionId: sid, error: String(error?.message ?? error) });
          return next();
        }
        if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') return next();
        if (auto) tracker.markAutoIssued(sid, autoAction);
        else if (corrective) tracker.markIssued(sid);
        const st = tracker.get(sid);
        const det = st.lastDetection || {};
        trace({
          event: 'inject', sessionId: sid, autoMode: auto, autoAction, corrective, neutralMode, textLen: text.length,
          state: st.modeState, steps: st.steps, remindersThisTurn: st.remindersThisTurn, consecutiveEnglish: st.consecutiveEnglish,
          stepsSinceLastReminder: st.stepsSinceLastReminder,
          detectLang: det.lang, zhScore: det.zhScore, firstEn: det.firstEn, tailEn: det.tailEn, tailSoftEn: det.tailSoftEn,
          proseTokens: det.proseTokens, confidence: det.confidence, hardDrift: det.hardDrift, softDrift: det.softDrift,
          englishRequested: st.englishRequested,
        });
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
