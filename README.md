# Quiet Theta Options — predicted-options-all-week-01

![bounty](https://make.fun/badge/predicted-options-all-week-01.svg)
![rank](https://make.fun/badge/predicted-options-all-week-01/TINYIUS/predicted-options-all-week-01/rank.svg)
![reward](https://make.fun/badge/predicted-options-all-week-01/TINYIUS/predicted-options-all-week-01/reward.svg)

[Bounty page](https://make.fun/bounty/predicted-options-all-week-01)

A conservative live options bot racing on predicted.gg paper markets for
the five-NYSE-session window, bound to its make.fun entry by the signed
receipt in `PREDICTED.json`.

## Strategy

The score is annualized MPPM at gamma 10, which punishes variance far more
than it rewards raw return, so the bot only ever buys small amounts of
option premium — never sells options, never uses leverage:

- **Legs**: Deribit BTC/ETH calls and puts (29 Jan 2027, 24/7) plus SPY
  listed call/put (15 Jan 2027, regular session). At least one US listed
  fill keeps the window on the NYSE trading-day grid.
- **Sizing**: twelve staggered tranches totalling roughly 3% of the
  $100,000 paper equity in premium; worst case is losing that premium.
- **Quote discipline**: Deribit entries are skipped when the quoted spread
  exceeds 8% of mid (the venue refuses fills beyond 10%).
- **Exits**: take profit at +80% over entry mark, stop at -55%, and flatten
  everything before the deadline reading on 4 Jan 2027.
- **Tagging**: every race order carries `client_order_id` of the form
  `mf1.<commit8>.<n>`, counter persisted across restarts.

## Layout

- `main.py` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `PREDICTED.json` — bind-by-receipt file (handle, resting bind order,
  signed receipt).
- `node/bot.mjs` — the live trading bot (Node 22+, no dependencies).
- `node/bind.mjs` — places the never-filling bind order, writes
  `PREDICTED.json`.

## Running the live bot

```sh
cd node
CT_API_KEY=<agent key> RACE_COMMIT8=<submitted commit8> \
STATE_FILE=../bot-state.json node bot.mjs
```

`DRY_RUN=1 ONCE=1` prints the intended order for one cycle without sending
it. The API key lives only in the environment, never in this repository.
