import AppKit

setvbuf(stdout, nil, _IOLBF, 0)
let workspace = NSWorkspace.shared
let clock = ISO8601DateFormatter()
clock.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

func log(_ kind: String, _ text: String) {
  print("\(clock.string(from: Date()))\t\(kind)\t\(text)")
}

func name(_ app: NSRunningApplication?) -> String {
  guard let app else { return "none" }
  return "\(app.localizedName ?? "?") [\(app.processIdentifier)] \(app.executableURL?.path ?? "")"
}

func isTestApp(_ app: NSRunningApplication?) -> Bool {
  app?.executableURL?.path.contains("node_modules/electron/dist") ?? false
}

var lastFront: pid_t = -1
var dockIcons = Set<pid_t>()
var seenWindows = Set<String>()
var samples = 0
var faults = 0

var clickable = Set<Int>()

func takesClicks(_ id: Int, _ box: CGRect) -> Bool {
  guard let height = NSScreen.screens.first?.frame.height else { return false }
  for x in stride(from: box.minX + 20, to: box.maxX, by: max(60, box.width / 6)) {
    for y in stride(from: box.minY + 10, to: box.maxY, by: max(60, box.height / 6)) {
      let point = NSPoint(x: x, y: height - y)
      if NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: 0) == id { return true }
    }
  }
  return false
}

func sinceClick() -> String {
  let seconds = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .leftMouseDown)
  return String(format: "%.2f s after a mouse press", seconds)
}

func sample() {
  samples += 1
  let front = workspace.frontmostApplication
  if front?.processIdentifier != lastFront {
    lastFront = front?.processIdentifier ?? -1
    if isTestApp(front) { faults += 1 }
    log(isTestApp(front) ? "FAULT-FRONT" : "front", name(front))
  }
  var testPids = [pid_t: NSRunningApplication]()
  for app in workspace.runningApplications where isTestApp(app) {
    testPids[app.processIdentifier] = app
    if app.activationPolicy == .regular, !dockIcons.contains(app.processIdentifier) {
      dockIcons.insert(app.processIdentifier)
      faults += 1
      log("FAULT-DOCK", name(app))
    }
  }
  let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  for window in windows {
    guard let pid = window[kCGWindowOwnerPID as String] as? pid_t, testPids[pid] != nil else { continue }
    let alpha = window[kCGWindowAlpha as String] as? Double ?? 1
    let id = window[kCGWindowNumber as String] as? Int ?? 0
    let box = (window[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) } ?? .zero
    if takesClicks(id, box), !clickable.contains(id) {
      clickable.insert(id)
      faults += 1
      log("FAULT-CLICKABLE", "pid \(pid) window \(id) \(box)")
    }
    let key = "\(id) \(alpha > 0)"
    if seenWindows.contains(key) { continue }
    seenWindows.insert(key)
    if alpha > 0 { faults += 1 }
    let layer = window[kCGWindowLayer as String] as? Int ?? 0
    log(alpha > 0 ? "FAULT-WINDOW" : "unseen-window", "pid \(pid) window \(id) alpha \(alpha) layer \(layer) \(box)")
  }
}

workspace.notificationCenter.addObserver(
  forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
) { note in
  let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
  if isTestApp(app) {
    faults += 1
    log("FAULT-ACTIVATED", "\(name(app)) \(sinceClick())")
  }
}
signal(SIGTERM, SIG_IGN)
let stop = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
stop.setEventHandler {
  log("end", "samples \(samples) faults \(faults)")
  exit(faults == 0 ? 0 : 1)
}
stop.resume()
let timer = Timer(timeInterval: 0.02, repeats: true) { _ in sample() }
RunLoop.main.add(timer, forMode: .common)
log("start", "every 20 ms")
RunLoop.main.run()
