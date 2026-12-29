// Shell: rail, panel/workspace size, symbol sync, keyboard.
const ORDER = [
  'market',
  'watchlist',
  'screener',
  'alerts',
  'calendar',
  'fundamentals',
  'options',
  'strategy',
  'portfolio',
];
let toastT;
function toast(t) {
  const el = $('#toast');
  el.textContent = t;
  el.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('on'), 2600);
}
function drawChart() {
  const s = BY[S.sym];
  const r = rng(s.sym + 'ohlc');
  const all = s.closes.map((c, i) => {
    const o = i ? s.closes[i - 1] : c;
    const k = c * 0.006 * s.vol;
    return { o, c, h: Math.max(o, c) + r() * k, l: Math.min(o, c) - r() * k };
  });
  $('#chart').innerHTML =
    viz(
      0,
      (w, h) => {
        const n = Math.floor((w - 60) / 8);
        const b = all.slice(-n);
        const lo = Math.min(...b.map((x) => x.l));
        const hi = Math.max(...b.map((x) => x.h));
        const Y = (v) => h - 40 - ((v - lo) / (hi - lo)) * (h - 170);
        return (
          [0, 1, 2, 3, 4, 5]
            .map((k) => {
              const v = lo + ((hi - lo) * k) / 5;
              return `<line class="grid" x2="${w - 60}" y1="${Y(v)}" y2="${Y(v)}"/><text class="ax" x="${w - 8}" y="${Y(v) + 4}" text-anchor="end">${num(v)}</text>`;
            })
            .join('') +
          b
            .map((x, i) => {
              const X = i * 8 + 4;
              const c = `var(--${x.c >= x.o ? 'up' : 'down'})`;
              return `<line x1="${X}" x2="${X}" y1="${Y(x.h)}" y2="${Y(x.l)}" stroke="${c}"/><rect x="${X - 2.5}" width="5" y="${Y(Math.max(x.o, x.c))}" height="${Math.max(1, Math.abs(Y(x.o) - Y(x.c)))}" fill="${c}"/>`;
            })
            .join('')
        );
      },
      null,
      `${s.sym} daily chart`,
    ) +
    `<div class="glass card-float"><b>${s.sym}</b> <span class="mut">${s.name}</span><div><span class="price">${num(s.last)}</span> <span class="n ${dir(s.chg)}">${pct(s.chg)}</span></div></div>`;
  mount($('#chart'));
}
function render(resetScroll) {
  const d = SECTIONS[S.sec];
  const body = $('#body');
  const y = body.scrollTop;
  const f = document.activeElement;
  const key = f?.dataset?.act
    ? `[data-act="${f.dataset.act}"][data-v="${CSS.escape(f.dataset.v || '')}"]`
    : null;
  $('#shell').classList.toggle('panel', S.size === 'panel');
  $('#head').innerHTML =
    d.head() +
    `<button class="btn sm size" data-act="size" title="${S.size === 'panel' ? 'Expand to full width' : 'Dock beside the chart'} (E)" aria-label="${S.size === 'panel' ? 'Expand to full width' : 'Dock beside chart'}">${icon(S.size === 'panel' ? 'expand' : 'dock', 14)}${S.size === 'panel' ? '' : 'Dock beside chart'}</button>`;
  body.innerHTML = d.body();
  $('#rail').innerHTML = ORDER.slice()
    .sort((a, b) => SECTIONS[a].group - SECTIONS[b].group)
    .map(
      (k, i, a) =>
        (i && SECTIONS[k].group !== SECTIONS[a[i - 1]].group ? '<hr/>' : '') +
        `<button data-act="go" data-v="${k}" ${k === S.sec ? 'aria-current="page"' : ''} title="${SECTIONS[k].title} (${ORDER.indexOf(k) + 1})">${icon(k, 18)}${SECTIONS[k].title === 'Fundamentals' ? 'Financials' : SECTIONS[k].title}</button>`,
    )
    .join('');
  if (S.size === 'panel') drawChart();
  else $('#chart').innerHTML = '';
  mount(body);
  d.after?.();
  body.scrollTop = resetScroll ? 0 : y;
  if (key) $(key)?.focus({ preventScroll: true });
  $('#notes').innerHTML =
    `<h2>${d.title}: what changes</h2><dl><dt>Today</dt><dd>${d.notes[0]}</dd><dt>Proposed</dt>${d.notes
      .slice(1)
      .map((n) => `<dd style="margin-bottom:8px">${n}</dd>`)
      .join('')}</dl>`;
  history.replaceState(null, '', `#${S.sec}${S.size === 'panel' ? '/panel' : ''}`);
}
const go = (k) => {
  S.sec = k;
  render(true);
};
const GLOBAL = {
  go,
  size: () => {
    S.size = S.size === 'panel' ? 'work' : 'panel';
    render(true);
  },
  sym: (v) => {
    S.sym = v;
    if (S.sec === 'market' || S.sec === 'portfolio')
      S.sec = 'watchlist' in SECTIONS && MINE.has(v) ? 'watchlist' : 'fundamentals';
    else if (S.sec === 'screener') S.sc.open = v;
    render(S.sec !== 'screener');
  },
  jump: (v, el) => {
    S.sym = el.dataset.sym;
    if (v === 'chart') S.size = 'panel';
    else S.sec = v;
    render(true);
  },
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const { act, v } = el.dataset;
  const h = SECTIONS[S.sec].on[act];
  if (h) {
    if (h(v, el) !== false) render();
  } else GLOBAL[act]?.(v, el);
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const k = e.target.dataset.form;
  const inp = e.target.querySelector('input');
  const q = inp.value.trim();
  if (k === 'ask') SECTIONS.screener.ask(q);
  else if (k === 'trade') SECTIONS.portfolio.trade(q);
  else if (e.target.id === 'cmd') {
    const sec = ORDER.find((o) => q && SECTIONS[o].title.toLowerCase().startsWith(q.toLowerCase()));
    if (BY[q.toUpperCase()]) {
      S.sym = q.toUpperCase();
      if (S.sec === 'screener') S.sc.open = S.sym;
      render();
    } else if (sec) go(sec);
    else return toast(`No symbol or section called “${q}” in the sample data.`);
    inp.value = '';
    inp.blur();
  }
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.range) SECTIONS.screener.range(t);
  else if (t.id === 'fwd') {
    S.op.fwd = +t.value;
    render();
    $('#fwd').focus();
  } else if (t.dataset.st) {
    const k = t.dataset.st;
    S.st[k] = +t.value;
    if (S.st.slow <= S.st.fast) {
      if (k === 'fast') S.st.slow = S.st.fast + 5;
      else S.st.fast = Math.max(5, S.st.slow - 5);
    }
    for (const x of ['fast', 'slow', 'stop']) {
      const i = $(`[data-st="${x}"]`);
      i.value = S.st[x];
      i.parentElement.querySelector('b').textContent = S.st[x] + (x === 'stop' ? '%' : ' days');
    }
    $('#s-f').textContent = S.st.fast;
    $('#s-s').textContent = S.st.slow;
    $('#s-x').textContent = S.st.stop;
    $('#st-res').innerHTML = SECTIONS.strategy.res();
    mount($('#st-res'));
  }
});
document.addEventListener('change', (e) => {
  const k = e.target.dataset.al;
  if (!k) return;
  const v = e.target.value;
  if (k === 'sym') S.sym = v;
  else if (k === 'lvl') S.al.lvl = +v || BY[S.sym].last;
  else {
    S.al[k] = v;
    if (k === 'op') S.al.for = null;
  }
  render();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('#notes').hidden = true;
    $('#notes-btn').setAttribute('aria-expanded', false);
    if (S.sec === 'screener' && S.sc.open) {
      S.sc.open = null;
      render();
    }
  }
  if (e.metaKey || e.ctrlKey || e.altKey || /INPUT|SELECT/.test(e.target.tagName)) return;
  if (e.key === 'Enter' && e.target.matches('tr[data-act], g[data-act]'))
    e.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  else if (e.key === '/') {
    e.preventDefault();
    $('#cmd-in').focus();
  } else if (e.key === 'e') GLOBAL.size();
  else if (ORDER[+e.key - 1]) go(ORDER[+e.key - 1]);
});
$('#cmd-ic').innerHTML = icon('search', 15);
$('#notes-btn').innerHTML = icon('bulb', 15) + '<span>What changes</span>';
$('#notes-btn').onclick = (e) => {
  const n = $('#notes');
  n.hidden = !n.hidden;
  e.currentTarget.setAttribute('aria-expanded', !n.hidden);
};
$('#theme').innerHTML = icon('sun', 16);
$('#theme').onclick = () => {
  const h = document.documentElement;
  h.dataset.theme = h.dataset.theme === 'dark' ? 'light' : 'dark';
};
$('#syms').innerHTML = STOCKS.map((s) => `<option value="${s.sym}">${s.name}</option>`).join('');
const fromHash = () => {
  const [k, z] = location.hash.slice(1).split('/');
  if (SECTIONS[k]) S.sec = k;
  S.size = z === 'panel' ? 'panel' : 'work';
};
window.addEventListener('hashchange', () => {
  fromHash();
  render(true);
});
fromHash();
render(true);
