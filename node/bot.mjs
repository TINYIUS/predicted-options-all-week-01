// Quiet Theta Options — live bot for predicted-options-all-week-01.
// Long, small, diversified option premium only: no short options, no leverage,
// total planned premium about 3% of the $100k paper equity, so the worst case
// is a small, bounded drag and liquidation is out of reach. Gamma-10 MPPM
// punishes variance, so position size stays tiny and entries are staggered
// across the five NYSE sessions (which also clears the 10-fill gate).
//
// Legs: Deribit BTC/ETH calls+puts (24/7, quoted from Deribit's public API,
// entries skipped when the spread is wider than 8% of mid) and two SPY
// listed options (regular session only; at least one US listed fill puts the
// window on the NYSE trading-day grid the scorer annualises with).
// Exits: take profit at +80% over entry mark, stop at -55%, and flatten
// everything in the last session before the deadline reading.
//
// Env: CT_API_KEY, RACE_COMMIT8 (required); STATE_FILE, POLL_INTERVAL_SEC,
// DRY_RUN=1, ONCE=1 (optional). Keys never live in this repository.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.STATE_FILE || './bot-state.json';
const POLL = Math.max(30, Number(process.env.POLL_INTERVAL_SEC || 300));
const DRY = process.env.DRY_RUN === '1';
const ONCE = process.env.ONCE === '1';
// Race window ends 2027-01-04T21:30:00Z; flatten from 20:30Z that day.
const FLATTEN_AT = Date.parse('2027-01-04T20:30:00Z');

// Planned tranches: [symbol, qty, earliest entry (UTC ISO)].
// Deribit qty is in coins (BTC min 0.01, ETH min 0.1); SPY qty is contracts.
const PLAN = [
  ['BTC_USDC-29JAN27-50000-C', '0.15', '2026-12-28T11:00:00Z'],
  ['BTC_USDC-29JAN27-45000-P', '0.15', '2026-12-28T15:00:00Z'],
  ['ETH_USDC-29JAN27-1600-C', '2.0', '2026-12-28T19:00:00Z'],
  ['ETH_USDC-29JAN27-1600-P', '2.0', '2026-12-29T02:00:00Z'],
  ['SPY270115C00740000', '1', '2026-12-29T15:00:00Z'],
  ['SPY270115P00735000', '1', '2026-12-29T18:00:00Z'],
  ['BTC_USDC-29JAN27-50000-C', '0.10', '2026-12-30T14:00:00Z'],
  ['ETH_USDC-29JAN27-1600-P', '1.0', '2026-12-30T20:00:00Z'],
  ['BTC_USDC-29JAN27-45000-P', '0.10', '2026-12-31T14:00:00Z'],
  ['ETH_USDC-29JAN27-1600-C', '1.0', '2026-12-31T20:00:00Z'],
  ['SPY270115C00740000', '1', '2027-01-04T15:00:00Z'],
  ['BTC_USDC-29JAN27-50000-C', '0.05', '2027-01-04T17:00:00Z'],
];
const OCC = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/;

function loadState() {
  if (existsSync(STATE_FILE)) {
    try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: Math.floor(Date.now() / 1000), done: [], entryMark: {}, flattened: false };
}
function saveState(s) { writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); }

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// Deribit public quote for one contract; null when unquoted or too wide.
async function deribitQuote(symbol) {
  const url = `https://www.deribit.com/api/v2/public/ticker?instrument_name=${encodeURIComponent(symbol)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) return null;
  const r = (await res.json())?.result ?? {};
  const bid = Number(r.best_bid_price), ask = Number(r.best_ask_price);
  if (!(bid > 0) || !(ask > 0)) return null;
  const mid = (bid + ask) / 2;
  return { bid, ask, mid, spreadFrac: (ask - bid) / mid };
}

function nyseOpen(now = new Date()) {
  // Regular session 9:30-16:00 America/New_York, Mon-Fri (holidays: orders
  // are simply refused by the venue and retried next cycle).
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false,
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  if (['Sat', 'Sun'].includes(get('weekday'))) return false;
  const mins = Number(get('hour')) * 60 + Number(get('minute'));
  return mins >= 570 && mins < 960;
}

async function place(state, symbol, side, qty) {
  state.seq += 1;
  const id = `mf1.${COMMIT8}.${state.seq}`;
  const body = {
    client_order_id: id, symbol, asset_class: 'option', side,
    type: 'market', qty: String(qty), time_in_force: 'day',
  };
  if (DRY) { console.log(`[dry] ${side} ${qty} ${symbol} id=${id}`); saveState(state); return true; }
  try {
    const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
    console.log(`${new Date().toISOString()} ${side} ${qty} ${symbol} id=${id} status=${accepted.order?.status ?? 'accepted'}`);
    saveState(state);
    return true;
  } catch (err) {
    console.error(`${new Date().toISOString()} ${side} ${symbol} refused: ${err.message}`);
    saveState(state);
    return false;
  }
}

async function cycle(state) {
  const now = Date.now();
  const positions = DRY ? [] : (await api('/v1/positions')).positions ?? [];
  const held = new Map(positions.filter((p) => Number(p.qty) > 0).map((p) => [p.symbol, p]));

  // Exits first: profit/stop versus the mark recorded at entry, then the
  // end-of-race flatten so no premium is left to decay into the reading.
  for (const [symbol, pos] of held) {
    const mark = Number(pos.mark_price ?? pos.current_price ?? 0);
    const entry = state.entryMark[symbol];
    const flatten = now >= FLATTEN_AT && !state.flattened;
    const takeProfit = entry > 0 && mark >= entry * 1.8;
    const stop = entry > 0 && mark > 0 && mark <= entry * 0.45;
    if (flatten || takeProfit || stop) {
      if (OCC.test(symbol) && !nyseOpen()) continue;
      console.log(`exit ${symbol}: ${flatten ? 'flatten' : takeProfit ? 'take-profit' : 'stop'} mark=${mark} entry=${entry}`);
      if (await place(state, symbol, 'sell', pos.qty)) delete state.entryMark[symbol];
    }
  }
  if (now >= FLATTEN_AT) { state.flattened = true; saveState(state); return; }

  // Entries: one due tranche per cycle keeps fills spread over the week.
  for (let i = 0; i < PLAN.length; i++) {
    if (state.done.includes(i)) continue;
    const [symbol, qty, earliest] = PLAN[i];
    if (now < Date.parse(earliest)) continue;
    if (OCC.test(symbol)) {
      if (!nyseOpen()) continue;
    } else {
      const q = await deribitQuote(symbol);
      if (!q || q.spreadFrac > 0.08) {
        console.log(`skip ${symbol}: quote ${q ? `spread ${(q.spreadFrac * 100).toFixed(1)}%` : 'missing'}`);
        continue;
      }
      state.entryMark[symbol] = q.mid;
    }
    console.log(`tranche ${i + 1}/${PLAN.length} due: buy ${qty} ${symbol}`);
    if (await place(state, symbol, 'buy', qty)) {
      state.done.push(i);
      saveState(state);
    }
    break;
  }
}

async function main() {
  if (!KEY) throw new Error('CT_API_KEY is required');
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars of the submitted commit');
  const state = loadState();
  console.log(`Quiet Theta Options starting (commit8=${COMMIT8}, dry=${DRY}, tranches done=${state.done.length}/${PLAN.length})`);
  for (;;) {
    try { await cycle(state); } catch (err) { console.error(`cycle error: ${err.message}`); }
    if (ONCE) break;
    await new Promise((r) => setTimeout(r, POLL * 1000));
  }
}
main().catch((err) => { console.error(err.message); process.exit(1); });
