// What macOS's busiest background daemons are doing, in a few words: their names don't say.
const PURPOSES = new Map([
  ["kernel_task", "macOS kernel · also throttles when hot"],
  ["WindowServer", "draws every window on screen"],
  ["mds", "Spotlight indexing"],
  ["mds_stores", "Spotlight indexing"],
  ["mdworker", "Spotlight indexing a file"],
  ["mdworker_shared", "Spotlight indexing a file"],
  ["corespotlightd", "Spotlight indexing app content"],
  ["spotlightknowledged", "Spotlight learning from your files"],
  ["spotlightknowledged.updater", "Spotlight learning from your files"],
  ["duetexpertd", "Siri suggestions, learning app use"],
  ["coreduetd", "Siri suggestions, learning app use"],
  ["knowledge-agent", "Siri knowledge, learning app use"],
  ["suggestd", "Siri suggestions from mail and messages"],
  ["biomesyncd", "syncing on-device learning to iCloud"],
  ["photoanalysisd", "Photos analysing faces and scenes"],
  ["mediaanalysisd", "analysing photos and video"],
  ["backupd", "Time Machine backup"],
  ["cloudd", "iCloud sync"],
  ["bird", "iCloud Drive sync"],
  ["fileproviderd", "cloud files syncing"],
  ["nsurlsessiond", "background downloads"],
  ["softwareupdated", "checking for macOS updates"],
  ["syspolicyd", "checking apps are safe to open"],
  ["XprotectService", "malware scan"],
  ["trustd", "checking certificates"],
  ["triald", "Apple feature experiments"],
  ["logd", "system logging"],
  ["cfprefsd", "reading and writing app settings"],
])

/** What a macOS daemon is doing, or "" for a name not on the list. */
function daemonPurpose(name: string) {
  return PURPOSES.get(name) ?? ""
}

export { daemonPurpose }
