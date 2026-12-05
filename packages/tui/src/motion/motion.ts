import type { Frame } from "../app/frame.ts"

// The longest step a spring takes at once, in milliseconds, and the most time one frame moves
// it: a frame that comes late doesn't make it jump.
const STEP = 4
const MOST = 64

/**
 * How far along a transition is, 0 to 1, from how much of its time has passed, 0 to 1.
 * @experimental
 */
type Easing = (progress: number) => number

/** @experimental */
function linear(progress: number) {
  return progress
}

/**
 * Starts slowly and speeds up.
 * @experimental
 */
function easeIn(progress: number) {
  return progress * progress * progress
}

/**
 * Starts quickly and slows down: what most things that move in an interface use.
 * @experimental
 */
function easeOut(progress: number) {
  const left = 1 - progress
  return 1 - left * left * left
}

/**
 * Speeds up, then slows down.
 * @experimental
 */
function easeInOut(progress: number) {
  if (progress < 0.5) {
    return 4 * progress * progress * progress
  }
  const left = -2 * progress + 2
  return 1 - (left * left * left) / 2
}

/** @experimental */
interface SpringOptions {
  /** How hard it pulls toward its target: higher is faster. 170 by default. */
  stiffness?: number
  /** How much it resists moving: lower overshoots and bounces. 26 by default. */
  damping?: number
  /** How heavy it is: higher is slower to start and stop. 1 by default. */
  mass?: number
  /** How close to its target, and how slow, it is when it stops. 0.01 by default. */
  precision?: number
}

/**
 * A number that springs toward a target: set where it goes with `to`, and call `update` in the
 * view each frame for where it is now. It keeps its speed when the target changes on the way, so
 * it never jumps. While it moves, `update` asks for the next frame, so an app without `fps`
 * draws until it rests.
 * @experimental
 */
function createSpring(value: number = 0, options: SpringOptions = {}) {
  const stiffness = options.stiffness ?? 170
  const damping = options.damping ?? 26
  const mass = Math.max(0.0001, options.mass ?? 1)
  const precision = options.precision ?? 0.01
  // The frame time it was last moved to, or -1 when it starts again from the next frame.
  let last = -1

  const spring = {
    /** Where it is, as of the last `update`. */
    value,
    /** Where it's going. */
    target: value,
    /** How fast it moves, in units a second. */
    velocity: 0,
    /** Whether it's on its way, rather than at rest at its target. */
    moving: false,
    /** Sends it toward `target`, from where it is, at the speed it has. */
    to(target: number) {
      if (target === spring.target) {
        return
      }
      spring.target = target
      if (!spring.moving) {
        spring.moving = true
        last = -1
      }
    },
    /** Puts it at `value` at once, at rest. */
    set(next: number) {
      spring.value = next
      spring.target = next
      spring.velocity = 0
      spring.moving = false
    },
    /** Moves it to `frame`'s time, and returns where it is. */
    update(frame: Frame) {
      if (!spring.moving) {
        return spring.value
      }
      let left = last < 0 ? 0 : Math.min(MOST, Math.max(0, frame.time - last))
      last = frame.time
      while (left > 0) {
        const step = Math.min(STEP, left) / 1000
        const force = -stiffness * (spring.value - spring.target) - damping * spring.velocity
        spring.velocity += (force / mass) * step
        spring.value += spring.velocity * step
        left -= STEP
      }
      if (
        Math.abs(spring.velocity) < precision &&
        Math.abs(spring.value - spring.target) < precision
      ) {
        spring.value = spring.target
        spring.velocity = 0
        spring.moving = false
        return spring.value
      }
      frame.animate()
      return spring.value
    },
  }
  return spring
}

/** @experimental */
type Spring = ReturnType<typeof createSpring>

/** @experimental */
interface TransitionOptions {
  /** How long it takes, in milliseconds. 250 by default. */
  duration?: number
  /** How it moves over that time. `easeOut` by default. */
  easing?: Easing
}

/**
 * A number that moves to a target over a set time, on a curve: set where it goes with `to`, and
 * call `update` in the view each frame for where it is now. A new target starts again from where
 * it is. While it moves, `update` asks for the next frame, so an app without `fps` draws until
 * it's there.
 * @experimental
 */
function createTransition(value: number = 0, options: TransitionOptions = {}) {
  const duration = Math.max(0, options.duration ?? 250)
  const easing = options.easing ?? easeOut
  let from = value
  // When it started, in frame time, or -1 when it starts at the next frame.
  let started = -1

  const transition = {
    /** Where it is, as of the last `update`. */
    value,
    /** Where it's going. */
    target: value,
    /** Whether it's on its way. */
    moving: false,
    /** Sends it toward `target`, from where it is now. */
    to(target: number) {
      if (target === transition.target) {
        return
      }
      from = transition.value
      transition.target = target
      transition.moving = true
      started = -1
    },
    /** Puts it at `value` at once. */
    set(next: number) {
      transition.value = next
      transition.target = next
      transition.moving = false
    },
    /** Moves it to `frame`'s time, and returns where it is. */
    update(frame: Frame) {
      if (!transition.moving) {
        return transition.value
      }
      if (started < 0) {
        started = frame.time
      }
      const progress = duration > 0 ? Math.min(1, (frame.time - started) / duration) : 1
      if (progress >= 1) {
        transition.value = transition.target
        transition.moving = false
        return transition.value
      }
      transition.value = from + (transition.target - from) * easing(Math.max(0, progress))
      frame.animate()
      return transition.value
    },
  }
  return transition
}

/** @experimental */
type Transition = ReturnType<typeof createTransition>

export {
  createSpring,
  createTransition,
  type Easing,
  easeIn,
  easeInOut,
  easeOut,
  linear,
  type Spring,
  type SpringOptions,
  type Transition,
  type TransitionOptions,
}
