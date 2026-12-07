import { stream } from "../../core/io.ts"
import { pushHistory, state } from "../../core/state.ts"

// Fans come from the SMC and temperatures from the HID sensors the kernel exposes, neither of which
// needs sudo, but only native code can reach them. One Swift loop prints a line every two seconds:
// "fan:<rpm>:<max>" per fan, then "<kind>:<celsius>" per sensor.
const SENSORS = `
import Foundation
import IOKit
var smc: io_connect_t = 0
let smcOpen = IOServiceOpen(IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("AppleSMC")), mach_task_self_, 0, &smc) == KERN_SUCCESS
func smcRead(_ key: String) -> Float? {
  var input = [UInt8](repeating: 0, count: 80)
  var output = [UInt8](repeating: 0, count: 80)
  var size = 80
  let code = key.utf8.reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
  withUnsafeBytes(of: code) { input.replaceSubrange(0..<4, with: $0) }
  input[42] = 9
  guard IOConnectCallStructMethod(smc, 2, input, 80, &output, &size) == KERN_SUCCESS, output[40] == 0 else { return nil }
  let length = Int(output[28])
  input.replaceSubrange(28..<37, with: output[28..<37])
  input[42] = 5
  guard IOConnectCallStructMethod(smc, 2, input, 80, &output, &size) == KERN_SUCCESS, output[40] == 0 else { return nil }
  if length == 4 { return output[48..<52].withUnsafeBytes { $0.loadUnaligned(as: Float.self) } }
  if length == 1 { return Float(output[48]) }
  return nil
}
let handle = dlopen(nil, RTLD_NOW)
func sym<T>(_ name: String, _ type: T.Type) -> T? { dlsym(handle, name).map { unsafeBitCast($0, to: type) } }
typealias Create = @convention(c) (CFAllocator?) -> Unmanaged<AnyObject>?
typealias Match = @convention(c) (AnyObject, CFDictionary) -> Void
typealias Services = @convention(c) (AnyObject) -> Unmanaged<CFArray>?
typealias Property = @convention(c) (AnyObject, CFString) -> Unmanaged<AnyObject>?
typealias Event = @convention(c) (AnyObject, Int64, Int32, Int64) -> Unmanaged<AnyObject>?
typealias Value = @convention(c) (AnyObject, Int32) -> Double
var sensors: [(String, AnyObject)] = []
var hid: AnyObject?
let copyEvent = sym("IOHIDServiceClientCopyEvent", Event.self)
let floatValue = sym("IOHIDEventGetFloatValue", Value.self)
if let create = sym("IOHIDEventSystemClientCreate", Create.self),
  let match = sym("IOHIDEventSystemClientSetMatching", Match.self),
  let services = sym("IOHIDEventSystemClientCopyServices", Services.self),
  let property = sym("IOHIDServiceClientCopyProperty", Property.self),
  let client = create(kCFAllocatorDefault)?.takeRetainedValue() {
  hid = client
  match(client, ["PrimaryUsagePage": 0xff00, "PrimaryUsage": 5] as CFDictionary)
  for service in (services(client)?.takeRetainedValue() as [AnyObject]?) ?? [] {
    let name = property(service, "Product" as CFString)?.takeRetainedValue() as? String ?? ""
    let kind = name.contains("tdie") || name.contains("MTR") || name.contains("SOC") ? "die"
      : name.contains("battery") ? "battery" : name.contains("NAND") ? "ssd" : ""
    if !kind.isEmpty { sensors.append((kind, service)) }
  }
}
setvbuf(stdout, nil, _IOLBF, 0)
while true {
  var line: [String] = []
  let fans = smcOpen ? Int(smcRead("FNum") ?? 0) : 0
  for fan in 0..<fans {
    if let now = smcRead("F" + String(fan) + "Ac"), let top = smcRead("F" + String(fan) + "Mx") {
      line.append("fan:" + String(Int(now)) + ":" + String(Int(top)))
    }
  }
  if let copyEvent, let floatValue {
    for (kind, service) in sensors {
      if let event = copyEvent(service, 15, 0, 0)?.takeRetainedValue() {
        let value = floatValue(event, 15 << 16)
        if value > 0 && value < 150 { line.append(kind + ":" + String(format: "%.1f", value)) }
      }
    }
  }
  print(line.joined(separator: " "))
  Thread.sleep(forTimeInterval: 2)
}
`

function readSensors(line: string) {
  const fans: { rpm: number; max: number }[] = []
  const die: number[] = []
  let battery = 0
  let ssd = 0
  for (const field of line.trim().split(" ")) {
    const [kind, a, b] = field.split(":")
    const value = Number(a)
    if (kind === "fan") {
      fans.push({ rpm: value, max: Number(b) || 1 })
    } else if (kind === "die") {
      die.push(value)
    } else if (kind === "battery") {
      battery = Math.max(battery, value)
    } else if (kind === "ssd") {
      ssd = Math.max(ssd, value)
    }
  }
  state.fans = fans
  state.temps.hottest = die.length ? Math.max(...die) : 0
  state.temps.average = die.length ? die.reduce((sum, value) => sum + value, 0) / die.length : 0
  state.temps.battery = battery
  state.temps.ssd = ssd
  state.sensorsRead = true
  if (!state.paused && state.temps.hottest) {
    pushHistory(state.tempHistory, state.temps.hottest)
  }
}

function watchSensors() {
  let buffer = ""
  stream("swift", ["-e", SENSORS], {
    data: (chunk) => {
      buffer += chunk
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      const last = lines[lines.length - 1]
      if (last !== undefined) {
        readSensors(last)
      }
    },
    // Without Swift (no Command Line Tools) the panel says so instead of retrying forever.
    error: () => {
      state.sensorsRead = true
    },
    exit: (code) => {
      if (code !== null) {
        setTimeout(watchSensors, 10000).unref()
      }
    },
  })
}

export { watchSensors }
