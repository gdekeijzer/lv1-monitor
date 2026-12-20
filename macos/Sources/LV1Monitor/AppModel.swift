import AppKit
import Foundation
import Observation

enum BridgeSource: String { case local, network }

/** Tabbladen van het hoofdvenster: de mixer en de beheerkant (voorheen de admin). */
enum MainTab: String, CaseIterable, Identifiable {
  case mixer = "Mixer"
  case shows = "Shows"
  case profiles = "Profielen"
  case devices = "Telefoons"
  case bridge = "Bridge"
  var id: String { rawValue }
}

/** Groep in bewerking (nieuw of bestaand). */
@MainActor @Observable
final class GroupDraft: Identifiable {
  let id = UUID()
  var groupId: String?
  var name: String
  var color: String?
  var members: Set<String>

  init(_ g: GroupState? = nil) {
    groupId = g?.id
    name = g?.name ?? ""
    color = g?.color
    members = Set(g?.members.map(\.key) ?? [])
  }
}

/** Mixnaam en -kleur in bewerking. */
@MainActor @Observable
final class MixLabelDraft: Identifiable {
  let id = UUID()
  let aux: Int
  let consoleName: String
  var name: String
  var color: String?

  init(_ a: AuxInfo) {
    aux = a.index
    consoleName = a.consoleName ?? a.name
    name = a.name
    color = a.color
  }
}

/** Ja/nee-vraag (verwijderen, show laden …). */
@MainActor
func confirm(_ title: String, _ message: String = "", ok: String = "OK", destructive: Bool = false) -> Bool {
  let alert = NSAlert()
  alert.messageText = title
  alert.informativeText = message
  alert.addButton(withTitle: ok)
  alert.addButton(withTitle: "Annuleer")
  if destructive { alert.buttons.first?.hasDestructiveAction = true }
  return alert.runModal() == .alertFirstButtonReturn
}

/** Instellingen (⌘,), bewaard in UserDefaults. */
@MainActor @Observable
final class AppSettings {
  private let d = UserDefaults.standard

  var source: BridgeSource { didSet { d.set(source.rawValue, forKey: "source") } }
  var lv1Host: String { didSet { d.set(lv1Host, forKey: "lv1Host") } }
  var httpPort: Int { didSet { d.set(httpPort, forKey: "httpPort") } }
  var httpsEnabled: Bool { didSet { d.set(httpsEnabled, forKey: "httpsEnabled") } }
  var httpsPort: Int { didSet { d.set(httpsPort, forKey: "httpsPort") } }
  var pin: String { didSet { d.set(pin, forKey: "pin") } }
  var bridgeName: String { didSet { d.set(bridgeName, forKey: "bridgeName") } }
  var mdns: Bool { didSet { d.set(mdns, forKey: "mdns") } }
  var autoStart: Bool { didSet { d.set(autoStart, forKey: "autoStart") } }
  var keepRunning: Bool { didSet { d.set(keepRunning, forKey: "keepRunning") } }
  /** Kanalen die uit staan (ON uit) verbergen. Geldt voor alle mixen en blijft bewaard. */
  var hideOff: Bool { didSet { d.set(hideOff, forKey: "hideOff") } }
  var dataDir: String { didSet { d.set(dataDir, forKey: "dataDir") } }
  var remoteAddress: String { didSet { d.set(remoteAddress, forKey: "remoteAddress") } }
  var remotePin: String { didSet { d.set(remotePin, forKey: "remotePin") } }

  static var defaultDataDir: String {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("LV1 Monitor/data").path
  }

  // integer/bool(forKey:) lezen ook tekst ("8080", "YES"), zoals bij opstartargumenten.
  private static func int(_ k: String, _ def: Int) -> Int {
    let d = UserDefaults.standard
    return d.object(forKey: k) == nil ? def : d.integer(forKey: k)
  }
  private static func bool(_ k: String, _ def: Bool) -> Bool {
    let d = UserDefaults.standard
    return d.object(forKey: k) == nil ? def : d.bool(forKey: k)
  }

  init() {
    source = BridgeSource(rawValue: d.string(forKey: "source") ?? "") ?? .local
    lv1Host = d.string(forKey: "lv1Host") ?? "192.168.8.214"
    httpPort = Self.int("httpPort", 8080)
    httpsEnabled = Self.bool("httpsEnabled", true)
    httpsPort = Self.int("httpsPort", 8443)
    pin = d.string(forKey: "pin") ?? ""
    bridgeName = d.string(forKey: "bridgeName") ?? ""
    mdns = Self.bool("mdns", true)
    autoStart = Self.bool("autoStart", true)
    keepRunning = Self.bool("keepRunning", false)
    hideOff = Self.bool("hideOff", false)
    dataDir = d.string(forKey: "dataDir") ?? Self.defaultDataDir
    remoteAddress = d.string(forKey: "remoteAddress") ?? ""
    remotePin = d.string(forKey: "remotePin") ?? ""
  }
}

/** Alles samen: instellingen, lokale bridge, verbinding en Bonjour. */
@MainActor @Observable
final class AppModel {
  static let shared = AppModel()

  let settings = AppSettings()
  let process = BridgeProcess()
  let client = BridgeClient()
  let discovery = Discovery()

  /** Gekozen groep in het hoofdvenster; nil = alle kanalen. */
  var selectedGroup: String?
  var tab: MainTab = .mixer
  var groupDraft: GroupDraft?
  var mixLabelDraft: MixLabelDraft?
  var showEq = false

  func newGroup() { groupDraft = GroupDraft() }
  func editGroup(_ g: GroupState) { groupDraft = GroupDraft(g) }

  func saveGroup(_ d: GroupDraft) {
    let name = d.name.trimmingCharacters(in: .whitespaces)
    guard !name.isEmpty else { return }
    // Volgorde van de console aanhouden, niet die van het aanklikken.
    let members = client.channels.filter { d.members.contains($0.id) }.map(\.ref)
    client.defineGroup(id: d.groupId, name: name, members: members, color: d.color)
    groupDraft = nil
  }

  func deleteGroup(_ g: GroupState) {
    guard confirm("Groep \"\(g.name)\" verwijderen?", "De kanalen zelf blijven staan.", ok: "Verwijder", destructive: true) else { return }
    client.deleteGroup(g.id)
    if selectedGroup == g.id { selectedGroup = nil }
    groupDraft = nil
  }

  func saveMixLabel(_ d: MixLabelDraft) {
    let n = d.name.trimmingCharacters(in: .whitespaces)
    client.setAuxLabel(d.aux, name: .some(n.isEmpty || n == d.consoleName ? nil : n), color: .some(d.color))
    mixLabelDraft = nil
  }
  private var launched = false

  init() {
    process.onExit = { [weak self] failed in
      // Lokale bridge weg: niet blijven proberen (anders praten we met een andere bridge op die poort).
      if failed { self?.client.disconnect() }
    }
  }

  func launch() {
    guard !launched else { return }
    launched = true
    discovery.start()
    switch settings.source {
    case .local: if settings.autoStart { startLocal() }
    case .network: connectRemote()
    }
  }

  // MARK: lokale bridge

  var localConfig: BridgeProcess.Config {
    BridgeProcess.Config(
      lv1Host: settings.lv1Host.trimmingCharacters(in: .whitespaces),
      httpPort: settings.httpPort,
      httpsPort: settings.httpsEnabled ? settings.httpsPort : nil,
      pin: settings.pin,
      name: settings.bridgeName,
      mdns: settings.mdns,
      dataDir: URL(fileURLWithPath: settings.dataDir)
    )
  }

  func startLocal() {
    settings.source = .local
    process.start(localConfig)
    connectLocal()
  }

  func connectLocal() {
    client.pin = settings.pin
    client.connect(to: URL(string: "ws://127.0.0.1:\(settings.httpPort)/ws"))
  }

  func stopLocal() {
    client.disconnect()
    process.stop()
  }

  func restartLocal() {
    client.disconnect()
    process.stop { [weak self] in self?.startLocal() }
  }

  func toggleLocal() {
    if process.isActive { stopLocal() } else { startLocal() }
  }

  // MARK: bridge op het netwerk

  var remoteURL: URL? {
    let a = settings.remoteAddress.trimmingCharacters(in: .whitespaces)
    guard !a.isEmpty else { return nil }
    let hostPort = a.contains(":") ? a : "\(a):8080"
    return URL(string: "ws://\(hostPort)/ws")
  }

  func connectRemote() {
    settings.source = .network
    if process.isActive { process.stop() }
    client.pin = settings.remotePin
    client.connect(to: remoteURL)
  }

  func useSource(_ s: BridgeSource) {
    guard s != settings.source else { return }
    client.disconnect()
    if s == .network {
      connectRemote()
    } else {
      settings.source = .local
      if settings.autoStart { startLocal() }
    }
  }

  /** Pincode ingevoerd in het hoofdvenster: bewaren bij de juiste bron en inloggen. */
  func login(_ pin: String) {
    if settings.source == .local { settings.pin = pin } else { settings.remotePin = pin }
    client.login(pin)
  }

  // MARK: links

  private var httpBase: String? {
    switch settings.source {
    case .local: return "http://127.0.0.1:\(settings.httpPort)"
    case .network:
      guard let u = remoteURL, let h = u.host else { return nil }
      return "http://\(h):\(u.port ?? 8080)"
    }
  }

  func openAdmin() {
    if let b = httpBase, let u = URL(string: b + "/admin") { NSWorkspace.shared.open(u) }
  }

  /** Link voor telefoons: het eerste netwerkadres van de bridge. */
  var monitorLink: String? {
    guard let s = client.bridgeStatus, let ip = s.addresses.first, let port = s.httpPort else { return nil }
    return "http://\(ip):\(port)/"
  }

  func openMonitor() {
    if let l = monitorLink ?? httpBase.map({ $0 + "/" }), let u = URL(string: l) { NSWorkspace.shared.open(u) }
  }

  // MARK: weergave

  func groupColor(_ g: GroupState, at i: Int) -> String {
    g.color ?? Theme.palette[i % Theme.palette.count]
  }

  func channelColor(_ c: ChannelState, fallback: String? = nil) -> String {
    client.channelColors[c.id] ?? fallback ?? Theme.channelDefault(c.type)
  }

  var currentAux: AuxInfo? {
    client.console?.auxes.first { $0.index == client.aux }
  }
}
