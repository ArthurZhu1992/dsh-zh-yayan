
window.__ModuleLoader__.load({
  id: 'dsh-zh-yayan',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-zh-yayan';
    let prim = {};
    try { prim = require('@deepseek-ai/dsh-client-ui-primitives') || {}; } catch (e) { prim = {}; }
    const PButton = prim.Button;
    const PSwitch = prim.Switch;
    const PInput = prim.Input;

    const CSS = [
      '.zy-panel{display:flex;flex-direction:column;gap:2px;font-size:13px;color:inherit;line-height:1.5}',
      '.zy-note{opacity:.68;font-size:12px;margin:0 0 6px}',
      '.zy-field{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:9px 0;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent)}',
      '.zy-info{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}',
      '.zy-title{font-weight:600}',
      '.zy-desc{opacity:.68;font-size:12px;line-height:1.5}',
      '.zy-control{flex:0 0 auto;display:flex;align-items:center;gap:8px;min-height:28px}',
      '.zy-select{height:28px;border-radius:6px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit;padding:0 8px;font:inherit;min-width:230px}',
      '.zy-select option{color:#111;background:#fff}',
      '.zy-fold{margin-top:4px}',
      '.zy-fold-btn{display:flex;align-items:center;justify-content:space-between;width:100%;background:transparent;border:0;color:inherit;padding:9px 0;font:inherit;font-weight:600;cursor:pointer;text-align:left}',
      '.zy-fold-body{display:flex;flex-direction:column}',
      '.zy-footer{display:flex;gap:8px;justify-content:flex-end;align-items:center;padding-top:10px}',
      '.zy-status{opacity:.72;font-size:12px;margin-right:auto}',
      '.zy-err{color:#e5484d;font-size:12px;margin-right:auto}',
      '.zy-summary{opacity:.85;font-size:13px}',
      '.zy-card{list-style:none;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:10px;padding:10px 12px;margin:6px 0}',
      '.zy-card-head{display:flex;align-items:center;justify-content:space-between;width:100%;background:transparent;border:0;color:inherit;font:inherit;cursor:pointer;padding:0;text-align:left}',
      '.zy-card-name{font-weight:600;display:block}',
      '.zy-card-desc{opacity:.68;font-size:12px;display:block;margin-top:2px}',
      '.zy-card-body{margin-top:10px}',
      '.zy-badge{font-size:11px;opacity:.6;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:999px;padding:1px 8px;white-space:nowrap}',
    ].join('\n');

    const FIELDS = ['trailingNeutral', 'trailingReminder', 'maxPerTurn'];
    function pick(v) {
      const o = v && typeof v === 'object' ? v : {};
      return {
        trailingNeutral: o.trailingNeutral === 'full' ? 'full' : o.trailingNeutral === 'off' ? 'off' : 'short',
        trailingReminder: o.trailingReminder === 'off' ? 'off' : 'stream',
        maxPerTurn: Number.isFinite(Number(o.maxPerTurn)) ? Math.max(0, Math.min(50, Math.round(Number(o.maxPerTurn)))) : 3,
      };
    }
    function same(a, b) { return FIELDS.every(k => a[k] === b[k]); }
    function Button(props, fallbackVariant) {
      if (typeof PButton === 'function') return h(PButton, props);
      const next = Object.assign({}, props, { variant: fallbackVariant });
      return h('button', next, props.children);
    }
    function InlineInput(props) {
      if (typeof PInput === 'function') return h(PInput, props);
      return h('input', Object.assign({ style: { width: '90px' } }, props));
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
        const [foldOpen, setFoldOpen] = React.useState(false);
        React.useEffect(() => form.subscribe(() => { try { setSnap(form.getSnapshot()); } catch (e) {} }), []);
        const base = React.useMemo(() => (snap && snap.value ? pick(snap.value) : null), [snap]);
        React.useEffect(() => { if (base && draft === null) setDraft(base); }, [base, draft]);
        if (view === 'summary') return h('span', { className: 'zy-summary' }, 'dsh-zh-yayan：固定强段落 + 每请求临时提醒（short/full/off）+ 英文时按需纠正');
        if (!snap) return h('div', { className: 'zy-panel' }, h('div', { className: 'zy-note' }, '正在加载设置…'));
        if (snap.status === 'unavailable') return h('div', { className: 'zy-panel' }, h('div', { className: 'zy-note' }, '设置不可用：Host 未暴露 dsh-zh-yayan 的配置（请确认 dsh-zh-yayan 已启用且导出了 Config）'));
        if (snap.status === 'loading' || !base || !draft) return h('div', { className: 'zy-panel' }, h('div', { className: 'zy-note' }, '正在加载设置…'));
        const writable = snap.writable !== false;
        const dirty = !same(draft, base);
        const update = (k, v) => { setDraft(Object.assign({}, draft, { [k]: v })); setMsg(''); setErr(''); };
        const discard = () => { setDraft(base); setMsg(''); setErr(''); };
        const save = () => {
          if (!writable || busy) return;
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
            } catch (e) { setErr('保存失败：' + (e && e.message ? e.message : String(e))); setMsg(''); }
            finally { setBusy(false); }
          })();
        };
        const field = (key, title, desc, control) => h('div', { className: 'zy-field', key },
          h('div', { className: 'zy-info' }, h('label', { className: 'zy-title' }, title), desc ? h('small', { className: 'zy-desc' }, desc) : null),
          h('div', { className: 'zy-control' }, control));
        const select = (value, options, onChange) => h('select', { className: 'zy-select', value, disabled: !writable || busy, onChange: e => onChange(e.target.value) },
          options.map(o => h('option', { key: o[0], value: o[0] }, o[1])));
        return h('div', { className: 'zy-panel' },
          h('style', null, CSS),
          h('p', { className: 'zy-note' }, '修改后点「保存」生效：写入 Host 的 volatile 热偏好，不用重启；不落盘、不进历史、不刷屏。'),
          field('trailingNeutral', '中性便签模式', 'short：压缩版（默认，约17 tokens）；full：完整版（约46 tokens）；off：不带中性便签，仅上一步英文时贴【语言纠正】。',
            select(draft.trailingNeutral, [['short', 'short — 压缩版（默认）'], ['full', 'full — 完整版'], ['off', 'off — 仅英文时纠正']], v => update('trailingNeutral', v))),
          field('trailingReminder', '尾部临时提醒', 'stream：每请求在 llm/stream 临时贴一张便签（不落盘、不进 UI、不累积历史）；off：关闭，只保留 system 强段落。',
            select(draft.trailingReminder, [['stream', 'stream — 启用'], ['off', 'off — 关闭']], v => update('trailingReminder', v))),
          h('div', { className: 'zy-fold' },
            h('button', { type: 'button', className: 'zy-fold-btn', 'aria-expanded': foldOpen, onClick: () => setFoldOpen(o => !o) },
              h('span', null, '提醒与默认参数'), h('span', { 'aria-hidden': true }, foldOpen ? '▾' : '▸')),
            foldOpen ? h('div', { className: 'zy-fold-body' },
              field('maxPerTurn', '每轮最多纠正次数', '同一个 turn 内最多追加【语言纠正】的次数（0–50）；连续英文隔步提醒，新 turn 重置。',
                h(InlineInput, { type: 'number', min: 0, max: 50, step: 1, value: String(draft.maxPerTurn), disabled: !writable || busy, onChange: e => { const n = Number(e.target.value); if (Number.isFinite(n)) update('maxPerTurn', Math.max(0, Math.min(50, Math.round(n)))); } })))
            : null),
          h('div', { className: 'zy-footer' },
            err ? h('span', { className: 'zy-err', role: 'alert' }, err) : (msg ? h('span', { className: 'zy-status', role: 'status' }, msg) : (dirty ? h('span', { className: 'zy-status' }, '有未保存的修改') : null)),
            Button({ type: 'button', variant: 'outline', disabled: !writable || busy || !dirty, onClick: discard, children: '放弃' }, 'outline'),
            Button({ type: 'button', variant: 'primary', disabled: !writable || busy || !dirty, onClick: save, children: busy ? '保存中…' : '保存' }, 'primary'))
        );
      };
    }

    function makeCard(ctx) {
      const Panel = makePanel(ctx);
      return function SettingsCard() {
        const [open, setOpen] = React.useState(false);
        return h('li', { className: 'zy-card', 'data-open': open },
          h('button', { type: 'button', className: 'zy-card-head', 'aria-expanded': open, onClick: () => setOpen(o => !o) },
            h('span', null, h('span', { className: 'zy-card-name' }, 'dsh-zh-yayan'), h('span', { className: 'zy-card-desc' }, '固定强段落 + 每请求临时提醒（short / full / off）+ 英文时按需纠正')),
            h('span', { 'aria-hidden': true }, open ? '▾' : '▸')),
          h('div', { className: 'zy-card-body', hidden: !open }, open ? h(Panel, { view: 'page' }) : null));
      };
    }

    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        try {
          const Panel = makePanel(ctx);
          const Card = makeCard(ctx);
          const style = document.createElement('style');
          style.setAttribute('data-dsh-zh-yayan', '');
          style.textContent = CSS;
          document.head.appendChild(style);
          ctx.effect(() => () => { try { style.remove(); } catch (e) {} });
          try { ctx.slots.inject('settings.plugin.item', () => ctx.slots.register({ name: 'settings.plugin.item', key: NS }, () => h(Card))); } catch (e) {}
          try { ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: NS }, props => h(Panel, { view: props && props.view }))); } catch (e) {}
          try { ctx.slots.inject('plugins.row.config', () => ctx.slots.register({ name: 'plugins.row.config', key: NS + '#' + NS }, props => h(Panel, { view: props && props.view }))); } catch (e) {}
        } catch (e) { try { console.error('[dsh-zh-yayan client]', e); } catch (_) {} }
      },
    };
  },
});
