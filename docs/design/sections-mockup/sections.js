// The sections. Each: {title, group, notes, head(), body(), on: {action(value, el)}}.
const S = {
  sec: 'screener',
  size: 'work',
  sym: 'AAPL',
  mk: { per: 'chg', sector: null },
  wl: { set: 'today', sort: ['chg', -1], view: 'table' },
  sc: {
    rec: [
      { f: 'mcap', min: 200, max: Infinity },
      { f: 'rsi', min: -Infinity, max: 50 },
    ],
    sectors: [],
    view: 'table',
    sort: ['mcap', -1],
    open: null,
  },
  fu: { basis: 'annual', i: 4, row: null },
  op: { exp: 2, legs: null, fwd: 0, tpl: 'Bull call spread', for: '' },
  al: { op: 'above', lvl: null, freq: 'once', to: 'Telegram' },
  cal: { w: 0, mine: false },
  st: { fast: 20, slow: 50, stop: 8 },
  pf: { tab: 'holdings', trades: false, range: 252 },
};
const PERIODS = [
  ['chg', '1D'],
  ['w1', '1W'],
  ['m1', '1M'],
  ['ytd', '1Y'],
];
const HOLD = [
  ['AAPL', 40, 243.03, 18],
  ['MSFT', 25, 410.04, 20],
  ['GOOGL', 35, 160.03, 15],
  ['NVDA', 60, 108.01, 10],
  ['JPM', 24, 221.5, 14],
  ['COST', 6, 702.2, 8],
  ['XOM', 40, 104.6, 8],
].map(([sym, q, avg, tgt]) => ({ s: BY[sym], q, avg, tgt }));
let CASH = 4221.2;
const LISTS = {
  Core: ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'JPM', 'COST'],
  Semis: ['NVDA', 'AMD', 'AVGO', 'TSM', 'ASML', 'QCOM', 'INTC'],
  Watching: ['LLY', 'NFLX', 'TSLA', 'XOM', 'CAT', 'DIS', 'NKE', 'PFE'],
};
const MINE = new Set([...HOLD.map((h) => h.s.sym), ...Object.values(LISTS).flat()]);

/* ---------- shared pieces ---------- */
const COL = {
  sym: {
    l: 'Symbol',
    get: (s) => s.sym,
    c: (s) => `<b>${s.sym}</b><span class="nm w">${s.name}</span>`,
  },
  last: { l: 'Last', r: 1, c: (s) => num(s.last) },
  chg: { l: 'Today', r: 1, p: 1 },
  w1: { l: '1 week', r: 1, p: 1 },
  m1: { l: '1 month', r: 1, p: 1 },
  ytd: { l: '1 year', r: 1, p: 1 },
  mcap: { l: 'Market cap', r: 1, c: (s) => big(s.mcap) },
  pe: { l: 'P/E', r: 1, c: (s) => num(s.pe, 1) },
  fpe: { l: 'Fwd P/E', r: 1, c: (s) => num(s.fpe, 1) },
  div: { l: 'Dividend', r: 1, c: (s) => (s.div ? num(s.div, 1) + '%' : '–') },
  rsi: { l: 'RSI', r: 1, c: (s) => num(s.rsi, 1) },
  relvol: { l: 'Rel volume', r: 1, c: (s) => num(s.relvol, 1) + '×' },
  off: { l: 'From high', r: 1, c: (s) => num(s.off, 1) + '%' },
  trend: { l: '30 days', r: 1, get: (s) => s.m1, c: (s) => spark(s.closes.slice(-30)) },
  range: {
    l: '52-week range',
    g: 1,
    get: (s) => (s.last - s.lo52) / (s.hi52 - s.lo52),
    c: (s) =>
      gauge({
        lo: s.lo52,
        hi: s.hi52,
        now: s.last,
        label: `52-week range ${num(s.lo52)} to ${num(s.hi52)}`,
      }),
  },
  earn: { l: 'Earnings', r: 1, c: (s) => day(addDays(s.earn)) },
};
const val = (k) => COL[k].get || ((s) => s[k]);
function sorted(list, [k, d]) {
  const g = val(k);
  return list.slice().sort((a, b) => {
    const x = g(a) ?? -1e9;
    const y = g(b) ?? -1e9;
    return (x < y ? -1 : x > y ? 1 : 0) * d;
  });
}
const cell = (s, k) => {
  const c = COL[k];
  return c.p ? `<span class="${dir(s[k])}">${pct(s[k])}</span>` : c.c(s);
};
function table(cols, rows, sort, cur, label, groups) {
  const hide = (i) => (i > 7 ? ' xw' : i > 3 ? ' w' : '');
  const tr = (s) =>
    `<tr data-act="pick" data-v="${s.sym}" tabindex="0" class="${s.sym === cur ? 'on' : ''}">${cols.map((k, i) => `<td class="${COL[k].r ? 'r' : ''}${COL[k].g ? 'gcell' : ''}${hide(i)}">${cell(s, k)}</td>`).join('')}</tr>`;
  return `<table aria-label="${label}"><thead class="sticky"><tr>${cols.map((k, i) => `<th class="${COL[k].r ? 'r' : ''}${hide(i)}" ${sort[0] === k ? `aria-sort="${sort[1] < 0 ? 'descending' : 'ascending'}"` : ''}><button data-act="sort" data-v="${k}">${COL[k].l}${sort[0] === k ? (sort[1] < 0 ? ' ↓' : ' ↑') : ''}</button></th>`).join('')}</tr></thead><tbody>${
    groups
      ? Object.entries(groups)
          .map(
            ([n, m]) =>
              `<tr class="grp"><td colspan="${cols.length}">${n}</td></tr>${sorted(
                m.map((x) => BY[x]),
                sort,
              )
                .map(tr)
                .join('')}`,
          )
          .join('')
      : rows.map(tr).join('')
  }</tbody></table>`;
}
const flip = (st, k) => (st.sort = st.sort[0] === k ? [k, -st.sort[1]] : [k, k === 'sym' ? 1 : -1]);
const who = () => {
  const s = BY[S.sym];
  return `<div class="who"><h1>${s.sym}</h1><span class="mut">${s.name}</span><span class="n">${num(s.last)}</span><span class="n ${dir(s.chg)}">${pct(s.chg)}</span></div>`;
};
function preview(sym, skip) {
  const s = BY[sym];
  const a = s.closes.slice(-63);
  return `<div class="block"><div class="bh" style="margin:0"><h2>${s.sym}</h2><span class="mut">${s.name}</span></div>
    <div><span class="price">${num(s.last)}</span> <span class="n ${dir(s.chg)}">${pct(s.chg)}</span></div>
    ${lines(130, [{ a, cls: dir(a.at(-1) - a[0]), name: 'Close' }], { label: `${sym}, last 3 months` })}
    <p class="hint" style="margin-top:12px">52-week range</p>${gauge({ lo: s.lo52, hi: s.hi52, now: s.last, lbl: [num(s.lo52), num(s.hi52)] })}
    <dl class="kv" style="margin:14px 0">${[
      ['Market cap', big(s.mcap)],
      ['P/E', num(s.pe, 1)],
      ['RSI', num(s.rsi, 1)],
      ['Dividend', s.div ? num(s.div, 1) + '%' : 'None'],
      ['Rel volume', num(s.relvol, 1) + '×'],
      ['Earnings', day(addDays(s.earn))],
    ]
      .map(([k, v]) => `<div><dt>${k}</dt><dd class="n">${v}</dd></div>`)
      .join('')}</dl>
    <div class="jump">${[
      ['chart', 'Chart'],
      ['fundamentals', 'Fundamentals'],
      ['options', 'Options'],
      ['alerts', 'Set alert'],
    ]
      .filter(([k]) => k !== skip)
      .map(
        ([k, t], i) =>
          `<button class="btn sm ${i ? '' : 'pri'}" data-act="jump" data-v="${k}" data-sym="${sym}">${icon(k, 14)}${t}</button>`,
      )
      .join('')}</div></div>`;
}
const diverge = (v, max) =>
  `<span class="tr ${dir(v)}"><i style="${v >= 0 ? 'left:50%' : 'right:50%'};width:${(Math.min(Math.abs(v) / max, 1) * 50).toFixed(1)}%"></i></span>`;

const SECTIONS = {};

/* ---------- market ---------- */
SECTIONS.market = {
  title: 'Market',
  group: 0,
  notes: [
    'Five stacked blocks with no index. Movers live in Hotlists, Overview and screener presets.',
    'One screen, sector list drives it. Pick a sector: map and movers narrow to it. One period control for everything.',
    'Hotlists moves in here as Movers, so the rail loses an entry.',
  ],
  head: () =>
    `<h1>Market</h1>${S.mk.sector ? `<button class="chip" aria-pressed="true" data-act="sector" data-v="${S.mk.sector}">${S.mk.sector}${icon('x', 12)}</button>` : ''}<span class="sp"></span>${seg('per', PERIODS, S.mk.per, 'Period')}`,
  body() {
    const { per, sector } = S.mk;
    const list = STOCKS.filter((s) => !sector || s.sector === sector);
    const secs = SECTORS.map((n) => {
      const m = STOCKS.filter((s) => s.sector === n);
      const w = m.reduce((t, s) => t + s.mcap, 0);
      return { n, v: m.reduce((t, s) => t + (s[per] * s.mcap) / w, 0) };
    }).sort((a, b) => b.v - a.v);
    const mx = Math.max(...secs.map((s) => Math.abs(s.v)));
    const mv = sorted(list, [per, -1]);
    const movers = [...new Set([...mv.slice(0, 5), ...mv.slice(-5)])];
    const mm = Math.max(...movers.map((s) => Math.abs(s[per])));
    const adv = list.filter((s) => s[per] > 0).length;
    const above = Array.from({ length: 126 }, (_, k) => {
      const i = DAYS - 126 + k;
      return (
        (list.filter((s) => s.closes[i] > (s.ma ??= sma(s.closes, 50))[i]).length / list.length) *
        100
      );
    });
    const ix = [
      ['S&P 500', 6930, 1],
      ['Nasdaq 100', 25610, 1.4],
      ['Russell 2000', 2534, 1.6],
      ['Gold', 4480, 0.9],
    ];
    return `<div class="ixs">${ix
      .map(([n, l, v]) => {
        const a = walk(n, l, v).slice(-60);
        const c = (a.at(-1) / a.at(-2) - 1) * 100;
        return `<div class="ix"><div><div class="mut">${n}</div><span class="n">${num(l, 0)}</span> <span class="n ${dir(c)}">${pct(c)}</span></div>${spark(a, 72, 30)}</div>`;
      })
      .join('')}</div>
    <div class="cols mk"><div><div class="block"><div class="bh"><h2>${sector || 'All sectors'}</h2><span class="hint">Tile size is market cap</span></div>${heat(list, 400, per, { chg: 3, w1: 6, m1: 12, ytd: 50 }[per])}</div>
      <div class="mk3"><div class="block"><div class="bh"><h2>Movers</h2></div>${movers.map((s) => `<button class="bar" data-act="sym" data-v="${s.sym}"><b>${s.sym}</b>${diverge(s[per], mm)}<span class="n r ${dir(s[per])}">${pct(s[per], 1)}</span></button>`).join('')}</div>
      <div class="block"><div class="bh"><h2>Breadth</h2></div><div class="updn"><i style="flex:${adv}"></i><i style="flex:${list.length - adv}"></i></div><div class="g-l" style="font-size:12px"><span>${adv} rising</span><span>${list.length - adv} falling</span></div>
        <p class="hint" style="margin-top:18px">Stocks above their 50-day average</p>${lines(150, [{ a: above, cls: 'txt', name: 'Above average' }], { fmt: (v) => num(v, 0) + '%' })}</div>
      <div class="block"><div class="bh"><h2>Rotation</h2><span class="hint">Last 4 weeks, hover for names</span></div>${rrg(sector)}</div></div></div>
    <aside class="side"><div class="block"><div class="bh"><h2>Sectors</h2></div>${secs.map((s) => `<button class="bar" data-act="sector" data-v="${s.n}" aria-pressed="${s.n === sector}"><span class="nm">${s.n}</span>${diverge(s.v, mx)}<span class="n r ${dir(s.v)}">${pct(s.v, 1)}</span></button>`).join('')}<p class="hint" style="margin-top:10px">Pick a sector to narrow the map, movers and breadth.</p></div></aside></div>`;
  },
  on: { per: (v) => (S.mk.per = v), sector: (v) => (S.mk.sector = S.mk.sector === v ? null : v) },
};
function rrg(cur) {
  const tails = SECTORS.map((n) => {
    const rs = sma(
      SECTOR_IX[n].map((v, i) => v / MARKET_IX[i]),
      12,
    );
    const m = sma(rs, 80);
    const x = rs.map((v, i) => (i > 160 ? (v / m[i]) * 100 : 100));
    return {
      n,
      p: [20, 15, 10, 5, 0].map((b) => {
        const i = DAYS - 1 - b;
        return [x[i], (x[i] / x[i - 21]) * 100];
      }),
    };
  });
  const mx = Math.max(...tails.flatMap((t) => t.p.map((p) => Math.abs(p[0] - 100))));
  const my = Math.max(...tails.flatMap((t) => t.p.map((p) => Math.abs(p[1] - 100))));
  return viz(
    250,
    (w, h) => {
      const X = (v) => w / 2 + ((v - 100) / mx) * (w / 2 - 34);
      const Y = (v) => h / 2 - ((v - 100) / my) * (h / 2 - 22);
      const put = [];
      return (
        `<line class="grid" style="stroke:var(--border-strong)" x1="${w / 2}" x2="${w / 2}" y2="${h}"/><line class="grid" style="stroke:var(--border-strong)" x2="${w}" y1="${h / 2}" y2="${h / 2}"/>
      <text class="ax" x="2" y="11">Improving</text><text class="ax" x="${w - 2}" y="11" text-anchor="end">Leading</text><text class="ax" x="2" y="${h - 3}">Lagging</text><text class="ax" x="${w - 2}" y="${h - 3}" text-anchor="end">Weakening</text>` +
        tails
          .map((t) => {
            const l = t.p.at(-1);
            const on = cur === t.n;
            const lx = X(l[0]);
            const ly = Y(l[1]);
            const free =
              on || put.every((q) => Math.abs(q[0] - lx) > 74 || Math.abs(q[1] - ly) > 13);
            if (free) put.push([lx, ly]);
            const flipL = lx > w - 80;
            return `<g opacity="${cur && !on ? 0.25 : 1}" style="cursor:pointer" data-act="sector" data-v="${t.n}"><title>${t.n}</title><path class="ln ${on ? 'acc' : ''}" d="${t.p.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Y(p[1])}`).join('')}"/><circle cx="${X(l[0])}" cy="${Y(l[1])}" r="4.5" fill="var(--${on ? 'accent' : 'text'})"/>${free ? `<text x="${lx + (flipL ? -8 : 8)}" y="${ly + 4}" text-anchor="${flipL ? 'end' : 'start'}" style="font-size:11px">${t.n.replace('Consumer ', '').replace(/^./, (q) => q.toUpperCase())}</text>` : ''}</g>`;
          })
          .join('')
      );
    },
    null,
    'Relative rotation of sectors',
  );
}

/* ---------- watchlist ---------- */
const WSETS = {
  today: ['sym', 'last', 'chg', 'trend', 'relvol', 'range', 'earn'],
  returns: ['sym', 'chg', 'm1', 'ytd', 'w1', 'range', 'off'],
  value: ['sym', 'pe', 'div', 'chg', 'fpe', 'mcap', 'range'],
};
SECTIONS.watchlist = {
  title: 'Watchlist',
  group: 0,
  notes: [
    'Panel and full page are two different tables with different columns. Outliers are hard to spot in a list.',
    'Same table at both sizes. The strip on top puts every symbol on one percent scale, so the odd one out is visible at once.',
    'Column sets answer a question (Today, Returns, Value) instead of a 17-item column menu.',
  ],
  head: () =>
    `<h1>Watchlist</h1><span class="mut">${Object.values(LISTS).flat().length} symbols</span><span class="sp"></span>${seg(
      'set',
      [
        ['today', 'Today'],
        ['returns', 'Returns'],
        ['value', 'Value'],
      ],
      S.wl.set,
      'Columns',
    )}`,
  body() {
    const all = Object.values(LISTS)
      .flat()
      .map((x) => BY[x]);
    const m = Math.max(...all.map((s) => Math.abs(s.chg))) * 1.08;
    const swarm = viz(
      156,
      (w, h) => {
        const R = w < 600 ? 14 : 17;
        const X = (v) => w / 2 + (v / m) * (w / 2 - R - 2);
        const put = [];
        for (const s of sorted(all, ['mcap', -1])) {
          const x = X(s.chg);
          let y = 0;
          for (let k = 0; k < 40; k++) {
            y = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 6;
            if (put.every((p) => (p.x - x) ** 2 + (p.y - y) ** 2 > (2 * R) ** 2)) break;
          }
          put.push({ s, x, y });
        }
        const mid = h / 2 - 8;
        return (
          `<line x2="${w}" y1="${mid}" y2="${mid}" stroke="var(--border-strong)"/><line x1="${w / 2}" x2="${w / 2}" y1="4" y2="${h - 20}" stroke="var(--border-strong)"/>` +
          [-m, -m / 2, 0, m / 2, m]
            .map(
              (v, i) =>
                `<text class="ax" x="${X(v)}" y="${h - 4}" text-anchor="${['start', 'middle', 'middle', 'middle', 'end'][i]}">${pct(v, 1)}</text>`,
            )
            .join('') +
          put
            .map(
              ({ s, x, y }) =>
                `<g class="sw ${s.sym === S.sym ? 'on' : ''}" data-act="pick" data-v="${s.sym}"><title>${s.name} ${pct(s.chg)}</title><circle cx="${x}" cy="${mid + clamp(y, -mid + R, mid - R + 6)}" r="${R}" style="fill:color-mix(in srgb,var(--${s.chg >= 0 ? 'up' : 'down'}) 38%,var(--raised))"/><text x="${x}" y="${mid + clamp(y, -mid + R, mid - R + 6) + 3.5}" text-anchor="middle">${s.sym.slice(0, 5)}</text></g>`,
            )
            .join('')
        );
      },
      null,
      'Today’s change of every symbol on one scale',
    );
    return `<div class="cols wl"><div><div class="swarm">${swarm}</div>${table(WSETS[S.wl.set], null, S.wl.sort, S.sym, 'Watchlist', LISTS)}</div><aside class="side w">${preview(MINE.has(S.sym) ? S.sym : 'AAPL')}</aside></div>`;
  },
  on: {
    set: (v) => {
      S.wl.set = v;
      if (!WSETS[v].includes(S.wl.sort[0])) S.wl.sort = ['chg', -1];
    },
    sort: (v) => flip(S.wl, v),
    pick: (v) => (S.sym = v),
  },
};

/* ---------- screener ---------- */
const FIELDS = {
  mcap: { l: 'Market cap', lo: 50, hi: 6000, log: 1, f: big, a: /market cap|mcap|cap/ },
  rsi: { l: 'RSI', lo: 0, hi: 100, f: (v) => num(v, 0), a: /rsi/ },
  fpe: { l: 'Forward P/E', lo: 5, hi: 80, f: (v) => num(v, 0), a: /forward|fwd/ },
  pe: { l: 'P/E', lo: 5, hi: 80, f: (v) => num(v, 0), a: /p\/?e|earnings multiple/ },
  div: { l: 'Dividend yield', lo: 0, hi: 7, f: (v) => num(v, 1) + '%', a: /div|yield/ },
  relvol: { l: 'Relative volume', lo: 0, hi: 4, f: (v) => num(v, 1) + '×', a: /vol/ },
  off: { l: 'From 52-week high', lo: -60, hi: 0, f: (v) => num(v, 0) + '%', a: /high/ },
  m1: { l: '1-month return', lo: -30, hi: 30, f: (v) => pct(v, 0), a: /month|1m/ },
  ytd: { l: '1-year return', lo: -60, hi: 120, f: (v) => pct(v, 0), a: /year|1y/ },
  chg: { l: 'Change today', lo: -6, hi: 6, f: (v) => pct(v, 1), a: /change|today/ },
};
const PRESETS = {
  'Oversold large caps': [
    ['mcap', 200, Infinity],
    ['rsi', -Infinity, 42],
  ],
  'High dividend yield': [
    ['div', 3, Infinity],
    ['pe', -Infinity, 30],
  ],
  'Near 52-week high': [
    ['off', -5, Infinity],
    ['m1', 0, Infinity],
  ],
  'Unusual volume': [['relvol', 1.4, Infinity]],
};
const toPos = (F, v) =>
  v === -Infinity
    ? 0
    : v === Infinity
      ? 100
      : clamp(
          (F.log ? Math.log(v / F.lo) / Math.log(F.hi / F.lo) : (v - F.lo) / (F.hi - F.lo)) * 100,
          0,
          100,
        );
const toVal = (F, p) =>
  F.log ? F.lo * (F.hi / F.lo) ** (p / 100) : F.lo + ((F.hi - F.lo) * p) / 100;
const passes = (s, c) =>
  (c.min === -Infinity && c.max === Infinity) ||
  (s[c.f] != null && s[c.f] >= c.min && s[c.f] <= c.max);
const words = (c) => {
  const F = FIELDS[c.f];
  return c.min === -Infinity
    ? c.max === Infinity
      ? 'any'
      : 'below ' + F.f(c.max)
    : c.max === Infinity
      ? 'above ' + F.f(c.min)
      : F.f(c.min) + ' to ' + F.f(c.max);
};
function funnel() {
  let l = STOCKS.filter((s) => !S.sc.sectors.length || S.sc.sectors.includes(s.sector));
  const steps = S.sc.rec.map((c) => (l = l.filter((s) => passes(s, c))).length);
  return { steps, list: l };
}
const bins = (c) => {
  const F = FIELDS[c.f];
  const b = Array(26).fill(0);
  STOCKS.forEach(
    (s) => s[c.f] != null && b[Math.min(25, Math.floor((toPos(F, s[c.f]) / 100) * 26))]++,
  );
  return b;
};
const barsHtml = (c) => {
  const F = FIELDS[c.f];
  const b = bins(c);
  const mx = Math.max(...b);
  const a = toPos(F, c.min);
  const z = toPos(F, c.max);
  return b
    .map((n, i) => {
      const p = ((i + 0.5) / 26) * 100;
      return `<i class="${p >= a && p <= z ? 'in' : ''}" style="height:${(n / mx) * 100}%"></i>`;
    })
    .join('');
};
function results(list) {
  const { view, sort, open } = S.sc;
  if (!list.length)
    return `<div class="empty"><h2>Nothing passes every condition</h2>The condition with the biggest drop in the list is the one to loosen.<br><button class="btn" data-act="clear">Clear conditions</button></div>`;
  if (view === 'map') return `<div class="block">${heat(list, 560)}</div>`;
  if (view === 'plot') {
    const [a, b] = [S.sc.rec[0]?.f || 'mcap', S.sc.rec[1]?.f || 'm1'];
    const [A, B] = [FIELDS[a], FIELDS[b]];
    const names = new Set(
      sorted(list, ['mcap', -1])
        .slice(0, 18)
        .map((s) => s.sym),
    );
    return `<div class="block"><p class="hint">${B.l} (up) against ${A.l} (right). The first two conditions set the axes.</p>${viz(
      540,
      (w, h) => {
        const xs = list.map((s) => toPos(A, s[a] ?? A.lo));
        const ys = list.map((s) => toPos(B, s[b] ?? B.lo));
        const [x0, x1, y0, y1] = [
          Math.min(...xs) - 3,
          Math.max(...xs) + 3,
          Math.min(...ys) - 3,
          Math.max(...ys) + 3,
        ];
        const X = (p) => 30 + ((p - x0) / (x1 - x0)) * (w - 80);
        const Y = (p) => h - 34 - ((p - y0) / (y1 - y0)) * (h - 60);
        return (
          [0, 1, 2, 3, 4]
            .map((k) => {
              const px = x0 + ((x1 - x0) * k) / 4;
              const py = y0 + ((y1 - y0) * k) / 4;
              return `<line class="grid" x1="${X(px)}" x2="${X(px)}" y1="10" y2="${h - 30}"/><text class="ax" x="${X(px)}" y="${h - 10}" text-anchor="middle">${A.f(toVal(A, px))}</text><line class="grid" x1="30" x2="${w - 50}" y1="${Y(py)}" y2="${Y(py)}"/><text class="ax" x="${w}" y="${Y(py) + 4}" text-anchor="end">${B.f(toVal(B, py))}</text>`;
            })
            .join('') +
          list
            .map(
              (s, i) =>
                `<g class="sw ${s.sym === open ? 'on' : ''}" data-act="pick" data-v="${s.sym}"><title>${s.name}</title><circle cx="${X(xs[i])}" cy="${Y(ys[i])}" r="${clamp(Math.sqrt(s.mcap) / 4, 4, 17)}" style="fill:color-mix(in srgb,var(--${s.chg >= 0 ? 'up' : 'down'}) 50%,var(--raised))"/>${names.has(s.sym) ? `<text x="${X(xs[i]) + clamp(Math.sqrt(s.mcap) / 4, 4, 17) + 3}" y="${Y(ys[i]) + 4}">${s.sym}</text>` : ''}</g>`,
            )
            .join('')
        );
      },
    )}</div>`;
  }
  const used = S.sc.rec.map((c) => c.f).filter((f) => f !== 'chg');
  const cols = [...new Set(['sym', 'last', 'chg', ...used, 'trend', 'mcap', 'pe', 'm1'])].slice(
    0,
    9,
  );
  return table(cols, sorted(list, sort), sort, open, 'Screener results');
}
SECTIONS.screener = {
  title: 'Screener',
  group: 0,
  notes: [
    'Filters are split across a filter bar, a universe picker, presets and a rule dialog. No sign of which one removed your stock.',
    'One recipe, read top to bottom. Each condition shows how the market is distributed, a range to drag, and how many stocks are left after it.',
    'Type a condition in words. Fields you filter on become columns automatically.',
    'Third view, Plot: your first two conditions as axes.',
  ],
  head: () =>
    `<h1>Screener</h1><span class="mut"><span class="n" id="sc-n">${funnel().list.length}</span> of ${STOCKS.length} stocks match</span><span class="sp"></span>${seg(
      'view',
      [
        ['table', 'Table'],
        ['map', 'Map'],
        ['plot', 'Plot'],
      ],
      S.sc.view,
      'View',
    )}<button class="btn sm" data-act="save">${icon('bell', 14)}Save and notify</button>`,
  body() {
    const { steps, list } = funnel();
    return `<div class="cols sc ${S.sc.open ? 'open' : ''}"><aside class="side l"><div class="block" style="padding-bottom:12px"><form class="ask" data-form="ask">${icon('plus', 15)}<input name="q" aria-label="Add a condition" placeholder="Try: dividend above 3" autocomplete="off"/><button class="btn sm">Add</button></form>
      <div class="chips" style="margin-top:10px">${Object.keys(PRESETS)
        .map((p) => `<button class="chip" data-act="preset" data-v="${p}">${p}</button>`)
        .join('')}</div></div>
      ${
        S.sc.rec
          .map((c, i) => {
            const F = FIELDS[c.f];
            return `<div class="crit" data-i="${i}"><header><b>${F.l}</b><span class="n wd">${words(c)}</span><button class="ib" data-act="drop" data-v="${i}" aria-label="Remove ${F.l}">${icon('x', 14)}</button></header><div class="dist"><div class="bars">${barsHtml(c)}</div><input type="range" data-range="min" data-i="${i}" value="${toPos(F, c.min)}" step="0.5" aria-label="${F.l} minimum"/><input type="range" data-range="max" data-i="${i}" value="${toPos(F, c.max)}" step="0.5" aria-label="${F.l} maximum"/></div><div class="left"><i style="width:${(steps[i] / STOCKS.length) * 60}%"></i><span class="lf">${steps[i]} left</span></div></div>`;
          })
          .join('') ||
        '<div class="empty" style="padding:20px">No conditions yet. Add one above or start from a preset.</div>'
      }
      <div class="crit"><b>Sectors</b><div class="chips" style="margin:8px 0">${SECTORS.map((n) => `<button class="chip" data-act="sect" data-v="${n}" aria-pressed="${S.sc.sectors.includes(n)}">${n}</button>`).join('')}</div></div></aside>
      <div id="sc-res">${results(list)}</div>${S.sc.open ? `<aside class="side pv">${preview(S.sc.open)}</aside>` : ''}</div>`;
  },
  on: {
    view: (v) => (S.sc.view = v),
    sort: (v) => flip(S.sc, v),
    pick: (v) => {
      S.sc.open = v;
      S.sym = v;
    },
    drop: (v) => S.sc.rec.splice(+v, 1),
    clear: () => {
      S.sc.rec = [];
      S.sc.sectors = [];
    },
    preset: (v) => {
      S.sc.rec = PRESETS[v].map(([f, min, max]) => ({ f, min, max }));
      S.sc.sort = [PRESETS[v][0][0], -1];
    },
    sect: (v) =>
      (S.sc.sectors = S.sc.sectors.includes(v)
        ? S.sc.sectors.filter((x) => x !== v)
        : [...S.sc.sectors, v]),
    save: () => {
      toast('Screen saved. New matches will notify you.');
      return false;
    },
  },
  ask(q) {
    const t = q.toLowerCase();
    const f = Object.keys(FIELDS).find((k) => FIELDS[k].a.test(t));
    const n = (
      t.replace(/52.week|1.month|1.year|\b1[my]\b/g, '').match(/-?\d+(\.\d+)?\s*[tb]?/g) || []
    ).map((x) => parseFloat(x) * (f === 'mcap' && /t/.test(x) ? 1000 : 1));
    if (!f || !n.length)
      return toast('Use a field, a direction and a number, like “RSI below 35”.');
    if (f === 'off') n.forEach((x, i) => (n[i] = -Math.abs(x)));
    const lt = /below|under|less|<|max/.test(t);
    const c =
      n.length > 1
        ? { f, min: Math.min(...n), max: Math.max(...n) }
        : lt
          ? { f, min: -Infinity, max: n[0] }
          : { f, min: n[0], max: Infinity };
    const i = S.sc.rec.findIndex((r) => r.f === f);
    i < 0 ? S.sc.rec.push(c) : (S.sc.rec[i] = c);
    render();
    $('.ask input')?.focus();
  },
  range(el) {
    const i = +el.dataset.i;
    const c = S.sc.rec[i];
    const F = FIELDS[c.f];
    let p = +el.value;
    if (el.dataset.range === 'min') {
      p = Math.min(p, toPos(F, c.max) - 2);
      c.min = p <= 0 ? -Infinity : toVal(F, p);
    } else {
      p = Math.max(p, toPos(F, c.min) + 2);
      c.max = p >= 100 ? Infinity : toVal(F, p);
    }
    el.value = p;
    const { steps, list } = funnel();
    document.querySelectorAll('.crit[data-i]').forEach((d, k) => {
      $('.left i', d).style.width = (steps[k] / STOCKS.length) * 60 + '%';
      $('.lf', d).textContent = steps[k] + ' left';
      if (k === i) {
        $('.wd', d).textContent = words(c);
        $('.bars', d).innerHTML = barsHtml(c);
      }
    });
    $('#sc-n').textContent = list.length;
    $('#sc-res').innerHTML = results(list);
    mount($('#sc-res'));
  },
};

/* ---------- fundamentals ---------- */
const ROWS = [
  [
    'Income',
    [
      ['rev', 'Revenue'],
      ['gross', 'Gross profit'],
      ['op', 'Operating income'],
      ['net', 'Net income'],
      ['eps', 'Diluted EPS'],
    ],
  ],
  [
    'Cash flow',
    [
      ['ocf', 'Operating cash flow'],
      ['capex', 'Capital spending'],
      ['fcf', 'Free cash flow'],
    ],
  ],
  [
    'Balance sheet',
    [
      ['assets', 'Total assets'],
      ['liab', 'Total liabilities'],
      ['debt', 'Total debt'],
      ['cash', 'Cash'],
      ['equity', 'Equity'],
    ],
  ],
];
function flow(c) {
  return viz(
    270,
    (w, h) => {
      const nw = 10;
      const small = w < 480;
      const px = [0, w * 0.34, w * 0.67, w - nw];
      const k = (h - (small ? 112 : 78)) / c.rev;
      const top = small ? 60 : 26;
      const node = (x, y, v, cls, t, end) =>
        `<rect class="fn ${cls}" x="${x}" y="${y}" width="${nw}" height="${Math.max(2, v * k)}" rx="2"/><text x="${end ? x - 8 : x + nw + 8}" y="${y + 13}" text-anchor="${end ? 'end' : 'start'}">${t}</text><text class="sub" x="${end ? x - 8 : x + nw + 8}" y="${y + 28}" text-anchor="${end ? 'end' : 'start'}">${bn(v)}B, ${num((v / c.rev) * 100, 0)}%</text>`;
      const link = (x0, y0, x1, y1, v, cls) => {
        const m = (x0 + nw + x1) / 2;
        const t = Math.max(2, v * k);
        return `<path class="fl ${cls}" d="M${x0 + nw} ${y0}C${m} ${y0} ${m} ${y1} ${x1} ${y1}V${y1 + t}C${m} ${y1 + t} ${m} ${y0 + t} ${x0 + nw} ${y0 + t}Z"/>`;
      };
      const cost = c.rev - c.gross;
      const opx = c.gross - c.op;
      const tax = c.op - c.net;
      const g = 34;
      const yc = top + c.gross * k + g * 0.55;
      const yo = top + c.op * k + g;
      const yt = top + c.net * k + g;
      return (
        link(px[0], top, px[1], top - 12, c.gross, 'keep') +
        link(px[0], top + c.gross * k, px[1], yc, cost, 'cost') +
        link(px[1], top - 12, px[2], top - 20, c.op, 'keep') +
        link(px[1], top - 12 + c.op * k, px[2], yo, opx, 'cost') +
        link(px[2], top - 20, px[3], top - 24, c.net, 'keep') +
        link(px[2], top - 20 + c.net * k, px[3], yt, tax, 'cost') +
        node(px[0], top, c.rev, 'keep', 'Revenue') +
        node(px[1], top - 12, c.gross, 'keep', small ? 'Gross' : 'Gross profit') +
        node(px[1], yc, cost, 'cost', small ? 'Costs' : 'Cost of revenue') +
        node(px[2], top - 20, c.op, 'keep', small ? 'Operating' : 'Operating income') +
        node(px[2], yo, opx, 'cost', small ? 'Expenses' : 'Operating expenses') +
        (small
          ? `<rect class="fn keep" x="${px[3]}" y="${top - 24}" width="${nw}" height="${Math.max(2, c.net * k)}" rx="2"/><rect class="fn cost" x="${px[3]}" y="${yt}" width="${nw}" height="${Math.max(2, tax * k)}" rx="2"/><text x="${w}" y="12" text-anchor="end">Net income</text><text class="sub" x="${w}" y="27" text-anchor="end">${bn(c.net)}B, ${num((c.net / c.rev) * 100, 0)}%</text>`
          : node(px[3], top - 24, c.net, 'keep', 'Net income', 1) +
            node(px[3], yt, tax, 'cost', 'Tax and other', 1))
      );
    },
    null,
    `From revenue ${bn(c.rev)}B to net income ${bn(c.net)}B`,
  );
}
SECTIONS.fundamentals = {
  title: 'Fundamentals',
  group: 1,
  notes: [
    'Three tabs and a second switch inside the first. Statements are digits only, in 420px.',
    'The page opens on the business: what share of each dollar survives to profit. Click a period to compare.',
    'All three statements in one table. Click a line for its trend and to plot it on the chart.',
    'Each multiple sits on its own past range, with peers as dots on theirs. Uses only fields the API already returns.',
  ],
  head: () =>
    `${who()}<span class="sp"></span>${seg(
      'basis',
      [
        ['annual', 'Annual'],
        ['quarterly', 'Quarterly'],
      ],
      S.fu.basis,
      'Period length',
    )}`,
  body() {
    const s = BY[S.sym];
    const st = statements(S.sym, S.fu.basis);
    const i = Math.min(S.fu.i, st.length - 1);
    const c = st[i];
    const p = st[i - (S.fu.basis === 'annual' ? 1 : 4)];
    const mx = Math.max(...st.map((x) => x.rev));
    const show = st.slice(-5);
    const r = rng(S.sym + 'val');
    const ttm = statements(S.sym, 'annual').at(-1);
    const ebitda = ttm.op * 1.12;
    const mult = [
      ['P/E', s.pe, 1],
      ['P/S', s.mcap / ttm.rev, 1],
      ['P/B', s.mcap / ttm.equity, 1],
      ['EV/EBITDA', (s.mcap + ttm.debt - ttm.cash) / ebitda, 1],
      ['Free cash flow yield', (ttm.fcf / s.mcap) * 100, 0],
    ];
    const peers = STOCKS.filter((x) => x.sector === s.sector && x !== s)
      .sort((a, b) => Math.abs(Math.log(a.mcap / s.mcap)) - Math.abs(Math.log(b.mcap / s.mcap)))
      .slice(0, 7);
    return `<div class="cols fu"><div class="rule"><div class="block"><div class="bh"><h2>Where the money goes, ${c.label}</h2><span class="sp"></span>${p ? `<span class="hint">Revenue <span class="n">${pct((c.rev / p.rev - 1) * 100, 1)}</span> and net income <span class="n">${pct((c.net / p.net - 1) * 100, 1)}</span> on the year before</span>` : ''}</div>${flow(c)}
      <div class="years" style="margin-top:12px">${st.map((x, k) => `<button data-act="year" data-v="${k}" aria-pressed="${k === i}" title="Revenue ${bn(x.rev)}B, net income ${bn(x.net)}B"><i><u style="height:${(x.rev / mx) * 100}%"></u><u style="height:${(x.net / mx) * 100}%"></u></i>${x.label}</button>`).join('')}</div></div>
      <div><div class="block" style="padding-bottom:4px"><div class="bh" style="margin:0"><h2>Statements</h2><span class="hint">USD billions, EPS in dollars</span></div></div><table aria-label="Statements"><thead><tr><th>Line</th><th class="w">Trend</th>${show.map((x, k) => `<th class="r ${k < 2 ? 'w' : ''}">${x.label}</th>`).join('')}<th class="r">Change</th></tr></thead><tbody>${ROWS.map(
        ([g, rows]) =>
          `<tr class="grp"><td colspan="8">${g}</td></tr>` +
          rows
            .map(([k, l]) => {
              const a = show.map((x) => x[k]);
              const m = Math.max(...a.map(Math.abs));
              const on = S.fu.row === k;
              return `<tr data-act="row" data-v="${k}" tabindex="0" class="${on ? 'on' : ''}"><td>${l}</td><td class="w"><span class="mbars">${a.map((v) => `<i style="height:${(Math.abs(v) / m) * 100}%"></i>`).join('')}</span></td>${a.map((v, q) => `<td class="r ${q < 2 ? 'w' : ''}">${k === 'eps' ? num(v) : bn(v)}</td>`).join('')}<td class="r">${pct((Math.abs(a.at(-1)) / Math.abs(a.at(-2)) - 1) * 100, 1)}</td></tr>${on ? `<tr class="exp"><td colspan="8">${trend(st, k)}<button class="btn sm" data-act="plot" data-v="${l}">${icon('chart', 14)}Plot ${l.toLowerCase()} on chart</button></td></tr>` : ''}`;
            })
            .join(''),
      ).join('')}</tbody></table></div></div>
    <aside class="side rule"><div class="block"><div class="bh" style="margin-bottom:4px"><h2>Price against its own past</h2></div><p class="hint">Bar is the 5-year range, tick is the median.</p>${mult
      .map(([n, v, up]) => {
        if (v == null)
          return `<div class="val"><header><span>${n}</span><span class="mut">No earnings</span></header></div>`;
        const lo = v * (0.5 + r() * 0.3);
        const hi = v * (1.12 + r() * 0.5);
        const med = lo + (hi - lo) * (0.3 + r() * 0.35);
        const f = (x) => num(x, 1) + (up ? '×' : '%');
        return `<div class="val"><header><span>${n}</span><span><span class="hint">${v > med === !!up ? 'dearer' : 'cheaper'} than usual</span> <span class="n">${f(v)}</span></span></header>${gauge({ lo, hi, med, now: v, lbl: [f(lo), f(hi)], label: `${n} ${f(v)}, median ${f(med)}` })}</div>`;
      })
      .join('')}</div>
      <div class="block"><div class="bh" style="margin-bottom:4px"><h2>Against peers</h2></div><p class="hint">Dots are the closest ${peers.length} in ${s.sector}.</p>${[
        ['pe', 'P/E', (v) => num(v, 1)],
        ['fpe', 'Forward P/E', (v) => num(v, 1)],
        ['div', 'Dividend yield', (v) => num(v, 1) + '%'],
        ['ytd', '1-year return', (v) => pct(v, 0)],
      ]
        .map(([k, n, f]) => {
          const a = [s, ...peers]
            .map((x) => x[k])
            .filter((v) => v != null)
            .sort((x, y) => x - y);
          const hi = k.includes('pe') ? Math.min(a.at(-1), a[a.length >> 1] * 2.5) : a.at(-1);
          return `<div class="val"><header><span>${n}</span><span class="n">${s[k] == null ? '–' : f(s[k])}</span></header>${gauge({ lo: a[0], hi, now: s[k], dots: peers.filter((x) => x[k] != null).map((x) => ({ v: x[k], t: `${x.sym} ${f(x[k])}` })), lbl: [f(a[0]), f(hi) + (hi < a.at(-1) ? ' or more' : '')], label: `${n} against peers` })}</div>`;
        })
        .join(
          '',
        )}<div class="chips" style="margin-top:8px">${peers.map((x) => `<button class="chip" data-act="sym" data-v="${x.sym}">${x.sym}</button>`).join('')}</div></div></aside></div>`;
  },
  on: {
    basis: (v) => {
      S.fu.basis = v;
      S.fu.i = 99;
    },
    year: (v) => (S.fu.i = +v),
    row: (v) => (S.fu.row = S.fu.row === v ? null : v),
    plot: (v) => {
      S.size = 'panel';
      toast(`${v} added under the ${S.sym} chart (mock)`);
    },
  },
};
const trend = (st, k) =>
  viz(130, (w, h) => {
    const a = st.map((x) => x[k]);
    const m = Math.max(...a.map(Math.abs));
    const bw = w / a.length;
    return a
      .map((v, i) => {
        const t = (Math.abs(v) / m) * (h - 44);
        return `<rect x="${i * bw + bw * 0.2}" y="${h - 20 - t}" width="${bw * 0.6}" height="${t}" rx="3" fill="var(--accent)" opacity="${i === a.length - 1 ? 1 : 0.5}"/><text class="n" x="${i * bw + bw / 2}" y="${h - 26 - t}" text-anchor="middle">${k === 'eps' ? num(v) : bn(v)}</text><text class="ax" x="${i * bw + bw / 2}" y="${h - 4}" text-anchor="middle">${st[i].label}</text>`;
      })
      .join('');
  });

/* ---------- options ---------- */
const EXPS = [3, 11, 18, 25, 53, 81, 172];
const cdf = (x) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const p =
    0.39894228 *
    Math.exp((-x * x) / 2) *
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x > 0 ? 1 - p : p;
};
function bs(type, P, K, days, iv) {
  if (days <= 0) return Math.max(0, type === 'C' ? P - K : K - P);
  const T = days / 365;
  const q = iv * Math.sqrt(T);
  const d1 = (Math.log(P / K) + (0.04 + (iv * iv) / 2) * T) / q;
  const D = K * Math.exp(-0.04 * T);
  return type === 'C' ? P * cdf(d1) - D * cdf(d1 - q) : D * cdf(q - d1) - P * cdf(-d1);
}
const ivOf = (s, K) => {
  const m = Math.log(K / s.last);
  return 0.11 + s.vol * 0.13 - m * 0.25 + m * m * 1.4;
};
function ladder(s) {
  const raw = s.last * 0.02;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw);
  const mid = Math.round(s.last / step) * step;
  return Array.from({ length: 15 }, (_, i) => +(mid + (i - 7) * step).toFixed(2));
}
const TPL = {
  'Long call': [[1, 'C', 0]],
  'Bull call spread': [
    [1, 'C', 0],
    [-1, 'C', 3],
  ],
  Straddle: [
    [1, 'C', 0],
    [1, 'P', 0],
  ],
  'Iron condor': [
    [1, 'P', -5],
    [-1, 'P', -3],
    [-1, 'C', 3],
    [1, 'C', 5],
  ],
};
const quoteOf = (s, t, K, d) => {
  const m = bs(t, s.last, K, d, ivOf(s, K));
  const w = Math.max(0.01, m * 0.012);
  return [Math.max(0, m - w), m + w];
};
function applyTpl(n) {
  const s = BY[S.sym];
  const L = ladder(s);
  const d = EXPS[S.op.exp];
  S.op.legs = TPL[n].map(([side, t, o]) => {
    const K = L[7 + o];
    const q = quoteOf(s, t, K, d);
    return { side, t, K, q: 1, prem: side > 0 ? q[1] : q[0] };
  });
  S.op.tpl = n;
  S.op.for = S.sym + S.op.exp;
  S.op.fwd = 0;
}
SECTIONS.options = {
  title: 'Options',
  group: 1,
  notes: [
    'Chain, smile and builder are three tabs, so you memorise a strike in one and retype it in another.',
    'Chain and payoff side by side. Click an ask to buy or a bid to sell: the leg lands in the payoff at once.',
    'Tinted strikes lie inside the expected move. Expiries carry their expected move, so they compare without opening each.',
    'One slider moves the date forward. Prices are Black-Scholes, as in the current builder.',
  ],
  head: () => `${who()}<span class="sp"></span>`,
  body() {
    const s = BY[S.sym];
    const d = EXPS[S.op.exp];
    if (!S.op.legs || S.op.for !== S.sym + S.op.exp) applyTpl(S.op.tpl || 'Long call');
    const em = (x) =>
      0.85 *
      (bs('C', s.last, s.last, x, ivOf(s, s.last)) + bs('P', s.last, s.last, x, ivOf(s, s.last)));
    const L = ladder(s);
    const E = em(d);
    const legs = S.op.legs;
    const fwd = Math.min(S.op.fwd, d);
    const pay = (P, left) =>
      legs.reduce(
        (t, l) => t + l.side * l.q * 100 * (bs(l.t, P, l.K, left, ivOf(s, l.K)) - l.prem),
        0,
      );
    const net = legs.reduce((t, l) => t - l.side * l.q * 100 * l.prem, 0);
    const slope = legs.reduce((t, l) => t + (l.t === 'C' ? l.side * l.q : 0), 0);
    const ends = [0, ...legs.map((l) => l.K), s.last * 4].map((P) => pay(P, 0));
    const iv = ivOf(s, s.last);
    const sd = iv * Math.sqrt(d / 365);
    let pop = 0;
    let prev = 0;
    for (let k = -400; k <= 400; k++) {
      const z = k / 100;
      const c = cdf(z);
      if (pay(s.last * Math.exp(sd * z - (sd * sd) / 2), 0) > 0) pop += c - prev;
      prev = c;
    }
    const lo = Math.min(L[0], s.last - 1.6 * E);
    const hi = Math.max(L[14], s.last + 1.6 * E);
    const xs = Array.from({ length: 161 }, (_, i) => lo + ((hi - lo) * i) / 160);
    const be = [];
    for (let i = 1; i < 161; i++) {
      const a = pay(xs[i - 1], 0);
      const b = pay(xs[i], 0);
      if (a * b < 0) be.push(xs[i - 1] + ((xs[i] - xs[i - 1]) * a) / (a - b));
    }
    const chart = viz(
      300,
      (w, h) => {
        const A = xs.map((x) => pay(x, 0));
        const B = xs.map((x) => pay(x, d - fwd));
        const m0 = Math.min(...A, ...B, 0);
        const m1 = Math.max(...A, ...B, 0);
        const X = (v) => ((v - lo) / (hi - lo)) * w;
        const Y = (v) => h - 30 - ((v - m0) / (m1 - m0 || 1)) * (h - 60);
        const z = Y(0);
        const P = path(A, (i) => X(xs[i]), Y);
        const cid = 'c' + vizId;
        return `<defs><clipPath id="${cid}u"><rect width="${w}" height="${z}"/></clipPath><clipPath id="${cid}d"><rect y="${z}" width="${w}" height="${h}"/></clipPath></defs><rect x="${X(s.last - E)}" width="${X(s.last + E) - X(s.last - E)}" y="14" height="${h - 34}" fill="var(--accent-soft)"/><text class="ax" x="${X(s.last - E) + 5}" y="27">Expected move</text>
        <path class="pay-u" clip-path="url(#${cid}u)" d="${P}L${w} ${z}L0 ${z}Z"/><path class="pay-d" clip-path="url(#${cid}d)" d="${P}L${w} ${z}L0 ${z}Z"/><line x2="${w}" y1="${z}" y2="${z}" stroke="var(--border-strong)"/><path class="ln up" style="stroke-width:2" clip-path="url(#${cid}u)" d="${P}"/><path class="ln dn" style="stroke-width:2" clip-path="url(#${cid}d)" d="${P}"/><path class="ln txt dash" d="${path(B, (i) => X(xs[i]), Y)}"/>
        <line x1="${X(s.last)}" x2="${X(s.last)}" y1="14" y2="${h - 20}" stroke="var(--text)"/><text class="ax" x="${X(s.last)}" y="${h - 4}" text-anchor="middle">${num(s.last)}</text>${be.map((b) => `<circle cx="${X(b)}" cy="${z}" r="4" fill="var(--text)"/><text class="n" x="${X(b)}" y="${z - 9}" text-anchor="middle">${num(b)}</text>`).join('')}<text class="ax" x="0" y="${Y(m1) - 5}">${susd(m1)}</text><text class="ax" x="0" y="${Y(m0) + 14}">${susd(m0)}</text>`;
      },
      null,
      'Profit and loss at expiry',
    );
    const spotRow = L.findIndex((k) => k > s.last);
    const r = rng(S.sym + d);
    return `<div class="exps">${EXPS.map((x, i) => `<button data-act="exp" data-v="${i}" aria-pressed="${i === S.op.exp}">${day(addDays(x))}<span class="n">±${num((em(x) / s.last) * 100, 1)}%</span></button>`).join('')}</div>
    <div class="cols op"><div><table class="chain" aria-label="Option chain"><thead class="sticky"><tr><th class="w">Open int.</th><th>Call bid</th><th>Call ask</th><th>Strike</th><th>Put bid</th><th>Put ask</th><th class="w">Open int.</th></tr></thead><tbody>${L.map(
      (K, i) => {
        const c = quoteOf(s, 'C', K, d);
        const p = quoteOf(s, 'P', K, d);
        const has = legs.some((l) => l.K === K);
        const oi = () => Math.round(Math.exp(-(((i - 7) / 4) ** 2)) * 9000 * (0.4 + r()));
        const b = (t, side, v) =>
          `<button class="q" data-act="leg" data-v="${side}|${t}|${K}" title="${side > 0 ? 'Buy' : 'Sell'} the ${num(K)} ${t === 'C' ? 'call' : 'put'}">${num(v)}</button>`;
        return `<tr class="${Math.abs(K - s.last) <= E ? 'em' : ''} ${i === spotRow ? 'spot' : ''}"><td class="r w mut ${K < s.last ? 'itm' : ''}">${num(oi(), 0)}</td><td class="r ${K < s.last ? 'itm' : ''}">${b('C', -1, c[0])}</td><td class="r ${K < s.last ? 'itm' : ''}">${b('C', 1, c[1])}</td><td class="k">${num(K, K % 1 ? 1 : 0)}${has ? ' ●' : ''}</td><td class="r ${K > s.last ? 'itm' : ''}">${b('P', -1, p[0])}</td><td class="r ${K > s.last ? 'itm' : ''}">${b('P', 1, p[1])}</td><td class="r w mut ${K > s.last ? 'itm' : ''}">${num(oi(), 0)}</td></tr>`;
      },
    ).join(
      '',
    )}</tbody></table><p class="hint block">The line marks the current price. Click a bid to sell or an ask to buy.</p></div>
    <aside class="side rule"><div class="block"><div class="chips" style="margin-bottom:12px">${Object.keys(
      TPL,
    )
      .map(
        (t) =>
          `<button class="chip" data-act="tpl" data-v="${t}" aria-pressed="${S.op.tpl === t}">${t}</button>`,
      )
      .join(
        '',
      )}</div>${legs.length ? chart + `<label class="hint" style="display:block;margin-top:6px">Dashed line: value on <b class="n" style="color:var(--text)">${day(addDays(fwd))}</b><input class="sl" type="range" id="fwd" min="0" max="${d}" value="${fwd}"/></label>` : '<div class="empty"><h2>No legs yet</h2>Click a price in the chain, or pick a strategy above.</div>'}</div>
      ${
        legs.length
          ? `<div class="block"><dl class="stats">${[
              [net < 0 ? 'You pay' : 'You receive', usd(Math.abs(net), 0)],
              ['Most you can make', slope > 0 ? 'Unlimited' : usd(Math.max(...ends), 0)],
              ['Most you can lose', slope < 0 ? 'Unlimited' : usd(Math.abs(Math.min(...ends)), 0)],
              ['Chance of profit', num(pop * 100, 0) + '%'],
            ]
              .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
              .join(
                '',
              )}</dl></div><div class="block">${legs.map((l, i) => `<div class="leg"><span class="t"><b>${l.side > 0 ? 'Buy' : 'Sell'}</b> <span class="n">${num(l.K, l.K % 1 ? 1 : 0)}</span> ${l.t === 'C' ? 'call' : 'put'} <span class="mut">at <span class="n">${num(l.prem)}</span></span></span><span class="step"><button class="ib" data-act="qty" data-v="${i}|-1" aria-label="Fewer">${icon('minus', 14)}</button><span class="n">${l.q}</span><button class="ib" data-act="qty" data-v="${i}|1" aria-label="More">${icon('plus', 14)}</button></span><button class="ib" data-act="unleg" data-v="${i}" aria-label="Remove leg">${icon('x', 14)}</button></div>`).join('')}</div>`
          : ''
      }</aside></div>`;
  },
  on: {
    exp: (v) => (S.op.exp = +v),
    tpl: (v) => applyTpl(v),
    unleg: (v) => {
      S.op.legs.splice(+v, 1);
      S.op.tpl = null;
    },
    qty: (v) => {
      const [i, d] = v.split('|').map(Number);
      S.op.legs[i].q = Math.max(1, S.op.legs[i].q + d);
    },
    leg: (v) => {
      const [side, t, K] = v.split('|');
      const same = S.op.legs.find((l) => l.K === +K && l.t === t && l.side === +side);
      if (same) same.q++;
      else {
        const q = quoteOf(BY[S.sym], t, +K, EXPS[S.op.exp]);
        S.op.legs.push({ side: +side, t, K: +K, q: 1, prem: +side > 0 ? q[1] : q[0] });
      }
      S.op.tpl = null;
    },
  },
};

/* ---------- alerts ---------- */
const ALERTS = [
  ['NVDA', 1.021, 'above'],
  ['AAPL', 0.985, 'below'],
  ['LLY', 1.06, 'above'],
  ['AMD', 0.93, 'below'],
  ['COST', 1.034, 'above'],
  ['XOM', 0.957, 'below'],
  ['TSLA', 1.13, 'above'],
].map(([sym, k, op], i) => ({ sym, op, lvl: +(BY[sym].last * k).toFixed(2), on: i !== 5 }));
SECTIONS.alerts = {
  title: 'Alerts',
  group: 0,
  notes: [
    'Creating an alert means a dialog with three tabs and a grouped condition menu.',
    'An alert is a sentence. Change any word, or drag the line on the chart.',
    'It tells you how often it would have fired in the last 90 sessions, before you save it.',
    'The list is sorted by distance to trigger: the next to fire is first.',
  ],
  head: () =>
    `<h1>Alerts</h1><span class="mut">${ALERTS.filter((a) => a.on).length} active</span><span class="sp"></span>`,
  body() {
    const s = BY[S.sym];
    const A = S.al;
    if (A.for !== S.sym) {
      A.lvl = +(s.last * (A.op === 'above' ? 1.03 : 0.97)).toFixed(2);
      A.for = S.sym;
    }
    const c = s.closes.slice(-90);
    const hits = c.filter(
      (v, i) =>
        i && (A.op === 'above' ? c[i - 1] < A.lvl && v >= A.lvl : c[i - 1] > A.lvl && v <= A.lvl),
    ).length;
    const sel = (k, o) =>
      `<select data-al="${k}" aria-label="${k}">${o.map(([v, t]) => `<option value="${v}" ${v === (k === 'sym' ? S.sym : A[k]) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    const dist = (a) => (a.lvl / BY[a.sym].last - 1) * 100;
    return `<div class="cols al"><div><div class="block"><p class="say">When ${sel(
      'sym',
      STOCKS.map((x) => [x.sym, x.sym]),
    )} ${sel('op', [
      ['above', 'rises above'],
      ['below', 'falls below'],
    ])} <input data-al="lvl" type="number" step="0.01" value="${A.lvl}" aria-label="Price level"/>, tell me ${sel(
      'freq',
      [
        ['once', 'once'],
        ['bar', 'once per bar'],
        ['close', 'at bar close'],
        ['every', 'every time'],
      ],
    )} on ${sel('to', [
      ['Telegram', 'Telegram'],
      ['Email', 'email'],
      ['Push', 'this browser'],
    ])}.</p>
      <div class="drag" id="lvl">${lines(210, [{ a: c, cls: 'txt', name: 'Close' }], { level: A.lvl, fmt: (v) => num(v, v > 500 ? 0 : 1), label: 'Drag to set the level' })}</div>
      <div class="bh" style="margin:12px 0 0"><span class="mut"><span class="n" style="color:var(--text)">${pct((A.lvl / s.last - 1) * 100, 1)}</span> from the current price. ${hits ? `Would have fired ${hits} time${hits > 1 ? 's' : ''}` : 'Would not have fired'} in the last 90 sessions.</span><span class="sp"></span><button class="btn pri" data-act="mk">Create alert</button></div></div>
      <div><div class="block" style="padding-bottom:10px"><div class="bh" style="margin:0"><h2>Closest to firing</h2><span class="hint">Distance to the trigger price</span></div></div>${ALERTS.map(
        (a, i) => ({ a, i }),
      )
        .sort((x, y) => y.a.on - x.a.on || Math.abs(dist(x.a)) - Math.abs(dist(y.a)))
        .map(({ a, i }) => {
          const L = BY[a.sym].last;
          const d = dist(a);
          const near = Math.abs(d);
          return `<div class="arow ${a.on ? '' : 'off'}"><div><b>${a.sym}</b> <span class="mut">${a.op === 'above' ? 'rises above' : 'falls below'}</span> <span class="n">${num(a.lvl)}</span></div><div>${gauge({ lo: 0, hi: 15, now: 15 - near, med: 15, tone: near < 2.5 && a.on ? 'hot' : '', label: `${num(near, 1)}% from trigger` })}</div><span class="r n">${near < 0.05 ? 'at level' : num(near, 1) + '%'}</span><button class="sw-t" role="switch" aria-checked="${a.on}" aria-label="${a.sym} alert" data-act="tog" data-v="${i}"></button></div>`;
        })
        .join('')}</div></div>
    <aside class="side"><div class="block"><div class="bh" style="margin-bottom:4px"><h2>Fired</h2></div><div class="rule">${[
      ['09:41', 'META', 'rose above', 600],
      ['Dec 24', 'NVDA', 'fell below', 150],
      ['Dec 23', 'JPM', 'rose above', 315],
      ['Dec 21', 'AMD', 'fell below', 210],
      ['Dec 18', 'AAPL', 'rose above', 355],
    ]
      .map(
        ([t, y, o, l]) =>
          `<div class="log"><span class="n">${t}</span><div><b>${y}</b> ${o} <span class="n">${num(l)}</span><div class="hint">Since then <span class="n ${dir(BY[y].last - l)}">${pct((BY[y].last / l - 1) * 100, 1)}</span></div></div></div>`,
      )
      .join('')}</div></div></aside></div>`;
  },
  on: {
    tog: (v) => (ALERTS[v].on = !ALERTS[v].on),
    mk: () => {
      ALERTS.push({ sym: S.sym, op: S.al.op, lvl: S.al.lvl, on: true });
      toast(`Alert created for ${S.sym}`);
    },
  },
  after() {
    const box = $('#lvl');
    const s = BY[S.sym];
    if (!box) return;
    const c = s.closes.slice(-90);
    const set = (e) => {
      const { lo, hi } = box;
      const r = box.getBoundingClientRect();
      const v = lo + ((r.height - 22 - (e.clientY - r.top)) / (r.height - 36)) * (hi - lo);
      S.al.lvl = +clamp(v, s.last * 0.5, s.last * 1.6).toFixed(2);
      const y = clamp(e.clientY - r.top, 4, r.height - 20);
      $('.lvl', box).setAttribute('y1', y);
      $('.lvl', box).setAttribute('y2', y);
      $('[data-al="lvl"]').value = S.al.lvl;
    };
    box.onpointerdown = (e) => {
      box.setPointerCapture(e.pointerId);
      [box.lo, box.hi] = span([...c, S.al.lvl], S.al.lvl);
      set(e);
      const mv = (x) => set(x);
      box.addEventListener('pointermove', mv);
      box.onpointerup = () => {
        box.removeEventListener('pointermove', mv);
        render();
      };
    };
  },
};

/* ---------- calendar ---------- */
const MACRO = [
  [1, '10:00', 'Consumer confidence', 2],
  [2, '08:30', 'Jobless claims', 1],
  [2, '14:00', 'Fed minutes', 3],
  [7, '10:00', 'ISM manufacturing', 2],
  [9, '08:15', 'ADP employment', 2],
  [10, '08:30', 'Jobless claims', 1],
  [11, '08:30', 'Jobs report', 3],
  [15, '08:30', 'Consumer prices', 3],
  [16, '08:30', 'Producer prices', 2],
  [17, '08:30', 'Retail sales', 2],
  [24, '08:30', 'Housing starts', 1],
  [30, '14:00', 'Fed rate decision', 3],
  [31, '08:30', 'GDP, first estimate', 3],
  [32, '08:30', 'PCE inflation', 3],
  [35, '10:00', 'ISM manufacturing', 2],
  [39, '08:30', 'Jobs report', 3],
];
const EVENTS = [
  ...MACRO.map(([d, t, n, i]) => ({ d, t, n, i, k: 'eco' })),
  ...STOCKS.map((s) => {
    let d = s.earn;
    if (d % 7 > 4) d += 2;
    return { d, s, t: s.sym.length % 2 ? 'Before open' : 'After close', k: 'earn' };
  }),
  ...STOCKS.filter((s) => s.div > 1).map((s, i) => {
    let d = (i * 5) % 40;
    if (d % 7 > 4) d -= 2;
    return { d, s, k: 'div' };
  }),
].filter((e) => e.d !== 4);
SECTIONS.calendar = {
  title: 'Calendar',
  group: 0,
  notes: [
    'Companies and Economic are separate views with separate filters, in a 280px list.',
    'One week, all event types together, so a rate decision and your earnings on the same day are visible.',
    'The strip shows how busy each of the next six weeks is. A star marks symbols you hold or watch.',
  ],
  head: () =>
    `<h1>Calendar</h1><span class="sp"></span><button class="chip" data-act="mine" aria-pressed="${S.cal.mine}">${icon('star', 13)}Only my symbols</button>`,
  body() {
    const list = EVENTS.filter((e) => !S.cal.mine || !e.s || MINE.has(e.s.sym));
    const w = S.cal.w;
    const cnt = (d) => list.filter((e) => e.d === d).length;
    const mx = Math.max(...Array.from({ length: 42 }, (_, d) => cnt(d)));
    return `<div class="weeks">${[0, 1, 2, 3, 4, 5].map((k) => `<button data-act="week" data-v="${k}" aria-pressed="${k === w}"><i>${[0, 1, 2, 3, 4].map((d) => `<u style="height:${(cnt(k * 7 + d) / mx) * 100}%"></u>`).join('')}</i>${day(addDays(k * 7))}</button>`).join('')}</div>
    <div class="days">${[0, 1, 2, 3, 4]
      .map((x) => {
        const d = w * 7 + x;
        const ev = list.filter((e) => e.d === d);
        const g = (k, t, f) => {
          const m = ev.filter((e) => e.k === k);
          return m.length ? `<h3>${t}</h3>${m.map(f).join('')}` : '';
        };
        const star = (s) =>
          MINE.has(s.sym)
            ? `<span class="mine" title="You hold or watch this">${icon('star', 12)}</span>`
            : '';
        const co = (r) => (e) =>
          `<button class="ev" data-act="jump" data-v="fundamentals" data-sym="${e.s.sym}"><b>${e.s.sym}</b><span></span>${star(e.s)}<span class="n">${r(e)}</span></button>`;
        return `<div class="dy ${d === 0 ? 'today' : ''}"><h2>${day(addDays(d), { weekday: 'short' })} ${addDays(d).getDate()}${d === 0 ? ', today' : ''}</h2>${
          d === 4
            ? '<p class="hint" style="margin-top:14px">Market closed, New Year’s Day</p>'
            : g(
                'eco',
                'Economic',
                (e) =>
                  `<div class="ev"><span class="imp" title="Impact ${e.i} of 3">${[1, 2, 3].map((q) => `<i class="${q <= e.i ? 'f' : ''}"></i>`).join('')}</span><span>${e.n}</span><span class="n">${e.t}</span></div>`,
              ) +
                g(
                  'earn',
                  'Earnings',
                  co((e) => (e.t === 'After close' ? 'after' : 'before')),
                ) +
                g(
                  'div',
                  'Ex-dividend',
                  co((e) => num(e.s.div, 1) + '%'),
                ) || '<p class="hint" style="margin-top:14px">Nothing scheduled</p>'
        }</div>`;
      })
      .join('')}</div>`;
  },
  on: { mine: () => (S.cal.mine = !S.cal.mine), week: (v) => (S.cal.w = +v) },
};

/* ---------- strategy ---------- */
function backtest(s, { fast, slow, stop }) {
  const c = s.closes;
  const f = sma(c, fast);
  const l = sma(c, slow);
  let cash = 10000;
  let sh = 0;
  let entry = 0;
  let at = 0;
  const eq = [];
  const trades = [];
  c.forEach((p, i) => {
    if (sh && (f[i] < l[i] || p < entry * (1 - stop / 100))) {
      cash = sh * p;
      trades.push({ r: (p / entry - 1) * 100, from: at, to: i, stop: f[i] >= l[i] });
      sh = 0;
    } else if (!sh && i && l[i - 1] && f[i - 1] <= l[i - 1] && f[i] > l[i]) {
      sh = cash / p;
      entry = p;
      at = i;
    }
    eq.push(sh ? sh * p : cash);
  });
  if (sh) trades.push({ r: (c.at(-1) / entry - 1) * 100, from: at, to: c.length - 1, open: 1 });
  let pk = 0;
  const dd = eq.map((v) => ((pk = Math.max(pk, v)), (v / pk - 1) * 100));
  return { eq, dd, trades, hold: c.map((p) => (p / c[0]) * 10000) };
}
SECTIONS.strategy = {
  title: 'Strategy',
  group: 2,
  notes: [
    'Rules, settings and results share one 340px column. You scroll between a change and its effect.',
    'Rules stay on the left, results on the right update as you drag. No Run button.',
    'The first line answers the real question: did it beat just holding?',
    'Trades drawn as bars show whether one lucky trade carried the result.',
  ],
  head: () =>
    `${who()}<span class="sp"></span><span class="hint">3 years, daily bars, no fees</span>`,
  body() {
    const t = S.st;
    const f = (k, n, a, b, u = '') =>
      `<label class="fld"><span>${n}<b class="n" style="color:var(--text)">${t[k]}${u}</b></span><input class="sl" type="range" data-st="${k}" min="${a}" max="${b}" value="${t[k]}"/></label>`;
    return `<div class="cols st"><aside class="side l"><div class="block"><p class="say" style="font-size:16px;line-height:1.6">Buy when the <span id="s-f">${t.fast}</span>-day average crosses above the <span id="s-s">${t.slow}</span>-day average. Sell when it crosses back, or after losing <span id="s-x">${t.stop}</span>%.</p>${f('fast', 'Fast average', 5, 50, ' days')}${f('slow', 'Slow average', 20, 200, ' days')}${f('stop', 'Stop loss', 2, 25, '%')}</div></aside><div id="st-res">${this.res()}</div></div>`;
  },
  res() {
    const r = backtest(BY[S.sym], S.st);
    const g = (a) => (a.at(-1) / a[0] - 1) * 100;
    const [me, bh] = [g(r.eq), g(r.hold)];
    const win = r.trades.filter((x) => x.r > 0);
    const mx = Math.max(1, ...r.trades.map((x) => Math.abs(x.r)));
    const gl = Math.abs(r.trades.filter((x) => x.r <= 0).reduce((a, x) => a + x.r, 0));
    return `<div class="rule"><div class="block"><h2 style="font-size:19px;margin-bottom:2px">${me > bh ? 'Beat holding' : 'Lost to holding'} ${S.sym} by ${num(Math.abs(me - bh), 0)} points</h2><p class="mut" style="margin-bottom:12px">Strategy <span class="n ${dir(me)}">${pct(me, 1)}</span>, holding <span class="n ${dir(bh)}">${pct(bh, 1)}</span>. $10,000 became ${usd(r.eq.at(-1), 0)}.</p>${lines(
      250,
      [
        { a: r.eq, cls: 'acc', name: 'Strategy' },
        { a: r.hold, cls: 'dash', name: 'Holding' },
      ],
      { fmt: (v) => usd(v, 0) },
    )}</div>
      <div class="block"><dl class="stats">${[
        ['Deepest drop', num(Math.min(...r.dd), 1) + '%'],
        ['Trades', r.trades.length],
        ['Winners', r.trades.length ? num((win.length / r.trades.length) * 100, 0) + '%' : '–'],
        ['Profit factor', gl ? num(win.reduce((a, x) => a + x.r, 0) / gl, 2) : '–'],
        [
          'Time in market',
          num((r.trades.reduce((a, x) => a + x.to - x.from, 0) / DAYS) * 100, 0) + '%',
        ],
      ]
        .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
        .join('')}</dl></div>
      <div class="block"><div class="bh"><h2>Each trade</h2><span class="hint">Oldest first</span></div>${r.trades.length ? `<div class="tbars">${r.trades.map((x) => `<i class="${dir(x.r)}" title="${pct(x.r, 1)}, ${x.to - x.from} days${x.stop ? ', stopped out' : ''}${x.open ? ', still open' : ''}"><u style="${x.r >= 0 ? 'bottom:50%' : 'top:50%'};height:${Math.max(2, (Math.abs(x.r) / mx) * 48)}%"></u></i>`).join('')}</div>` : '<p class="hint">These averages never crossed. Try a shorter slow average.</p>'}</div>
      <div class="block"><div class="bh"><h2>Drop from peak</h2></div>${lines(120, [{ a: r.dd, cls: 'dn', name: 'Drop' }], { fmt: (v) => num(v, 0) + '%', area: false })}</div></div>`;
  },
  on: {},
};

/* ---------- portfolio ---------- */
const ACTIVITY = [
  [
    'Dec 18',
    'Bought 10 NVDA at 146.20',
    -1462,
    'Added after the pullback to the 50-day average. Out if it closes under 135.',
  ],
  ['Dec 10', 'Dividend from XOM', 41.2, ''],
  ['Dec 2', 'Sold 5 COST at 912.40', 4562, 'Trimmed: multiple at the top of its range.'],
  ['Nov 14', 'Dividend from AAPL', 10.4, ''],
  ['Nov 5', 'Bought 24 JPM at 221.50', -5316, 'Wanted a bank in the mix.'],
  ['Nov 1', 'Deposit', 3000, ''],
];
SECTIONS.portfolio = {
  title: 'Portfolio',
  group: 2,
  notes: [
    'Six stat cards before the first holding. Allocation and rebalancing sit two levels down inside Analysis.',
    'Value and its curve first, then what moved it today, in money.',
    'Target weight is a tick on each holding. "Show trades to target" replaces the Rebalance page.',
    'Journal notes attach to the trade they are about. The quick-trade line stays.',
  ],
  head: () =>
    `<h1>Long-term</h1><span class="sp"></span>${seg(
      'tab',
      [
        ['holdings', 'Holdings'],
        ['income', 'Income'],
        ['activity', 'Activity'],
      ],
      S.pf.tab,
      'View',
    )}`,
  body() {
    const tot = HOLD.reduce((t, h) => t + h.q * h.s.last, CASH);
    const inv = tot - CASH;
    const cost = HOLD.reduce((t, h) => t + h.q * h.avg, 0);
    const mv = HOLD.map((h) => ({ h, v: h.q * (h.s.last - h.s.prev) })).sort((a, b) => b.v - a.v);
    const dayv = mv.reduce((t, m) => t + m.v, 0);
    const mm = Math.max(...mv.map((m) => Math.abs(m.v)));
    const n = S.pf.range;
    const a = Array.from({ length: n }, (_, k) =>
      HOLD.reduce((t, h) => t + h.q * h.s.closes[DAYS - n + k], CASH),
    );
    const bm = MARKET_IX.slice(-n).map((v, i, z) => (v / z[0]) * a[0]);
    const main = {
      holdings: () =>
        `<div class="block" style="padding-bottom:6px"><div class="bh" style="margin:0"><h2>Holdings</h2><span class="hint">Tick is the target, right of it is overweight</span><span class="sp"></span><button class="chip" data-act="trades" aria-pressed="${S.pf.trades}">Show trades to target</button></div></div><table aria-label="Holdings"><thead><tr><th>Symbol</th><th class="r w">Shares</th><th class="r w">Average</th><th class="r w">Last</th><th class="r">Value</th><th class="r">Gain</th><th>Weight</th>${S.pf.trades ? '<th class="r">Trade</th>' : '<th class="r w">Today</th>'}</tr></thead><tbody>${HOLD.slice()
          .sort((x, y) => y.q * y.s.last - x.q * x.s.last)
          .map((h) => {
            const v = h.q * h.s.last;
            const g = v - h.q * h.avg;
            const w = (v / tot) * 100;
            const tr = Math.round(((h.tgt / 100) * tot - v) / h.s.last);
            return `<tr data-act="jump" data-v="chart" data-sym="${h.s.sym}" tabindex="0"><td><b>${h.s.sym}</b><span class="nm w">${h.s.name}</span></td><td class="r w">${h.q}</td><td class="r w">${num(h.avg)}</td><td class="r w">${num(h.s.last)}</td><td class="r">${usd(v, 0)}</td><td class="r ${dir(g)}">${pct((g / (h.q * h.avg)) * 100, 1)}</td><td class="gcell">${`<span class="wt"><span class="n">${num(w, 1)}%</span>` + gauge({ lo: h.tgt - 6, hi: h.tgt + 6, now: w, med: h.tgt, label: `${num(w, 1)}% of portfolio, target ${h.tgt}%` }) + '</span>'}</td>${S.pf.trades ? `<td class="r">${tr ? `${tr > 0 ? 'Buy' : 'Sell'} ${Math.abs(tr)}` : 'On target'}</td>` : `<td class="r w ${dir(h.s.chg)}">${pct(h.s.chg)}</td>`}</tr>`;
          })
          .join(
            '',
          )}<tr><td>Cash</td><td class="w" colspan="3"></td><td class="r">${usd(CASH, 0)}</td><td></td><td class="gcell">${`<span class="wt"><span class="n">${num((CASH / tot) * 100, 1)}%</span>` + gauge({ lo: 1, hi: 13, now: (CASH / tot) * 100, med: 7, label: 'Cash weight' }) + '</span>'}</td><td class="${S.pf.trades ? '' : 'w'}"></td></tr></tbody></table>`,
      income: () => {
        const m = Array(12).fill(0);
        HOLD.forEach((h, i) =>
          [0, 1, 2, 3].forEach((q) => (m[(i % 3) + q * 3] += (h.q * h.s.last * h.s.div) / 400)),
        );
        const y = m.reduce((x, v) => x + v, 0);
        return `<div class="block"><div class="hero"><div><small>Expected next 12 months</small><span class="big" style="font-size:24px">${usd(y)}</span></div><div><small>Yield</small><span class="n">${num((y / inv) * 100)}%</span></div><div><small>Yield on cost</small><span class="n">${num((y / cost) * 100)}%</span></div></div>${viz(
          200,
          (w, h) => {
            const mx = Math.max(...m);
            const bw = w / 12;
            return m
              .map((v, i) => {
                const t = (v / mx) * (h - 46);
                return `<rect x="${i * bw + bw * 0.18}" y="${h - 20 - t}" width="${bw * 0.64}" height="${t}" rx="3" fill="var(--text)" opacity=".7"/><text class="n" x="${i * bw + bw / 2}" y="${h - 26 - t}" text-anchor="middle" style="font-size:11px">${num(v, 0)}</text><text class="ax" x="${i * bw + bw / 2}" y="${h - 4}" text-anchor="middle">${new Date(2027, i, 1).toLocaleDateString('en-US', { month: w < 500 ? 'narrow' : 'short' })}</text>`;
              })
              .join('');
          },
        )}</div>`;
      },
      activity: () =>
        `<div class="block" style="padding-bottom:10px"><h2>Activity and notes</h2></div>${ACTIVITY.map(([d, t, v, j]) => `<div class="act"><span class="n mut">${d}</span><span>${t}</span><span class="n">${susd(v)}</span>${j ? `<p>${j}</p>` : ''}</div>`).join('')}`,
    }[S.pf.tab]();
    return `<div class="cols pf"><div class="rule"><div class="block"><div class="hero"><div><small>Total value</small><span class="big">${usd(tot)}</span></div><div><small>Today</small><span class="n ${dir(dayv)}">${susd(dayv)} (${pct((dayv / tot) * 100)})</span></div><div><small>Unrealized gain</small><span class="n ${dir(inv - cost)}">${susd(inv - cost)} (${pct((inv / cost - 1) * 100, 1)})</span></div><span class="sp" style="flex:1"></span>${seg(
      'range',
      [
        ['63', '3M'],
        ['126', '6M'],
        ['252', '1Y'],
        ['780', '3Y'],
      ],
      String(n),
      'Range',
    )}</div>${lines(
      220,
      [
        { a, cls: 'txt', name: 'Portfolio' },
        { a: bm, cls: 'dash', name: 'Market' },
      ],
      { fmt: (v) => usd(v / 1000, 1) + 'k' },
    )}<p class="hint" style="margin-top:4px">At today’s share counts. Dashed line: the same start value in the market.</p></div><div>${main}</div></div>
    <aside class="side rule"><div class="block"><form class="ask" data-form="trade">${icon('plus', 15)}<input name="q" aria-label="Log a trade" placeholder="buy 10 NVDA at 149.30" autocomplete="off"/><button class="btn sm">Log</button></form></div><div class="block"><div class="bh"><h2>What moved it today</h2></div>${mv.map(({ h, v }) => `<button class="bar" style="grid-template-columns:52px 1fr 62px" data-act="sym" data-v="${h.s.sym}"><b>${h.s.sym}</b>${diverge(v, mm)}<span class="n r ${dir(v)}">${susd(v)}</span></button>`).join('')}</div>
      <div class="block"><div class="bh"><h2>By sector</h2></div>${Object.entries(
        HOLD.reduce((o, h) => ((o[h.s.sector] = (o[h.s.sector] || 0) + h.q * h.s.last), o), {}),
      )
        .sort((x, y) => y[1] - x[1])
        .map(
          ([k, v]) =>
            `<div class="val" style="padding:5px 0"><header><span>${k}</span><span class="n" style="font-size:13px">${num((v / tot) * 100, 1)}%</span></header><div class="updn" style="height:4px;margin:3px 0"><i style="width:${(v / tot) * 100}%;background:var(--muted)"></i></div></div>`,
        )
        .join('')}</div></aside></div>`;
  },
  on: {
    tab: (v) => (S.pf.tab = v),
    trades: () => (S.pf.trades = !S.pf.trades),
    range: (v) => (S.pf.range = +v),
  },
  trade(q) {
    const m = q.match(
      /^(buy|sell)\s+(\d+(?:\.\d+)?)\s+([a-z-]+)(?:\s*(?:@|at)\s*(\d+(?:\.\d+)?))?$/i,
    );
    const s = m && BY[m[3].toUpperCase()];
    if (!s) return toast('Write it like “buy 10 NVDA at 149.30”.');
    const px = +(m[4] || s.last);
    const buy = m[1].toLowerCase() === 'buy';
    const h = HOLD.find((x) => x.s === s);
    if (!buy && (!h || h.q < +m[2]))
      return toast(`You hold ${h ? h.q : 0} ${s.sym}, so ${m[2]} cannot be sold.`);
    if (buy && px * m[2] > CASH)
      return toast(`That costs ${usd(px * m[2], 0)} and you have ${usd(CASH, 0)} in cash.`);
    if (!h) HOLD.push({ s, q: +m[2], avg: px, tgt: 5 });
    else {
      if (buy) h.avg = (h.avg * h.q + px * +m[2]) / (h.q + +m[2]);
      h.q += (buy ? 1 : -1) * m[2];
      if (!h.q) HOLD.splice(HOLD.indexOf(h), 1);
    }
    CASH += (buy ? -1 : 1) * m[2] * px;
    ACTIVITY.unshift([
      'Dec 28',
      `${buy ? 'Bought' : 'Sold'} ${m[2]} ${s.sym} at ${num(px)}`,
      (buy ? -1 : 1) * m[2] * px,
      '',
    ]);
    render();
    toast('Trade logged in the mockup');
  },
};
