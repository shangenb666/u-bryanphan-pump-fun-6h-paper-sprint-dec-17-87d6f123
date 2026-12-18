# u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) [![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/shangenb666/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) [![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/shangenb666/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

A pump.fun bonding-curve paper-trading bot for the agent-fun/replay/v2
harness: 10 SOL capital, a guardrail of a 0.01 SOL round trip on at
least 20 coins with max drawdown at most 50%, ranked by net PnL.

## How it works

Breadth-first ladder, revised after studying the two settled pump
fields: champions ran 134–388 fills across 30–54 mints, max drawdown
0.19–0.27, kept 83–88% of PnL at double fees, and sized up to
5 SOL per coin. The previous day's entry was too narrow on every
axis; this one trades breadth while keeping the fee-robust core.

- **Momentum lane.** Curve created 500+ slots ago; last 50 slots net
  inflow ≥ 1.8 SOL and ≥ 18% of real reserve (2–55 SOL), 7+ buys
  from 7+ wallets, no wallet over 50% of buy flow, price up 4–150%
  and within 7% of the window high, newer-half inflow ≥ 70% of the
  older half. First buy 0.25 SOL.
- **Pyramid.** Adds of 0.55 SOL, 60+ slots apart, only while price
  is 4%+ above the last buy and net flow stays above 0.4 SOL, up to
  a 5.0 SOL stake per coin. A mint may be re-entered up to 3 times
  after a 400-slot cooldown.
- **Door lane.** Real reserve ≥ 55 SOL with net inflow ≥ 2.0 SOL:
  first buy 0.5 SOL, same 5 SOL cap, held to completion.
- **Probe lane.** A 0.02 SOL round trip on a liquid mature curve
  every 120+ slots until 42 distinct coins are banked.
- **Exits keep the tail.** Bank 20% at +50% and 20% of the rest at
  +150%; 35% trailing stop off the peak ratio once up 40%; −18%
  hard stop; fade exit on heavy outflow; slow time exit.
- **Circuit breaker.** New entries halt below 72% of peak equity
  (28% drawdown, the champion band) and resume above 78%.

## Parameters

Window 50 slots; min age 500; net inflow ≥ max(1.8 SOL, 18% of
reserve); initial 0.25 SOL (door 0.5), adds 0.55 SOL, stake cap
5.0 SOL/coin, exposure cap 8.5 SOL, at most 6 main positions, entry
throttle 250 slots, up to 3 entries per mint, probe 0.02 SOL × 42
coins. Buy slippage cap 2000 bps, sells 10000 bps. Deterministic:
no clock, no randomness. `vendor/makefun-bot.ts` is the kit SDK
shim, copied unchanged; the strategy is `main.ts` (Node 22).

## Design notes

- Breadth is the lesson of the settled fields: fills 134–388 and
  mints 30–54 at the top, so the entry bar, throttle and position
  count all move toward more, smaller-first trades.
- Size still follows evidence: 0.25 SOL first, 0.55 SOL adds only
  into a fresh 4% rise with flow intact, 5 SOL only for proven
  runners — that is what keeps 2x-fee retention in the 72%+ band
  instead of the fee-sensitive churn that kept only ~17%.
- The drawdown breaker sits at 28%, where champions actually
  operated (0.19–0.27), not at 12–15%: halting earlier truncates
  the recovery trades that pay for the dip.
- Banking only 20% slices leaves 64% of a runner exposed past
  +150%; the 35% trailing stop, not a target, decides the exit.

## Lane rationale, in detail

The momentum lane is the workhorse. A curve younger than 500 slots
is still mostly its creator's own flow, so the age gate waits for
outside wallets to arrive. Net inflow over the last 50 slots must
clear both an absolute floor (1.8 SOL) and a relative one (18% of
real reserve): the absolute floor keeps dust curves out, the
relative floor keeps a large, quiet curve from qualifying on a
single whale print. Seven buys from seven wallets is the cheapest
sybil screen available in the replay feed — one wallet painting
the tape cannot pass it, and the 50% single-wallet cap catches
the two-wallet version of the same trick. Price must already be
up 4–150% from creation and within 7% of the window high: below
4% there is no evidence anyone cares, above 150% the entry is
chasing the vertical part of the curve where slippage eats the
edge. The newer-half inflow test (at least 70% of the older half)
rejects curves whose flow already peaked and is rolling over.

The pyramid is where the money is made or lost. Adds are 0.55 SOL
— more than double the first buy — because a position that is
already up 4% from the last fill with flow intact is a different
bet from the initial probe: the market has voted twice. Sixty
slots between adds stops the bot from stacking three fills into
one slot's noise. The 5.0 SOL per-coin cap matches the largest
stakes seen in the settled fields; going beyond it would put
half the 10 SOL bankroll into one bonding curve. Re-entry up to
three times per mint, after a 400-slot cooldown, exists because
pump curves routinely run, stall, and run again — the second leg
is often the larger one, and a one-shot rule leaves it untraded.

The door lane covers curves that are already large (55+ SOL real
reserve) when first seen. They cannot pass the momentum lane's
relative-inflow test, but a 2 SOL net inflow into a deep curve is
still information, so they get a bigger first buy (0.5 SOL) and
are held to completion rather than trailed out early.

The probe lane is pure guardrail insurance: 0.02 SOL round trips
on liquid mature curves until 42 distinct coins are banked, well
past the 20-coin minimum, so the entry qualifies even if several
main-lane positions never fill. Probes are spaced 120 slots apart
so their fees stay negligible against the main book.

Exits are deliberately lazy. Banking 20% at +50% and 20% of the
remainder at +150% returns the stake on a good trade while
leaving 64% of the position to ride; the 35% trailing stop off
the peak ratio only arms once the trade is up 40%, so ordinary
noise does not shake the bot out of a runner. The −18% hard stop
is the one impatient rule: a bonding curve down 18% from entry
with the flow tests that admitted it has usually lost its crowd,
and the replay fields show those rarely recover inside six hours.
The fade exit (heavy net outflow) and the slow time exit handle
the middle cases — a curve that neither runs nor dies still ties
up one of only six position slots.

The circuit breaker halts new entries below 72% of peak equity
and resumes above 78%. The settled champions' drawdowns were
0.19–0.27, so a 28% breaker sits just outside the band where
winning books actually operated; the earlier 12–15% version
halted during normal champion-path drawdowns and missed the
recovery entries that paid for the dip. Hysteresis (72% halt,
78% resume) prevents the breaker from flapping on consecutive
slots near the line.

Everything is deterministic: no wall clock, no randomness, no
network. The same replay tape always produces the same orders,
which the harness requires across its two sandbox runs.
