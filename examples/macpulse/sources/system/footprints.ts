import { stream } from "../../core/io.ts"

// Footprint and energy come from one top left running, read as it prints: starting top costs
// most of a second of CPU, so starting it every few seconds would make macpulse a load itself.
const footprints = new Map<number, { memory: number; power: number }>()

function sizeOf(value: string) {
  const match = value.match(/^([\d.]+)([BKMGT])/)
  const scale = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }
  return match ? Number(match[1]) * (scale[match[2] as keyof typeof scale] ?? 1) : 0
}

function readFootprints(sample: string) {
  const table = sample.split(/^PID\s+MEM\s+POWER\s*$/m)[1]
  if (!table) {
    return
  }
  footprints.clear()
  for (const line of table.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\S+)\s+([\d.]+)/)
    if (match) {
      footprints.set(Number(match[1]), { memory: sizeOf(match[2] ?? ""), power: Number(match[3]) })
    }
  }
}

function watchFootprints() {
  let buffer = ""
  stream("top", ["-l", "0", "-s", "3", "-stats", "pid,mem,power"], {
    data: (chunk) => {
      buffer += chunk
      // Each sample starts with its "Processes:" line, so a sample is whole once the next begins.
      const samples = buffer.split(/^(?=Processes:)/m)
      if (samples.length < 2) {
        return
      }
      readFootprints(samples[samples.length - 2] ?? "")
      buffer = samples[samples.length - 1] ?? ""
    },
    exit: () => {
      setTimeout(watchFootprints, 5000).unref()
    },
  })
}

export { footprints, readFootprints, watchFootprints }
