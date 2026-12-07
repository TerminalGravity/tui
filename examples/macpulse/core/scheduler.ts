import { fixtureClock, now } from "./clock.ts"
import { FIXTURE } from "./fixture.ts"
import { state } from "./state.ts"

// In a fixture the timers are the scheduler's own, run as advance() steps the clock, so every run
// samples the same things in the same order.
const timers: { due: number; ms: number; tick: () => Promise<void> }[] = []

function every(ms: number, task: () => unknown) {
  let busy = false
  const tick = async () => {
    if (busy || state.paused) {
      return
    }
    busy = true
    try {
      await task()
    } finally {
      busy = false
    }
  }
  void tick()
  if (FIXTURE) {
    timers.push({ due: now() + ms, ms, tick })
  } else {
    setInterval(tick, ms).unref()
  }
}

/** Moves a fixture's clock on by `ms`, running each timer as it comes due and letting it finish. */
async function advance(ms: number) {
  const end = fixtureClock.at + ms
  // Whatever was started before, like the first samples, lands first.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await stepTo(end)
}

async function stepTo(end: number) {
  let next: (typeof timers)[number] | undefined
  for (const timer of timers) {
    if (timer.due <= end && (!next || timer.due < next.due)) {
      next = timer
    }
  }
  if (!next) {
    fixtureClock.at = end
    return
  }
  fixtureClock.at = next.due
  next.due += next.ms
  void next.tick()
  // A fixture answers at once, so one turn of the event loop lets every reply land.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await stepTo(end)
}

export { advance, every }
