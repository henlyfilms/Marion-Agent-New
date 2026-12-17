import AppKit
import Carbon
import ApplicationServices
import Foundation

struct TeachEvent {
  var type: String
  var fields: [String: Any] = [:]
}

enum TeachKeys {
  static let named: [UInt16: String] = [
    36: "Enter", 76: "Enter", 48: "Tab", 53: "Escape", 51: "Backspace", 117: "Delete", 49: "Space",
    123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp",
    115: "Home", 119: "End", 116: "PageUp", 121: "PageDown",
    122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6", 98: "F7", 100: "F8",
    101: "F9", 109: "F10", 103: "F11", 111: "F12",
  ]
  static let fieldKeys: Set<String> = ["Enter", "Tab", "Escape"]
  static let functionKeys: Set<String> = Set((1...12).map { "F\($0)" })
  static let fieldShortcuts: Set<String> = ["a", "c", "v", "x", "z", "y"]

  struct Modifiers {
    var command = false
    var control = false
    var option = false
    var shift = false
    var any: Bool { command || control || option }
    var shortcut: Bool { command || control }
  }

  static func name(base: String, modifiers: Modifiers) -> String {
    var parts: [String] = []
    if modifiers.control { parts.append("Control") }
    if modifiers.option { parts.append("Alt") }
    if modifiers.command { parts.append("Meta") }
    if modifiers.shift { parts.append("Shift") }
    parts.append(base)
    return parts.joined(separator: "+")
  }

  static func classify(
    keyCode: UInt16, shortcutBase: String?, modifiers: Modifiers, inField: Bool, secure: Bool
  ) -> TeachEvent? {
    if let named = named[keyCode] {
      let kept = fieldKeys.contains(named) || functionKeys.contains(named)
      if (inField || secure) && !kept { return typed(secure: secure) }
      return TeachEvent(type: "key", fields: ["key": name(base: named, modifiers: modifiers)])
    }
    if !modifiers.shortcut {
      return inField || secure ? typed(secure: secure) : TeachEvent(type: "gap", fields: ["reason": "typing"])
    }
    if secure { return typed(secure: true) }
    guard let base = shortcutBase, base.count == 1, let scalar = base.unicodeScalars.first,
      CharacterSet.alphanumerics.contains(scalar) || CharacterSet.punctuationCharacters.contains(scalar)
    else { return TeachEvent(type: "gap", fields: ["reason": "key"]) }
    let lower = base.lowercased()
    if inField && fieldShortcuts.contains(lower) { return typed(secure: secure) }
    return TeachEvent(type: "key", fields: ["key": name(base: lower, modifiers: modifiers)])
  }

  static func typed(secure: Bool) -> TeachEvent {
    TeachEvent(type: "typed", fields: ["secure": secure])
  }
}

enum TeachJson {
  static let limit = 160

  static func clean(_ value: String?) -> String? {
    guard let value else { return nil }
    let flat = value.components(separatedBy: .controlCharacters).joined(separator: " ")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    if flat.isEmpty { return nil }
    return String(flat.prefix(limit))
  }

  static func line(_ event: TeachEvent) -> String {
    var object: [String: Any] = ["type": event.type]
    for (key, value) in event.fields {
      if let text = value as? String {
        if let cleaned = clean(text) { object[key] = cleaned }
      } else {
        object[key] = value
      }
    }
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
      let text = String(data: data, encoding: .utf8)
    else { return "{\"type\":\"error\",\"code\":\"encode\"}" }
    return text
  }
}

enum TeachHidden {
  static let bundles: Set<String> = [
    "com.1password.1password", "com.agilebits.onepassword7", "com.agilebits.onepassword-osx",
    "com.bitwarden.desktop", "com.apple.Passwords", "com.apple.keychainaccess", "com.lastpass.LastPass",
    "com.dashlane.dashlanephonefinal", "com.dashlane.Dashlane", "org.keepassxc.keepassxc", "com.callpod.keepermac",
    "in.sinew.Enpass-Desktop", "com.nordpass.macos.NordPass", "com.proton.pass",
  ]

  static let own = ["app.marion.", "com.marion.", "ai.marion."]

  static func isOwn(bundle: String?, pid: pid_t, parent: pid_t) -> Bool {
    if pid == parent { return true }
    guard let bundle else { return false }
    return own.contains { bundle.hasPrefix($0) }
  }

  static func isSecret(bundle: String?) -> Bool {
    guard let bundle else { return false }
    return bundles.contains(bundle)
  }
}

func selfTest() -> Int32 {
  var modifiers = TeachKeys.Modifiers()
  var lines: [String] = []
  let check: (TeachEvent?) -> Void = { event in lines.append(event.map(TeachJson.line) ?? "null") }
  check(TeachKeys.classify(keyCode: 36, shortcutBase: nil, modifiers: modifiers, inField: true, secure: false))
  check(TeachKeys.classify(keyCode: 0, shortcutBase: nil, modifiers: modifiers, inField: true, secure: false))
  check(TeachKeys.classify(keyCode: 0, shortcutBase: nil, modifiers: modifiers, inField: false, secure: false))
  check(TeachKeys.classify(keyCode: 0, shortcutBase: nil, modifiers: modifiers, inField: true, secure: true))
  check(TeachKeys.classify(keyCode: 125, shortcutBase: nil, modifiers: modifiers, inField: false, secure: false))
  check(TeachKeys.classify(keyCode: 51, shortcutBase: nil, modifiers: modifiers, inField: true, secure: false))
  modifiers.command = true
  check(TeachKeys.classify(keyCode: 1, shortcutBase: "S", modifiers: modifiers, inField: false, secure: false))
  check(TeachKeys.classify(keyCode: 9, shortcutBase: "v", modifiers: modifiers, inField: true, secure: false))
  check(TeachKeys.classify(keyCode: 9, shortcutBase: "v", modifiers: modifiers, inField: true, secure: true))
  check(TeachKeys.classify(keyCode: 36, shortcutBase: nil, modifiers: modifiers, inField: true, secure: false))
  check(TeachKeys.classify(keyCode: 200, shortcutBase: nil, modifiers: modifiers, inField: false, secure: false))
  check(TeachKeys.classify(keyCode: 51, shortcutBase: nil, modifiers: modifiers, inField: true, secure: false))
  modifiers.command = false
  modifiers.option = true
  check(TeachKeys.classify(keyCode: 37, shortcutBase: "l", modifiers: modifiers, inField: true, secure: false))
  check(TeachKeys.classify(keyCode: 37, shortcutBase: "l", modifiers: modifiers, inField: false, secure: false))
  modifiers.shift = true
  check(TeachKeys.classify(keyCode: 37, shortcutBase: "l", modifiers: modifiers, inField: false, secure: false))
  modifiers.shift = false
  check(TeachKeys.classify(keyCode: 51, shortcutBase: nil, modifiers: modifiers, inField: true, secure: false))
  check(TeachKeys.classify(keyCode: 123, shortcutBase: nil, modifiers: modifiers, inField: true, secure: false))
  check(TeachKeys.classify(keyCode: 123, shortcutBase: nil, modifiers: modifiers, inField: false, secure: false))
  modifiers.option = false
  check(TeachKeys.classify(keyCode: 122, shortcutBase: nil, modifiers: modifiers, inField: true, secure: false))
  modifiers.control = true
  check(TeachKeys.classify(keyCode: 0, shortcutBase: "a", modifiers: modifiers, inField: false, secure: false))
  lines.append(
    TeachJson.line(
      TeachEvent(
        type: "click",
        fields: [
          "app": "Notes", "window": "Shopping\nlist", "role": "AXButton", "name": "New note", "secure": false,
          "frame": [10, 20, 30, 40],
        ])))
  lines.append(TeachJson.line(TeachEvent(type: "typed", fields: ["label": "Email", "role": "AXTextField", "secure": false])))
  let seen: (String?, pid_t) -> String = { bundle, pid in
    TeachHidden.isOwn(bundle: bundle, pid: pid, parent: 9) ? "own" : TeachHidden.isSecret(bundle: bundle) ? "secret" : "shown"
  }
  lines.append(seen("com.1password.1password", 5))
  lines.append(seen("com.apple.Notes", 9))
  lines.append(seen("com.apple.Notes", 5))
  lines.append(seen("app.marion.agent.next", 5))
  lines.append(seen("app.marion.desktop", 5))
  lines.append(seen("ai.marion.agent", 5))
  print(lines.joined(separator: "\n"))
  return 0
}

final class TeachMonitor {
  let parent = getppid()
  var monitors: [Any] = []
  var lastApp: pid_t = 0
  var lastTypedField: String?

  func emit(_ event: TeachEvent) {
    FileHandle.standardOutput.write((TeachJson.line(event) + "\n").data(using: .utf8) ?? Data())
  }

  func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
  }

  func text(_ element: AXUIElement, _ name: String) -> String? {
    attribute(element, name) as? String
  }

  func windowTitle(_ element: AXUIElement) -> String? {
    guard let window = attribute(element, kAXWindowAttribute) else { return nil }
    return text(window as! AXUIElement, kAXTitleAttribute)
  }

  func isSecure(_ element: AXUIElement) -> Bool {
    text(element, kAXSubroleAttribute) == kAXSecureTextFieldSubrole || IsSecureEventInputEnabled()
  }

  func isField(_ element: AXUIElement) -> Bool {
    let role = text(element, kAXRoleAttribute) ?? ""
    return [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, "AXSearchField"].contains(role)
  }

  func label(_ element: AXUIElement) -> String? {
    text(element, kAXTitleAttribute) ?? text(element, kAXDescriptionAttribute)
      ?? text(element, kAXPlaceholderValueAttribute)
  }

  func frontApp() -> NSRunningApplication? {
    NSWorkspace.shared.frontmostApplication
  }

  enum Seen { case shown, own, secret }

  func seen(_ app: NSRunningApplication?) -> Seen {
    guard let app else { return .secret }
    if TeachHidden.isOwn(bundle: app.bundleIdentifier, pid: app.processIdentifier, parent: parent) { return .own }
    return TeachHidden.isSecret(bundle: app.bundleIdentifier) ? .secret : .shown
  }

  func hiddenEvent(_ seen: Seen) -> TeachEvent? {
    seen == .secret ? TeachEvent(type: "hidden") : nil
  }

  func focused() -> AXUIElement? {
    guard let app = frontApp() else { return nil }
    let element = AXUIElementCreateApplication(app.processIdentifier)
    guard let focused = attribute(element, kAXFocusedUIElementAttribute) else { return nil }
    return (focused as! AXUIElement)
  }

  func click(_ event: NSEvent) {
    let front = seen(frontApp())
    if front != .shown { return hiddenEvent(front).map(emit) ?? () }
    let point = NSEvent.mouseLocation
    let height = NSScreen.screens.first?.frame.height ?? 0
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(height - point.y), &found)
      == .success, let element = found
    else { return emit(TeachEvent(type: "gap", fields: ["reason": "hidden"])) }
    var pid: pid_t = 0
    AXUIElementGetPid(element, &pid)
    let owner = NSRunningApplication(processIdentifier: pid)
    let owned = seen(owner)
    if owned != .shown { return hiddenEvent(owned).map(emit) ?? () }
    if isSecure(element) {
      return emit(TeachEvent(type: "typed", fields: ["secure": true, "app": owner?.localizedName ?? ""]))
    }
    var fields: [String: Any] = [
      "app": owner?.localizedName ?? "", "role": text(element, kAXRoleAttribute) ?? "", "secure": false,
      "field": isField(element),
    ]
    if let name = label(element) { fields["name"] = name }
    if let window = windowTitle(element) { fields["window"] = window }
    var position: AnyObject?
    var size: AnyObject?
    var origin = CGPoint.zero
    var extent = CGSize.zero
    if AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &position) == .success,
      AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &size) == .success
    {
      AXValueGetValue(position as! AXValue, .cgPoint, &origin)
      AXValueGetValue(size as! AXValue, .cgSize, &extent)
      fields["frame"] = [Int(origin.x), Int(origin.y), Int(extent.width), Int(extent.height)]
    }
    lastTypedField = nil
    emit(TeachEvent(type: "click", fields: fields))
  }

  func key(_ event: NSEvent) {
    let app = frontApp()
    if seen(app) != .shown { return }
    let element = focused()
    let secure = element.map(isSecure) ?? IsSecureEventInputEnabled()
    let inField = secure || (element.map(isField) ?? false)
    var modifiers = TeachKeys.Modifiers()
    modifiers.command = event.modifierFlags.contains(.command)
    modifiers.control = event.modifierFlags.contains(.control)
    modifiers.option = event.modifierFlags.contains(.option)
    modifiers.shift = event.modifierFlags.contains(.shift)
    let base = modifiers.shortcut && !secure ? event.charactersIgnoringModifiers : nil
    guard
      var classified = TeachKeys.classify(
        keyCode: event.keyCode, shortcutBase: base, modifiers: modifiers, inField: inField, secure: secure)
    else { return }
    if classified.type == "typed" {
      let fieldKey = secure ? "secure" : "\(element.flatMap(label) ?? "")|\(element.flatMap(windowTitle) ?? "")"
      if lastTypedField == fieldKey { return }
      lastTypedField = fieldKey
      classified.fields["app"] = app?.localizedName ?? ""
      if !secure, let element {
        if let name = label(element) { classified.fields["label"] = name }
        classified.fields["role"] = text(element, kAXRoleAttribute) ?? ""
        if let window = windowTitle(element) { classified.fields["window"] = window }
      }
    } else {
      lastTypedField = nil
    }
    emit(classified)
  }

  func scroll(_ event: NSEvent) {
    let app = frontApp()
    if seen(app) != .shown { return }
    emit(
      TeachEvent(
        type: "scroll",
        fields: ["app": app?.localizedName ?? "", "dx": Int(event.scrollingDeltaX), "dy": Int(event.scrollingDeltaY)]))
  }

  func switched(_ app: NSRunningApplication?) {
    guard let app, app.processIdentifier != lastApp else { return }
    lastApp = app.processIdentifier
    lastTypedField = nil
    let kind = seen(app)
    if kind != .shown { return hiddenEvent(kind).map(emit) ?? () }
    emit(TeachEvent(type: "app", fields: ["app": app.localizedName ?? ""]))
  }

  func start() -> Int32 {
    guard AXIsProcessTrusted() else {
      emit(TeachEvent(type: "error", fields: ["code": "accessibility"]))
      return 3
    }
    NSApplication.shared.setActivationPolicy(.prohibited)
    monitors.append(
      NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
        self?.click(event)
      } as Any)
    monitors.append(
      NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] event in self?.key(event) } as Any)
    monitors.append(
      NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { [weak self] event in self?.scroll(event) } as Any)
    NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { [weak self] note in
      self?.switched(note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
    }
    Thread.detachNewThread {
      while FileHandle.standardInput.availableData.count > 0 {}
      exit(0)
    }
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [parent] _ in
      if getppid() != parent { exit(0) }
    }
    emit(TeachEvent(type: "ready"))
    NSApplication.shared.run()
    return 0
  }
}

if CommandLine.arguments.contains("--self-test") {
  exit(selfTest())
}
let monitor = TeachMonitor()
exit(monitor.start())
