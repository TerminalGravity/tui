import { run } from "../../core/io.ts"
import { info } from "../../core/state.ts"

async function readInfo() {
  const [version, build, hardware, displays, sysctl] = await Promise.all([
    run("sw_vers", ["-productVersion"]),
    run("sw_vers", ["-buildVersion"]),
    run("sysctl", ["-n", "hw.model"]),
    run("system_profiler", ["SPDisplaysDataType", "SPHardwareDataType"]),
    run("sysctl", [
      "hw.perflevel0.name",
      "hw.perflevel0.logicalcpu",
      "hw.perflevel1.name",
      "hw.perflevel1.logicalcpu",
    ]),
  ])
  info.macos = version.trim()
  info.build = build.trim()
  info.model = displays.match(/Model Name: (.+)/)?.[1]?.trim() ?? hardware.trim()
  const resolution = displays.match(/Resolution: (\d+) x (\d+)/)
  if (resolution) {
    info.display = `${resolution[1]}×${resolution[2]}`
    info.pixels = Number(resolution[1]) * Number(resolution[2])
  }
  const value = (key: string) => sysctl.match(new RegExp(`${key}: (.+)`))?.[1]?.trim() ?? ""
  info.perf0 = {
    name: value("hw.perflevel0.name") || "P",
    count: Number(value("hw.perflevel0.logicalcpu")),
  }
  info.perf1 = {
    name: value("hw.perflevel1.name") || "E",
    count: Number(value("hw.perflevel1.logicalcpu")),
  }
  // 0 means macOS's default: about three quarters of memory on Macs with more than 36 GB, two
  // thirds below. Raising it with sysctl is how people fit bigger models, and a reboot resets it.
  const limit = Number((await run("sysctl", ["-n", "iogpu.wired_limit_mb"])).trim()) || 0
  info.gpuCapSet = limit > 0
  if (limit > 0) {
    info.gpuCap = limit * 1024 * 1024
    return
  }
  // Without a limit set, Metal's own recommendation is the cap (84% of memory on this Mac, not the
  // 75% often quoted). Only Metal knows it, so ask Swift once; the guess stands if it can't.
  info.gpuCap = info.memory * (info.memory > 36 * 1024 ** 3 ? 0.75 : 0.67)
  const metal = Number(
    (
      await run("swift", [
        "-e",
        "import Metal; print(MTLCreateSystemDefaultDevice()?.recommendedMaxWorkingSetSize ?? 0)",
      ])
    ).trim(),
  )
  if (metal > 0) {
    info.gpuCap = metal
  }
}

export { readInfo }
