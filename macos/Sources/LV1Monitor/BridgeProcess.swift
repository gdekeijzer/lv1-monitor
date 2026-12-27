import Foundation
import Observation

/**
 * De lokale bridge: Node.js met de gebundelde bridge uit de app (Contents/Resources).
 * Stoppen gaat met SIGTERM, zodat de bridge netjes afsluit (LV1-verbindingen, mDNS-afmelding).
 * Valt de app weg, dan sluit stdin en stopt de bridge vanzelf (LV1_EXIT_WITH_PARENT).
 */
@MainActor @Observable
final class BridgeProcess {
  enum Phase: Equatable { case stopped, starting, running, stopping, failed(String) }

  struct Config {
    var lv1Host: String
    var httpPort: Int
    var httpsPort: Int?
    var pin: String
    var name: String
    var mdns: Bool
    var dataDir: URL
  }

  private(set) var phase: Phase = .stopped
  private(set) var lines: [String] = []
  private(set) var startedAt: Date?
  /** Wordt aangeroepen als het proces stopt; `true` = onverwacht (fout). */
  var onExit: ((Bool) -> Void)?

  private var proc: Process?
  private var input: Pipe?
  private var buffer = Data()
  private var whenStopped: [() -> Void] = []

  var isActive: Bool { phase == .starting || phase == .running }

  static func resource(_ path: String) -> URL? {
    Bundle.main.resourceURL?.appendingPathComponent(path)
  }

  private func nodeURL() -> URL? {
    let fm = FileManager.default
    if let u = Self.resource("node"), fm.isExecutableFile(atPath: u.path) { return u }
    for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] where fm.isExecutableFile(atPath: p) {
      return URL(fileURLWithPath: p)
    }
    return nil
  }

  func start(_ c: Config) {
    guard !isActive, phase != .stopping else { return }
    guard let node = nodeURL() else {
      phase = .failed("Node.js not found.")
      return
    }
    guard let script = Self.resource("bridge/main.mjs"), FileManager.default.fileExists(atPath: script.path),
          let web = Self.resource("bridge/web") else {
      phase = .failed("The bridge is missing from this app. Build the app with `npm run mac`.")
      return
    }
    try? FileManager.default.createDirectory(at: c.dataDir, withIntermediateDirectories: true)

    var args = [script.path, "--lv1", c.lv1Host, "--listen", String(c.httpPort), "--data", c.dataDir.path, "--web", web.path]
    if let h = c.httpsPort { args += ["--https-port", String(h)] } else { args.append("--no-https") }
    if !c.pin.isEmpty { args += ["--engineer-pin", c.pin] }
    if c.mdns {
      if !c.name.trimmingCharacters(in: .whitespaces).isEmpty { args += ["--name", c.name] }
    } else {
      args.append("--no-mdns")
    }

    let p = Process()
    p.executableURL = node
    p.arguments = args
    p.currentDirectoryURL = c.dataDir
    var env = ProcessInfo.processInfo.environment
    env["LV1_EXIT_WITH_PARENT"] = "1"
    env.removeValue(forKey: "LV1_ENGINEER_PIN")
    p.environment = env

    let out = Pipe()
    p.standardOutput = out
    p.standardError = out
    let inp = Pipe()
    p.standardInput = inp
    input = inp
    out.fileHandleForReading.readabilityHandler = { [weak self] h in
      let data = h.availableData
      Task { @MainActor in self?.consume(data) }
    }
    p.terminationHandler = { [weak self] done in
      let code = done.terminationStatus
      Task { @MainActor in self?.ended(code) }
    }

    append("— starting bridge: LV1 \(c.lv1Host), port \(c.httpPort) —")
    buffer = Data()
    phase = .starting
    startedAt = Date()
    do {
      try p.run()
      proc = p
    } catch {
      phase = .failed(error.localizedDescription)
      startedAt = nil
    }
  }

  func stop(_ done: (() -> Void)? = nil) {
    guard let p = proc else {
      done?()
      return
    }
    if let done { whenStopped.append(done) }
    phase = .stopping
    p.terminate()
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
      MainActor.assumeIsolated {
        if self?.proc === p, p.isRunning { kill(p.processIdentifier, SIGKILL) }
      }
    }
  }

  func clearLog() { lines = [] }

  private func consume(_ data: Data) {
    guard !data.isEmpty else { return }
    buffer.append(data)
    while let nl = buffer.firstIndex(of: 0x0A) {
      let lineData = buffer[buffer.startIndex..<nl]
      buffer.removeSubrange(buffer.startIndex...nl)
      if let line = String(data: lineData, encoding: .utf8) { take(line) }
    }
  }

  private func take(_ raw: String) {
    let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !line.isEmpty else { return }
    append(line)
    if phase == .starting, line.contains("listening on") { phase = .running }
  }

  private func append(_ line: String) {
    lines.append(line)
    if lines.count > 2000 { lines.removeFirst(lines.count - 2000) }
  }

  private func ended(_ code: Int32) {
    if !buffer.isEmpty, let rest = String(data: buffer, encoding: .utf8) { take(rest) }
    buffer = Data()
    let wanted = phase == .stopping
    proc = nil
    input = nil
    startedAt = nil
    if wanted || code == 0 {
      phase = .stopped
      append("— bridge stopped —")
    } else {
      let reason = lines.last(where: { $0.contains("already in use") || $0.lowercased().contains("error") || $0.contains("failed") })
      phase = .failed(reason ?? "The bridge stopped (code \(code)).")
    }
    onExit?(!wanted && code != 0)
    let callbacks = whenStopped
    whenStopped = []
    callbacks.forEach { $0() }
  }
}
