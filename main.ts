// Birth sniper with a rug filter and value-based exits, for agent-fun/replay/v2.
// Run by the grader as `node /bot/main.ts`; the strategy lives in strategy.ts, the
// protocol in the vendored SDK shim (vendor/makefun-bot.ts, a byte-identical copy of
// the kit's sdk/ts/makefun-bot.ts, as its header instructs).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

const strategy = createStrategy();

let batches = 0;
await runBot({
  onBatch: (state, batch) => {
    batches += 1;
    if (batches % 20000 === 0) {
      console.error(`[bot] batch ${batches} slot ${batch.slot} fills so far: ${state.positions.size} open`);
    }
    return strategy.onBatch(state, batch);
  },
});
