import { FIXTURE, fixture } from "./fixture.ts"

// The clock: the wall's, or in a fixture one that starts at the fixture's time and moves only
// as the scheduler steps it.
const fixtureClock = {
  at: FIXTURE ? Date.parse(fixture.clock ?? "") || Date.UTC(2026, 2, 14, 15) : 0,
  offset: fixture.utcOffset ?? 0,
}

function now() {
  return FIXTURE ? fixtureClock.at : Date.now()
}

/** A moment in local time, as the screen shows it. */
function localTime(ms: number) {
  if (FIXTURE) {
    const date = new Date(ms + fixtureClock.offset * 60000)
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth(),
      day: date.getUTCDate(),
      hours: date.getUTCHours(),
      minutes: date.getUTCMinutes(),
      seconds: date.getUTCSeconds(),
    }
  }
  const date = new Date(ms)
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
    hours: date.getHours(),
    minutes: date.getMinutes(),
    seconds: date.getSeconds(),
  }
}

/** The start of a local day. */
function dayStart(year: number, month: number, day: number) {
  return FIXTURE
    ? Date.UTC(year, month, day) - fixtureClock.offset * 60000
    : new Date(year, month, day).getTime()
}

export { dayStart, fixtureClock, localTime, now }
