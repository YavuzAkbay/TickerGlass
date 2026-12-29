// Sample data. Prices are a seeded random walk that ends at a plausible price; every derived
// figure (RSI, ranges, returns, backtests, payoffs) is computed from it.
const RAW = `NVDA|NVIDIA|Technology|149.3|3610|44|0.03|2.6
AAPL|Apple|Technology|358.54|5200|41|0.4|1.4
MSFT|Microsoft|Technology|489.93|3640|34|0.7|1.3
GOOGL|Alphabet|Communication|273.1|3400|25|0.3|1.6
AMZN|Amazon|Consumer cyclical|244.43|2600|33|0|1.8
META|Meta Platforms|Communication|609.89|1600|26|0.3|1.9
AVGO|Broadcom|Technology|300.86|1400|62|0.8|2.3
TSLA|Tesla|Consumer cyclical|380.14|1500|180|0|3.1
TSM|Taiwan Semiconductor|Technology|342.34|1800|29|1|2
ORCL|Oracle|Technology|163.88|465|36|1.2|2.4
AMD|AMD|Technology|206.03|336|58|0|2.9
PLTR|Palantir|Technology|163.59|394|210|0|3.4
ASML|ASML|Technology|1303.08|502|38|0.7|2
NFLX|Netflix|Communication|94.41|400|37|0|1.8
CRM|Salesforce|Technology|251.2|240|33|0.7|1.8
ADBE|Adobe|Technology|332.6|140|20|0|1.9
QCOM|Qualcomm|Technology|171.4|184|16|2.1|2
INTC|Intel|Technology|38.2|172|0|0|2.8
DIS|Walt Disney|Communication|111.7|199|17|0.9|1.4
TMUS|T-Mobile US|Communication|212.8|238|21|1.8|1.2
VZ|Verizon|Communication|40.6|171|9|6.7|1
T|AT&T|Communication|25.1|178|8|4.4|1.1
LLY|Eli Lilly|Healthcare|1092.22|1030|52|0.6|1.9
JNJ|Johnson & Johnson|Healthcare|204.3|492|20|2.5|0.9
UNH|UnitedHealth|Healthcare|331.8|300|17|2.6|2
ABBV|AbbVie|Healthcare|228.6|404|60|2.9|1.2
MRK|Merck|Healthcare|99.2|246|13|3.3|1.3
PFE|Pfizer|Healthcare|25.3|144|15|6.8|1.3
TMO|Thermo Fisher|Healthcare|571.4|214|33|0.3|1.5
JPM|JPMorgan Chase|Financials|318.4|872|16|1.8|1.2
V|Visa|Financials|344.39|668|33|0.7|1
MA|Mastercard|Financials|566.1|508|36|0.5|1.1
BAC|Bank of America|Financials|54.8|400|15|2|1.4
GS|Goldman Sachs|Financials|879.2|264|18|1.8|1.6
BRK-B|Berkshire Hathaway|Financials|499.32|1077|16|0|0.8
WFC|Wells Fargo|Financials|92.1|289|15|1.9|1.5
WMT|Walmart|Consumer staples|111.94|892|39|0.8|1
COST|Costco|Consumer staples|886.81|393|48|0.6|1.1
PG|Procter & Gamble|Consumer staples|143.7|336|21|2.9|0.8
KO|Coca-Cola|Consumer staples|70.1|302|23|2.9|0.7
PEP|PepsiCo|Consumer staples|148.9|204|28|3.8|0.9
PM|Philip Morris|Consumer staples|158.2|246|29|3.7|1
HD|Home Depot|Consumer cyclical|349.6|348|24|2.6|1.2
MCD|McDonald's|Consumer cyclical|312.4|222|27|2.4|0.9
NKE|Nike|Consumer cyclical|63.8|94|33|2.5|1.8
XOM|Exxon Mobil|Energy|118.08|498|17|3.4|1.3
CVX|Chevron|Energy|150.2|302|21|4.6|1.3
COP|ConocoPhillips|Energy|94.6|117|13|3.6|1.7
SLB|SLB|Energy|38.7|58|14|3|1.9
CAT|Caterpillar|Industrials|577.3|270|30|1|1.6
GE|GE Aerospace|Industrials|311.5|329|42|0.5|1.6
BA|Boeing|Industrials|217.9|166|0|0|2
UNP|Union Pacific|Industrials|231.8|137|20|2.4|1.1
RTX|RTX|Industrials|183.6|246|38|1.5|1.1
NEE|NextEra Energy|Utilities|80.3|167|26|2.8|1.3
DUK|Duke Energy|Utilities|117.2|91|18|3.6|0.8
LIN|Linde|Materials|426.4|199|29|1.4|1
FCX|Freeport-McMoRan|Materials|50.8|73|36|1.2|2.4
PLD|Prologis|Real estate|127.7|119|37|3.2|1.4
O|Realty Income|Real estate|56.4|52|53|5.7|0.9`;

function rng(seed) {
  let a = 0;
  for (const c of seed) a = (Math.imul(a, 31) + c.charCodeAt(0)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(6.2832 * r());
const DAYS = 780;
const mktR = rng('market-2');
const MKT = Array.from({ length: DAYS }, () => gauss(mktR) * 0.007 + 0.0004);

function walk(seed, last, vol) {
  const r = rng(seed);
  const beta = 0.5 + vol * 0.35;
  let x = 0;
  let drift = 0;
  const p = MKT.map((m, i) => {
    if (i % 60 === 0) drift = gauss(r) * 0.0011 * vol;
    x += m * beta + gauss(r) * 0.0072 * vol + drift;
    return x;
  });
  return p.map((v) => last * Math.exp(v - x));
}
function sma(a, n) {
  let s = 0;
  return a.map((v, i) => {
    s += v - (i >= n ? a[i - n] : 0);
    return i >= n - 1 ? s / n : null;
  });
}
function rsi14(a) {
  let g = 0;
  let l = 0;
  for (let i = a.length - 90; i < a.length; i++) {
    const d = a[i] - a[i - 1];
    g = (g * 13 + Math.max(d, 0)) / 14;
    l = (l * 13 + Math.max(-d, 0)) / 14;
  }
  return 100 - 100 / (1 + g / l);
}
const STOCKS = RAW.split('\n').map((line) => {
  const [sym, name, sector, last, mcap, pe, div, vol] = line.split('|');
  const s = { sym, name, sector, last: +last, mcap: +mcap, pe: +pe || null, div: +div, vol: +vol };
  const c = (s.closes = walk(sym, s.last, s.vol));
  const n = c.length - 1;
  const yr = c.slice(-252);
  const ret = (d) => (c[n] / c[n - d] - 1) * 100;
  const r = rng(sym + 'x');
  Object.assign(s, {
    prev: c[n - 1],
    chg: ret(1),
    w1: ret(5),
    m1: ret(21),
    ytd: ret(249),
    lo52: Math.min(...yr),
    hi52: Math.max(...yr),
    rsi: rsi14(c),
    relvol: Math.exp(gauss(r) * 0.35 + Math.abs(ret(1)) * 0.08),
    fpe: s.pe ? s.pe * (0.75 + r() * 0.22) : null,
  });
  s.off = (s.last / s.hi52 - 1) * 100;
  s.earn = 14 + Math.floor(r() * 26);
  return s;
});
const BY = Object.fromEntries(STOCKS.map((s) => [s.sym, s]));
const SECTORS = [...new Set(STOCKS.map((s) => s.sector))];
const TODAY = new Date(2026, 11, 28);
const addDays = (n) => new Date(2026, 11, 28 + n);

/** Mean of normalized member prices: a sector or whole-market index starting at 100. */
function indexOf(list) {
  const w = list.reduce((t, s) => t + s.mcap, 0);
  return list[0].closes.map((_, i) =>
    list.reduce((t, s) => t + (s.mcap / w) * (s.closes[i] / s.closes[0]) * 100, 0),
  );
}
const MARKET_IX = indexOf(STOCKS);
const SECTOR_IX = Object.fromEntries(
  SECTORS.map((n) => [n, indexOf(STOCKS.filter((s) => s.sector === n))]),
);

const MARGINS = {
  Technology: [0.6, 0.32, 0.26],
  Communication: [0.55, 0.28, 0.21],
  'Consumer cyclical': [0.38, 0.12, 0.085],
  Healthcare: [0.62, 0.22, 0.17],
  Financials: [0.7, 0.38, 0.29],
  'Consumer staples': [0.42, 0.17, 0.12],
  Energy: [0.33, 0.15, 0.1],
  Industrials: [0.31, 0.16, 0.11],
  Utilities: [0.5, 0.24, 0.14],
  Materials: [0.4, 0.22, 0.15],
  'Real estate': [0.66, 0.35, 0.27],
};
/** Statements in $B, oldest first: 5 fiscal years or 8 quarters. */
function statements(sym, basis) {
  const s = BY[sym];
  const n = basis === 'annual' ? 5 : 8;
  const r = rng(sym + basis);
  const [g0, o0, n0] = MARGINS[s.sector];
  const ni = s.mcap / (s.pe || 45);
  let rev = (ni / n0) * (basis === 'annual' ? 1 : 0.25);
  const cols = [];
  for (let i = 0; i < n; i++) {
    const j = () => 1 + gauss(r) * 0.035;
    const season = basis === 'annual' ? 1 : [1.12, 0.94, 0.95, 0.99][i % 4];
    const R = rev * season;
    const gross = R * Math.min(0.92, g0 * j());
    const op = Math.min(gross * 0.8, R * o0 * j());
    const net = Math.min(op * 0.92, R * n0 * j());
    const ocf = net * 1.22 * j();
    cols.unshift({
      rev: R,
      gross,
      op,
      net,
      ocf,
      capex: -ocf * 0.24 * j(),
      assets: rev * (basis === 'annual' ? 1.5 : 6),
      liab: rev * (basis === 'annual' ? 0.95 : 3.8) * j(),
      debt: rev * (basis === 'annual' ? 0.3 : 1.2) * j(),
      cash: rev * (basis === 'annual' ? 0.18 : 0.72) * j(),
    });
    rev /= 1 + (basis === 'annual' ? 0.03 + r() * 0.13 : r() * 0.045);
  }
  const labels =
    basis === 'annual'
      ? ['FY22', 'FY23', 'FY24', 'FY25', 'FY26']
      : ['Q4 24', 'Q1 25', 'Q2 25', 'Q3 25', 'Q4 25', 'Q1 26', 'Q2 26', 'Q3 26'];
  cols.forEach((c, i) => {
    c.label = labels[i];
    c.fcf = c.ocf + c.capex;
    c.equity = c.assets - c.liab;
    c.eps = c.net / (s.mcap / s.last);
  });
  return cols;
}
