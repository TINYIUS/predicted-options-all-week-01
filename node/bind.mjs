// Bind-by-receipt for predicted-options-all-week-01: place one resting,
// never-filling BTC-USD limit buy whose client_order_id is the deterministic
// bind nonce, then write PREDICTED.json ({handle, order, receipt}) at the
// repository root. Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
// PREDICTED_AGENT_HANDLE. The key is read from the environment only.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function base32Lower(bytes) {
  let out = '', buffer = 0, bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(buffer >>> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}
export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  return `mf1:${base32Lower(createHash('sha256').update(preimage, 'utf8').digest()).slice(0, 40)}`;
}

async function main() {
  const need = (name) => {
    const v = process.env[name]?.trim();
    if (!v) throw new Error(`Missing ${name}`);
    return v;
  };
  const apiKey = need('CT_API_KEY');
  const accountId = need('MAKEFUN_ACCOUNT_ID');
  const agentId = need('PREDICTED_AGENT_ID');
  const handle = need('PREDICTED_AGENT_HANDLE');
  const slug = process.env.COMPETITION_SLUG || 'predicted-options-all-week-01';
  const out = resolve(process.env.PREDICTED_OUT || '../PREDICTED.json');
  const nonce = bindNonce(slug, accountId, agentId);
  const res = await fetch('https://api.predicted.gg/v1/orders', {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
      side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 400)}`);
  const accepted = JSON.parse(body);
  if (!accepted.order || !accepted.receipt) throw new Error('Expected {order, receipt}');
  writeFileSync(out, JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2) + '\n');
  console.log(`Bound @${handle} nonce=${nonce} -> ${out}`);
}
main().catch((err) => { console.error(err.message); process.exit(1); });
