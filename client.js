
window.__ModuleLoader__.load({
  id: 'dsh-zh-yayan',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-zh-yayan';
    let prim = {};
    try { prim = require('@deepseek-ai/dsh-client-ui-primitives') || {}; } catch (e) { prim = {}; }
    const PButton = prim.Button;

    const DEFAULTS = { trailingNeutral: 'auto', trailingReminder: 'stream', maxPerTurn: 3, stableAnchorEvery: 3 };
    const FIELDS = ['trailingNeutral', 'trailingReminder', 'maxPerTurn', 'stableAnchorEvery'];
    const MODE_ORDER = ['auto', 'short', 'full', 'off'];
    const MODES = {
      auto: {
        title: 'auto · 自适应', tag: '默认 · 1.2.4 修复', tagClass: ' brand',
        desc: '每轮首步 + 稳定期短锚；尾部英文会更快发现；中英混合或尾部英文出现后，下一步起每步纠正，连续 2 步高置信度中文后退出。',
        meta: ['默认', '锚点 18 / 纠正 44'],
        tokens: '锚点 18 / 纠正 44', tokensSub: '按需触发',
        freq: '每轮首步 + 周期', freqSub: '漂移期每步',
        rules: [
          '每轮首个请求追加一次 28 字短锚。',
          '稳定中文期每 N 个有效 reasoning 步追加一次短锚。',
          '整段英文、首句英文、尾部两句英文或连续 mixed 时进入漂移；下一步起每步纠正，连续 2 步高置信度中文后退出。',
          '用户明确要求用英文思考/回答时，本会话暂停 auto 注入。'
        ]
      },
      short: {
        title: 'short', tag: '经典',
        desc: '每个请求前贴一张 28 字短便签，提醒最直接。',
        meta: ['约 +18 tokens / 请求', '每步注入'],
        tokens: '约 18 / 请求', tokensSub: '固定强段另计',
        freq: '每步', freqSub: '中文稳定期也贴',
        rules: [
          '每个模型请求前追加 28 字短中性便签。',
          '上一步判英文时，再追加【语言纠正】。',
          '每轮最多纠正次数与隔步规则仍生效。'
        ]
      },
      full: {
        title: 'full', tag: '更稳',
        desc: '每个请求前贴完整中性规则，适合反复漂移的模型。',
        meta: ['约 +46 tokens / 请求', '每步注入'],
        tokens: '约 46 / 请求', tokensSub: '固定强段另计',
        freq: '每步', freqSub: '中文稳定期也贴',
        rules: [
          '每个请求前追加完整中性规则（约 46 tokens）。',
          '上一步判英文时，再追加【语言纠正】。',
          '适合短便签压不住漂移的模型。'
        ]
      },
      off: {
        title: 'off', tag: '最省',
        desc: '中文期不贴便签；上一步判英文后，下一请求再纠正。',
        meta: ['中文期 0', '首步不设锚'],
        tokens: '中文期 0', tokensSub: '纠正 +44',
        freq: '按需', freqSub: '只在上一步英文后',
        rules: [
          '中文期不追加任何便签，只保留固定强段。',
          '上一步判英文后，下一请求追加【语言纠正】。',
          '首步不设锚；英文首步会等到下一步才纠正。'
        ]
      }
    };

    const CSS = `
.zy-panel{display:flex;flex-direction:column;gap:10px;font-size:13px;color:inherit;line-height:1.5;container-type:inline-size}
.zy-note{opacity:.68;font-size:12px;margin:0 0 2px}
.zy-grid{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:14px;align-items:start}
.zy-stack{display:flex;flex-direction:column;gap:12px;min-width:0}
.zy-card{border:1px solid color-mix(in srgb,currentColor 13%,transparent);border-radius:12px;background:color-mix(in srgb,currentColor 2%,transparent);overflow:hidden}
.zy-card-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;padding:13px 14px 0}
.zy-card-title{font-size:13px;font-weight:650}
.zy-card-sub{margin:2px 0 0;opacity:.62;font-size:11.5px}
.zy-kbd{font-size:10.5px;opacity:.6;font-family:"JetBrains Mono",Consolas,monospace;border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:6px;padding:2px 6px;white-space:nowrap}
.zy-modes{display:grid;grid-template-columns:1fr 1fr;gap:9px;padding:12px 14px 14px}
.zy-mode{position:relative;display:block;cursor:pointer;padding:11px 12px 10px;border:1px solid color-mix(in srgb,currentColor 13%,transparent);border-radius:10px;background:color-mix(in srgb,currentColor 1.5%,transparent);transition:border-color .15s ease,background .15s ease}
.zy-mode:hover{background:color-mix(in srgb,currentColor 4%,transparent);border-color:color-mix(in srgb,currentColor 30%,transparent)}
.zy-mode.selected{border-color:color-mix(in srgb,#4f8cff 72%,currentColor);background:linear-gradient(145deg,color-mix(in srgb,#4f8cff 11%,transparent),transparent)}
.zy-mode:focus-within{outline:2px solid color-mix(in srgb,#4f8cff 55%,transparent);outline-offset:2px}
.zy-mode input{position:absolute;opacity:0;pointer-events:none}
.zy-mode-top{display:flex;align-items:center;gap:7px}
.zy-radio{width:14px;height:14px;border:1.5px solid color-mix(in srgb,currentColor 35%,transparent);border-radius:50%;display:inline-grid;place-items:center;flex:none}
.zy-radio::after{content:"";width:7px;height:7px;border-radius:50%;background:transparent}
.zy-mode.selected .zy-radio{border-color:#4f8cff}
.zy-mode.selected .zy-radio::after{background:#4f8cff}
.zy-mode-title{font-weight:650;font-size:12.5px}
.zy-tag{margin-left:auto;font-size:10px;line-height:1;border-radius:999px;padding:4px 7px;white-space:nowrap;background:color-mix(in srgb,#4f8cff 14%,transparent);color:#6ea8fe;border:1px solid color-mix(in srgb,#4f8cff 30%,transparent)}
.zy-tag.brand{background:linear-gradient(135deg,color-mix(in srgb,#8a7dff 22%,transparent),color-mix(in srgb,#4f8cff 18%,transparent));color:#b9b2ff;border-color:color-mix(in srgb,#8a7dff 35%,transparent)}
.zy-mode-desc{margin:7px 0 8px;opacity:.68;font-size:11.5px;min-height:33px}
.zy-mode-meta{display:flex;gap:5px;flex-wrap:wrap}
.zy-mini{font-size:10.5px;opacity:.58;border:1px solid color-mix(in srgb,currentColor 12%,transparent);border-radius:6px;padding:2px 5px}
.zy-auto{display:flex;flex-direction:column;gap:11px;padding:12px 14px 14px}
.zy-row{display:flex;justify-content:space-between;gap:14px;align-items:flex-start;padding-top:11px;border-top:1px solid color-mix(in srgb,currentColor 10%,transparent)}
.zy-row:first-child{padding-top:0;border-top:0}
.zy-row-info{min-width:0}
.zy-row-title{display:block;font-weight:600;font-size:12.5px}
.zy-row-desc{display:block;margin-top:2px;opacity:.66;font-size:11.5px}
.zy-row-control{display:flex;gap:7px;align-items:center;flex:none}
.zy-input{width:70px;height:28px;border-radius:7px;border:1px solid color-mix(in srgb,currentColor 28%,transparent);background:transparent;color:inherit;padding:0 8px;font:inherit;font-size:12px;font-family:"JetBrains Mono",Consolas,monospace}
.zy-input:focus{outline:none;border-color:#4f8cff;box-shadow:0 0 0 3px color-mix(in srgb,#4f8cff 14%,transparent)}
.zy-input:disabled{opacity:.5}
.zy-quick{display:flex;gap:5px;flex-wrap:wrap;margin-top:7px}
.zy-quick button{border:1px solid color-mix(in srgb,currentColor 14%,transparent);background:transparent;color:inherit;border-radius:6px;padding:3px 7px;font-size:10.5px;opacity:.7;cursor:pointer}
.zy-quick button:hover{opacity:1;border-color:color-mix(in srgb,currentColor 30%,transparent)}
.zy-quick button:disabled{opacity:.35;cursor:not-allowed}
.zy-flow{padding:10px 11px;border-radius:9px;background:color-mix(in srgb,currentColor 2%,transparent);border:1px solid color-mix(in srgb,currentColor 11%,transparent)}
.zy-flow-title{opacity:.6;font-size:11px;margin-bottom:6px}
.zy-flow-line{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.zy-state{border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:6px;padding:3px 6px;font-size:10.5px;font-family:"JetBrains Mono",Consolas,monospace;opacity:.72}
.zy-state.hot{color:#6ea8fe;border-color:color-mix(in srgb,#4f8cff 35%,transparent);background:color-mix(in srgb,#4f8cff 8%,transparent)}
.zy-arrow{opacity:.45;font-size:10.5px}
.zy-inline-note{opacity:.68;font-size:11.5px;padding:8px 10px;border-radius:8px;background:color-mix(in srgb,currentColor 4%,transparent);border:1px dashed color-mix(in srgb,currentColor 15%,transparent)}
.zy-fieldset{display:flex;flex-direction:column;gap:0;padding:12px 14px 14px}
.zy-fieldset .zy-row{padding:11px 0 0}
.zy-fieldset .zy-row:first-child{padding-top:0}
.zy-seg{display:inline-flex;padding:3px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:8px;background:transparent}
.zy-seg button{border:0;background:transparent;color:inherit;border-radius:6px;padding:4px 8px;cursor:pointer;font-size:11.5px;opacity:.68;white-space:nowrap}
.zy-seg button[aria-pressed="true"]{background:color-mix(in srgb,#4f8cff 18%,transparent);color:inherit;opacity:1;box-shadow:inset 0 0 0 1px color-mix(in srgb,#4f8cff 35%,transparent)}
.zy-seg button:disabled{opacity:.35;cursor:not-allowed}
.zy-preview-body{padding:11px 14px 14px}
.zy-preview-mode{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:10px}
.zy-preview-label{font-size:14px;font-weight:700;color:#6ea8fe}
.zy-metrics{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-bottom:11px}
.zy-metric{border:1px solid color-mix(in srgb,currentColor 12%,transparent);border-radius:9px;padding:8px 9px;min-width:0;background:color-mix(in srgb,currentColor 2%,transparent)}
.zy-metric .k{opacity:.55;font-size:10px}
.zy-metric .v{margin-top:2px;font-weight:650;font-size:11.5px}
.zy-metric .v small{display:block;font-weight:400;opacity:.6;font-size:10px;margin-top:2px;white-space:nowrap}
.zy-rule-box{border:1px solid color-mix(in srgb,currentColor 11%,transparent);border-radius:9px;padding:9px 10px}
.zy-rule-head{display:flex;justify-content:space-between;opacity:.55;font-size:10.5px;margin-bottom:6px}
.zy-rule-list{margin:0;padding:0 0 0 14px;opacity:.7;font-size:11.5px}
.zy-rule-list li{margin:3px 0}
.zy-warn{color:#f2b75c;background:color-mix(in srgb,#f2b75c 10%,transparent);border:1px solid color-mix(in srgb,#f2b75c 30%,transparent);border-radius:8px;padding:7px 9px;font-size:11px;margin-bottom:9px}
.zy-footnote{opacity:.5;font-size:10.5px;margin:10px 0 0}
.zy-tips{padding:12px 14px}
.zy-tips h3{font-size:12px;margin:0 0 5px}
.zy-tips p{margin:0;opacity:.65;font-size:11.5px}
.zy-footer{display:flex;gap:8px;justify-content:flex-end;align-items:center;padding-top:4px}
.zy-status{opacity:.72;font-size:11.5px;margin-right:auto}
.zy-status.dirty{color:#f2b75c;opacity:1}
.zy-status.saved{color:#49c97e;opacity:1}
.zy-err{color:#ff6b72;font-size:11.5px;margin-right:auto}
.zy-summary{opacity:.85;font-size:13px}
@container (max-width: 720px){.zy-grid{grid-template-columns:1fr}.zy-modes{grid-template-columns:1fr}}
@media (max-width: 900px){.zy-grid{grid-template-columns:1fr}.zy-modes{grid-template-columns:1fr}}
`;
    function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }
    function pick(v) {
      const o = v && typeof v === 'object' ? v : {};
      const neutral = o.trailingNeutral === 'full' ? 'full' : o.trailingNeutral === 'off' ? 'off' : o.trailingNeutral === 'short' ? 'short' : 'auto';
      const anchor = Number(o.stableAnchorEvery);
      return {
        trailingNeutral: neutral,
        trailingReminder: o.trailingReminder === 'off' ? 'off' : 'stream',
        maxPerTurn: Number.isFinite(Number(o.maxPerTurn)) ? clamp(Math.round(Number(o.maxPerTurn)), 0, 50) : 3,
        stableAnchorEvery: Number.isFinite(anchor) ? clamp(Math.round(anchor), 0, 20) : 3,
      };
    }
    function same(a, b) { return FIELDS.every(k => a[k] === b[k]); }
    function Button(props, fallbackVariant) {
      if (typeof PButton === 'function') return h(PButton, props);
      return h('button', Object.assign({}, props, { variant: fallbackVariant }), props.children);
    }

    function makePanel(ctx) {
      const form = ctx.configForms.get(NS);
      return function ZhYayanPanel(props) {
        const view = props && props.view;
        const [snap, setSnap] = React.useState(() => form.getSnapshot());
        const [draft, setDraft] = React.useState(null);
        const [busy, setBusy] = React.useState(false);
        const [msg, setMsg] = React.useState('');
        const [err, setErr] = React.useState('');
        React.useEffect(() => form.subscribe(() => { try { setSnap(form.getSnapshot()); } catch (e) {} }), []);
        const base = React.useMemo(() => (snap && snap.value ? pick(snap.value) : null), [snap]);
        React.useEffect(() => { if (base && draft === null) setDraft(base); }, [base, draft]);
        if (view === 'summary') return h('span', { className: 'zy-summary' }, 'dsh-zh-yayan：固定强段 + auto 自适应（每轮首步/稳定锚 + 尾部提前发现 + 漂移纠正）');
        if (!snap) return h('div', { className: 'zy-panel' }, h('div', { className: 'zy-note' }, '正在加载设置…'));
        if (snap.status === 'unavailable') return h('div', { className: 'zy-panel' }, h('div', { className: 'zy-note' }, '设置不可用：Host 未暴露 dsh-zh-yayan 的配置（请确认 dsh-zh-yayan 已启用且导出了 Config）'));
        if (snap.status === 'loading' || !base || !draft) return h('div', { className: 'zy-panel' }, h('div', { className: 'zy-note' }, '正在加载设置…'));
        const writable = snap.writable !== false;
        const dirty = !same(draft, base);
        const mode = draft.trailingNeutral;
        const info = MODES[mode] || MODES.short;
        const auto = mode === 'auto';
        const streamOn = draft.trailingReminder !== 'off';
        const update = (k, v) => { setDraft(Object.assign({}, draft, { [k]: v })); setMsg(''); setErr(''); };
        const discard = () => { setDraft(base); setMsg(''); setErr(''); };
        const reset = () => {
          if (!writable || busy) return;
          setDraft(Object.assign({}, DEFAULTS));
          setMsg('已恢复默认值（尚未保存）'); setErr('');
        };
        const save = () => {
          if (!writable || busy || !dirty) return;
          const changed = FIELDS.filter(k => draft[k] !== base[k]);
          if (changed.length === 0) return;
          setBusy(true); setErr(''); setMsg('保存中…');
          (async () => {
            try {
              for (const k of changed) {
                const ok = await Promise.resolve(form.set(k, draft[k]));
                if (ok === false) throw new Error('Host 拒绝写入：' + k);
              }
              setMsg('已保存并生效（热偏好，无需重启）');
            } catch (e) {
              setErr('保存失败：' + (e && e.message ? e.message : String(e)));
              setMsg('');
            } finally { setBusy(false); }
          })();
        };

        const numberInput = (key, min, max, ariaLabel, extraDisabled) => h('input', {
          type: 'number', className: 'zy-input', min, max, step: 1, inputMode: 'numeric',
          value: String(draft[key]), disabled: !writable || busy || !!extraDisabled, 'aria-label': ariaLabel,
          onChange: (e) => {
            if (e.target.value === '') return;
            const n = Number(e.target.value);
            if (Number.isFinite(n)) update(key, clamp(Math.round(n), min, max));
          }
        });

        const modeCard = (id) => {
          const m = MODES[id];
          return h('label', { className: 'zy-mode' + (mode === id ? ' selected' : ''), key: id },
            h('input', { type: 'radio', name: 'zy-trailingNeutral', value: id, checked: mode === id, disabled: !writable || busy, onChange: () => update('trailingNeutral', id) }),
            h('div', { className: 'zy-mode-top' },
              h('span', { className: 'zy-radio' }),
              h('span', { className: 'zy-mode-title' }, m.title),
              h('span', { className: 'zy-tag' + (m.tagClass || '') }, m.tag)),
            h('p', { className: 'zy-mode-desc' }, m.desc),
            h('div', { className: 'zy-mode-meta' }, m.meta.map((x) => h('span', { className: 'zy-mini', key: x }, x))));
        };

        const quick = (n, label) => h('button', {
          type: 'button', key: n, disabled: !writable || busy,
          onClick: () => update('stableAnchorEvery', n)
        }, label);

        const statusNode = err
          ? h('span', { className: 'zy-err', role: 'alert' }, err)
          : (msg ? h('span', { className: 'zy-status' + (msg.indexOf('已保存') === 0 ? ' saved' : ''), role: 'status' }, msg)
            : (busy ? h('span', { className: 'zy-status' }, '保存中…')
              : (dirty ? h('span', { className: 'zy-status dirty' }, '有未保存的修改') : h('span', { className: 'zy-status' }, '没有未保存的修改'))));

        const cardHead = (title, sub, kbd) => h('div', { className: 'zy-card-head' },
          h('div', null, h('div', { className: 'zy-card-title' }, title), sub ? h('p', { className: 'zy-card-sub' }, sub) : null),
          kbd ? h('code', { className: 'zy-kbd' }, kbd) : null);

        const autoPanel = h('section', { className: 'zy-card' },
          cardHead('自适应参数', '只在 trailingNeutral = auto 时生效。', 'stableAnchorEvery'),
          h('div', { className: 'zy-auto' },
            h('div', { className: 'zy-row' },
              h('div', { className: 'zy-row-info' },
                h('span', { className: 'zy-row-title' }, '稳定期短锚间隔'),
                h('span', { className: 'zy-row-desc' }, '每完成 N 个有效 reasoning 步，在下一次请求前追加一次 28 字短便签；0 = 关闭周期锚（仍保留每轮首步锚）。'),
                h('div', { className: 'zy-quick' },
                  quick(0, '0 · 每轮首步'), quick(3, '3 · 推荐'), quick(5, '5'), quick(10, '10'))),
              h('div', { className: 'zy-row-control' }, numberInput('stableAnchorEvery', 0, 20, '稳定期短锚间隔'), h('span', { className: 'zy-mini' }, '步'))),
            h('div', { className: 'zy-flow' },
              h('div', { className: 'zy-flow-title' }, '漂移检测与回稳'),
              h('div', { className: 'zy-flow-line' },
                h('span', { className: 'zy-state hot' }, 'STABLE'),
                h('span', { className: 'zy-arrow' }, '— 每轮首步 / 每 N 步 →'),
                h('span', { className: 'zy-state' }, 'WATCH'),
                h('span', { className: 'zy-arrow' }, '— 尾部英文 / 连续 2 次 mixed →'),
                h('span', { className: 'zy-state' }, 'DRIFT'),
                h('span', { className: 'zy-arrow' }, '— 连续 2 步高置信度 zh →'),
                h('span', { className: 'zy-state' }, 'RECOVER'))),
            h('div', { className: 'zy-inline-note' }, '进入 ', h('strong', null, 'DRIFT'), ' 后，下一步起每步追加【语言纠正】；不受「每轮最多纠正次数」限制。整段英文、首句英文、尾部两句英文或连续 mixed 都会立即升级；单句短英文只进入 WATCH。')));

        const preview = h('aside', { className: 'zy-stack' },
          h('section', { className: 'zy-card' },
            cardHead('生效预览', '切换模式后立即更新的只读摘要。', '实时'),
            h('div', { className: 'zy-preview-body' },
              !streamOn ? h('div', { className: 'zy-warn' }, '尾部临时提醒已关闭：只剩固定 system 强段，auto 的锚点和纠正都不会触发。') : null,
              h('div', { className: 'zy-preview-mode' },
                h('span', { className: 'zy-preview-label' }, info.title.split(' · ')[0]),
                h('span', { className: 'zy-mini' }, info.tag)),
              h('div', { className: 'zy-metrics' },
                h('div', { className: 'zy-metric' }, h('div', { className: 'k' }, '额外 token'), h('div', { className: 'v' }, info.tokens, h('small', null, info.tokensSub))),
                h('div', { className: 'zy-metric' }, h('div', { className: 'k' }, '注入频率'), h('div', { className: 'v' }, info.freq, h('small', null, info.freqSub)))),
              h('div', { className: 'zy-rule-box' },
                h('div', { className: 'zy-rule-head' }, h('span', null, '会怎样发生'), h('span', null, mode === 'auto' ? '下一步 / 每步' : (mode === 'off' ? '下一步' : '每请求'))),
                h('ul', { className: 'zy-rule-list' }, info.rules.map(x => h('li', { key: x }, x)))),
              h('p', { className: 'zy-footnote' }, '固定 system 强段约 67 tokens / 请求，所有模式相同；以上为便签增量。'))),
          h('section', { className: 'zy-card zy-tips' },
            h('h3', null, '说明'),
            h('p', null, '「保存」写回当前 profile 的插件配置；「放弃」恢复上次保存值。热偏好修改后无需重启。')));

        const channel = h('section', { className: 'zy-card' },
          cardHead('注入与纠偏', '控制临时提醒通道，以及固定模式的纠偏上限。', 'llm/stream'),
          h('div', { className: 'zy-fieldset' },
            h('div', { className: 'zy-row' },
              h('div', { className: 'zy-row-info' },
                h('span', { className: 'zy-row-title' }, '尾部临时提醒通道'),
                h('span', { className: 'zy-row-desc' }, '打开时，每次请求只在 llm/stream 给克隆的 messages 末尾临时追加一条 system 提醒；原请求不变，不落盘、不进 UI、不累积历史。')),
              h('div', { className: 'zy-row-control' },
                h('div', { className: 'zy-seg', role: 'group', 'aria-label': '尾部临时提醒通道' },
                  h('button', { type: 'button', 'aria-pressed': String(draft.trailingReminder === 'stream'), disabled: !writable || busy, onClick: () => update('trailingReminder', 'stream') }, 'stream · 启用'),
                  h('button', { type: 'button', 'aria-pressed': String(draft.trailingReminder === 'off'), disabled: !writable || busy, onClick: () => update('trailingReminder', 'off') }, 'off · 关闭')))),
            h('div', { className: 'zy-row' },
              h('div', { className: 'zy-row-info' },
                h('span', { className: 'zy-row-title' }, '每轮最多纠正次数'),
                h('span', { className: 'zy-row-desc' }, '同一个 turn 内最多追加【语言纠正】的次数（0–50）；连续英文隔步提醒，新 turn 重置。仅 short/full/off 使用。')),
              h('div', { className: 'zy-row-control' }, numberInput('maxPerTurn', 0, 50, '每轮最多纠正次数', auto), h('span', { className: 'zy-mini' }, '次'))),
            auto ? h('div', { className: 'zy-inline-note' }, '当前为 auto 模式：漂移期每步纠正，不使用「每轮最多纠正次数」；该输入已禁用。') : null));

        return h('div', { className: 'zy-panel' },
          h('style', null, CSS),
          h('p', { className: 'zy-note' }, '修改后点「保存」生效：写入 Host 的 volatile 热偏好，无需重启。提示便签仅在请求时临时追加到 messages 末尾，不进入会话历史或界面。'),
          h('div', { className: 'zy-grid' },
            h('div', { className: 'zy-stack' },
              h('section', { className: 'zy-card' },
                cardHead('中性便签模式', '选择固定策略，或让插件按思考语言自适应。', 'trailingNeutral'),
                h('div', { className: 'zy-modes', role: 'radiogroup', 'aria-label': '中性便签模式' }, MODE_ORDER.map(modeCard))),
              auto ? autoPanel : null,
              channel),
            preview),
          h('div', { className: 'zy-footer' },
            statusNode,
            Button({ type: 'button', variant: 'outline', disabled: !writable || busy, onClick: reset, children: '恢复默认' }, 'outline'),
            Button({ type: 'button', variant: 'outline', disabled: !writable || busy || !dirty, onClick: discard, children: '放弃' }, 'outline'),
            Button({ type: 'button', variant: 'primary', disabled: !writable || busy || !dirty, onClick: save, children: busy ? '保存中…' : '保存' }, 'primary')));
      };
    }

    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        try {
          const Panel = makePanel(ctx);
          const style = document.createElement('style');
          style.setAttribute('data-dsh-zh-yayan', '');
          style.textContent = CSS;
          document.head.appendChild(style);
          ctx.effect(() => () => { try { style.remove(); } catch (e) {} });
          try { ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: NS }, props => h(Panel, { view: props && props.view }))); } catch (e) {}
          try { ctx.slots.inject('plugins.row.config', () => ctx.slots.register({ name: 'plugins.row.config', key: NS + '#' + NS }, props => h(Panel, { view: props && props.view }))); } catch (e) {}
        } catch (e) { try { console.error('[dsh-zh-yayan client]', e); } catch (_) {} }
      },
    };
  },
});
