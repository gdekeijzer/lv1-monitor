import AppKit
import Foundation
import Observation

/**
 * WebSocket-verbinding met een bridge, als engineer (zelfde rol als de admin op /admin).
 * Spiegelt web/src/store.ts: inloggen met pincode, één aux tegelijk tonen, de laatste
 * vier mixen warm houden, en bewegingen samenvoegen tot hooguit ~30 berichten/s.
 */
@MainActor @Observable
final class BridgeClient {
  enum Conn: Equatable { case idle, connecting, open, closed }

  private(set) var conn: Conn = .idle
  private(set) var url: URL?
  private(set) var console: ConsoleInfo?
  private(set) var role = "musician"
  private(set) var pinRequired = false
  private(set) var aux: Int?
  private(set) var auxStatus: String?
  private(set) var channels: [ChannelState] = []
  private(set) var master = MasterState()
  private(set) var groups: [GroupState] = []
  /** DIM aan op de gekozen mix (master 20 dB zachter, bewaard in de bridge). */
  private(set) var dim = false
  /** Open verzoeken van muzikanten. */
  private(set) var requests: [EngineerRequest] = []
  private(set) var eq: [Int: EqBand] = [:]
  private(set) var devices: [DeviceInfo] = []
  private(set) var shows: [ShowInfo] = []
  private(set) var activeShow: String?
  private(set) var showDirty = false
  private(set) var profiles: [ProfileInfo] = []
  private(set) var channelColors: [String: String] = [:]
  private(set) var bridgeStatus: BridgeStatus?
  private(set) var logs: [LogEntry] = []
  private(set) var pinRejected = false
  var error: String?
  var notice: String?

  /** Pincode om mee in te loggen (gezet door AppModel). */
  var pin = ""

  private static let warmAuxes = 4
  private static let sendInterval = 0.033
  private let session = URLSession(configuration: .default)
  private var task: URLSessionWebSocketTask?
  private var generation = 0
  private var retry = 0
  private var subscribed = false
  private(set) var warm: [Int] = []
  private struct Pending { var msg: [String: Any]; var last: Date; var scheduled: Bool }
  private var pending: [String: Pending] = [:]

  var isEngineer: Bool { role == "engineer" }

  // MARK: verbinden

  func connect(to url: URL?) {
    if url == self.url, conn == .open || conn == .connecting { return }
    disconnect()
    self.url = url
    if url != nil { open() }
  }

  func disconnect() {
    generation += 1
    task?.cancel(with: .goingAway, reason: nil)
    task = nil
    url = nil
    conn = .idle
    console = nil
    bridgeStatus = nil
    logs = []
    devices = []
    shows = []
    profiles = []
    subscribed = false
    warm = []
    pending = [:]
    clearMix()
  }

  private func open() {
    guard let url else { return }
    generation += 1
    let gen = generation
    conn = .connecting
    subscribed = false
    let t = session.webSocketTask(with: url)
    task = t
    t.resume()
    receive(t, gen)
  }

  private func receive(_ t: URLSessionWebSocketTask, _ gen: Int) {
    t.receive { [weak self] result in
      Task { @MainActor in
        guard let self, gen == self.generation else { return }
        switch result {
        case .failure:
          self.lost(gen)
        case .success(let message):
          switch message {
          case .string(let s): self.handle(Data(s.utf8))
          case .data(let d): self.handle(d)
          @unknown default: break
          }
          self.receive(t, gen)
        }
      }
    }
  }

  private func lost(_ gen: Int) {
    guard gen == generation else { return }
    task?.cancel()
    task = nil
    conn = .closed
    let delay = min(3.0, 0.5 * pow(2, Double(retry)))
    retry += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      MainActor.assumeIsolated {
        guard let self, gen == self.generation, self.url != nil else { return }
        self.open()
      }
    }
  }

  // MARK: ontvangen

  private func decode<T: Decodable>(_ type: T.Type, _ data: Data) -> T? {
    try? JSONDecoder().decode(type, from: data)
  }

  private func handle(_ data: Data) {
    guard let env = decode(Envelope.self, data) else { return }
    switch env.type {
    case "hello":
      guard let m = decode(HelloMsg.self, data) else { return }
      conn = .open
      retry = 0
      console = m.console
      pinRequired = m.pinRequired ?? false
      role = m.role ?? (pinRequired ? "musician" : "engineer")
      pinRejected = false
      if pinRequired, !pin.isEmpty, role != "engineer" { raw(["type": "login", "pin": pin, "req": "autologin"]) }
      if role == "engineer" { engineerReady() }
    case "role":
      guard let m = decode(RoleMsg.self, data) else { return }
      role = m.role
      if role == "engineer" { pinRejected = false; engineerReady() }
    case "labels":
      guard let m = decode(LabelsMsg.self, data) else { return }
      channelColors = m.channels.compactMapValues { $0.color }
    case "bridgeStatus":
      bridgeStatus = decode(BridgeStatusMsg.self, data)?.status
    case "logs":
      logs = decode(LogsMsg.self, data)?.entries ?? []
    case "log":
      if let e = decode(LogMsg.self, data)?.entry {
        logs.append(e)
        if logs.count > 1000 { logs.removeFirst(logs.count - 1000) }
      }
    case "console":
      guard let m = decode(ConsoleMsg.self, data) else { return }
      console = m.console
      if aux == nil, subscribed { selectAux(defaultAux()) }
    case "state":
      guard let m = decode(StateMsg.self, data), m.aux == aux else { return }
      auxStatus = m.status
      groups = m.groups
      dim = m.dim ?? false
      if let s = m.snapshot {
        channels = s.channels.filter { $0.type <= 2 }
        master = MasterState(gain: s.master.db, muted: s.master.muted)
        var bands: [Int: EqBand] = [:]
        for (k, v) in decode(StateEqMsg.self, data)?.snapshot?.eq ?? [:] { if let i = Int(k) { bands[i] = v } }
        eq = bands
      }
    case "status":
      if let m = decode(StatusMsg.self, data), m.aux == aux { auxStatus = m.status }
    case "dim":
      if let m = decode(DimMsg.self, data), m.aux == aux { dim = m.on }
    case "request":
      guard let r = decode(RequestMsg.self, data)?.request, !requests.contains(where: { $0.id == r.id }) else { return }
      requests.append(r)
      if requests.count > 20 { requests.removeFirst(requests.count - 20) }
      // Op de achtergrond: het Dock-icoon één keer laten springen.
      if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
    case "requestAck":
      if let id = decode(RequestAckMsg.self, data)?.id { requests.removeAll { $0.id == id } }
    case "send":
      guard let m = decode(SendMsg.self, data), m.aux == aux else { return }
      if let i = channels.firstIndex(where: { $0.id == m.channel.id }) { channels[i] = m.channel }
    case "channels":
      if let m = decode(ChannelsMsg.self, data), m.aux == aux { channels = m.channels.filter { $0.type <= 2 } }
    case "master":
      if let m = decode(MasterMsg.self, data), m.aux == aux { master = MasterState(gain: m.gain, muted: m.muted) }
    case "groups":
      if let m = decode(GroupsMsg.self, data), m.aux == aux { groups = m.groups }
    case "group":
      guard let m = decode(GroupMsg.self, data), m.aux == aux else { return }
      if let i = groups.firstIndex(where: { $0.id == m.id }) { groups[i].position = m.position }
    case "eq":
      if let m = decode(EqMsg.self, data), m.aux == aux { eq[m.band] = m.values }
    case "devices":
      devices = decode(DevicesMsg.self, data)?.devices ?? []
    case "shows":
      if let m = decode(ShowsMsg.self, data) {
        shows = m.shows
        activeShow = m.active
        showDirty = m.dirty
      }
    case "profiles":
      profiles = decode(ProfilesMsg.self, data)?.profiles ?? []
    case "notice":
      notice = decode(TextMsg.self, data)?.message
      clearLater(\.notice, notice, after: 5)
    case "error":
      if env.req?.value == "autologin" || env.req?.value == "login" {
        pinRejected = true
        return
      }
      error = decode(TextMsg.self, data)?.message
      clearLater(\.error, error, after: 4)
    default:
      break
    }
  }

  /** Melding na een tijdje weghalen, tenzij er intussen een nieuwe staat. */
  private func clearLater(_ key: ReferenceWritableKeyPath<BridgeClient, String?>, _ value: String?, after: Double) {
    DispatchQueue.main.asyncAfter(deadline: .now() + after) { [weak self] in
      MainActor.assumeIsolated {
        guard let self, self[keyPath: key] == value else { return }
        self[keyPath: key] = nil
      }
    }
  }

  private func engineerReady() {
    if !subscribed {
      subscribed = true
      if let aux { raw(["type": "subscribe", "aux": aux]) } else { selectAux(defaultAux()) }
    }
    raw(["type": "watchBridge"])
    raw(["type": "listDevices"])
    raw(["type": "listShows"])
    raw(["type": "listProfiles"])
  }

  private func defaultAux() -> Int? {
    guard let auxes = console?.auxes, !auxes.isEmpty else { return nil }
    let saved = UserDefaults.standard.object(forKey: "aux") as? Int
    if let saved, auxes.contains(where: { $0.index == saved }) { return saved }
    return auxes[0].index
  }

  private func clearMix() {
    aux = nil
    auxStatus = nil
    channels = []
    master = MasterState()
    groups = []
    eq = [:]
    dim = false
  }

  // MARK: acties

  func login(_ pin: String) {
    self.pin = pin
    pinRejected = false
    raw(["type": "login", "pin": pin, "req": "login"])
  }

  /** Mix kiezen. De vorige blijft warm (open bij de LV1), tot vier stuks. */
  func selectAux(_ next: Int?) {
    guard next != aux else { return }
    if let prev = aux {
      warm = warm.filter { $0 != prev } + [prev]
      while warm.count > Self.warmAuxes { raw(["type": "unsubscribe", "aux": warm.removeFirst()]) }
    }
    if let next { warm = warm.filter { $0 != next } }
    clearMix()
    aux = next
    if let next {
      UserDefaults.standard.set(next, forKey: "aux")
      if subscribed { raw(["type": "subscribe", "aux": next]) }
    }
  }

  func stepAux(_ delta: Int) {
    guard let auxes = console?.auxes, !auxes.isEmpty else { return }
    let i = auxes.firstIndex(where: { $0.index == aux }) ?? 0
    selectAux(auxes[(i + delta + auxes.count) % auxes.count].index)
  }

  private func patch(_ ref: ChannelRef, _ change: (inout ChannelState) -> Void) {
    if let i = channels.firstIndex(where: { $0.id == ref.key }) { change(&channels[i]) }
  }

  private func chJSON(_ ref: ChannelRef) -> [String: Any] { ["type": ref.type, "index": ref.index] }

  func setGain(_ ref: ChannelRef, _ db: Double, final: Bool) {
    guard let aux else { return }
    patch(ref) { $0.gain = db }
    let key = "gain:\(ref.key)"
    coalesced(key, ["type": "setSend", "aux": aux, "ch": chJSON(ref), "gain": db])
    if final { flush(key) }
  }

  func setOn(_ ref: ChannelRef, _ on: Bool) {
    guard let aux else { return }
    patch(ref) { $0.on = on }
    raw(["type": "setSend", "aux": aux, "ch": chJSON(ref), "on": on])
  }

  func setPan(_ ref: ChannelRef, _ pan: Double, final: Bool) {
    guard let aux else { return }
    patch(ref) { $0.pan = pan }
    let key = "pan:\(ref.key)"
    coalesced(key, ["type": "setSend", "aux": aux, "ch": chJSON(ref), "pan": pan])
    if final { flush(key) }
  }

  func setMaster(_ db: Double, final: Bool) {
    guard let aux else { return }
    master.gain = db
    dim = false // schuiven aan de master beëindigt DIM (de bridge meldt het ook)
    coalesced("master", ["type": "setMaster", "aux": aux, "gain": db])
    if final { flush("master") }
  }

  func setMute(_ muted: Bool) {
    guard let aux else { return }
    master.muted = muted
    raw(["type": "setMaster", "aux": aux, "muted": muted])
  }

  /** DIM: master 20 dB zachter; uit zet de stand van ervoor terug. */
  func setDim(_ on: Bool) {
    guard let aux else { return }
    dim = on
    raw(["type": "setDim", "aux": aux, "on": on])
  }

  /** Hele groep uit, of weer aan (alleen de kanalen die eerst aan stonden). */
  func setGroupOn(_ id: String, _ on: Bool) {
    guard let aux else { return }
    if let i = groups.firstIndex(where: { $0.id == id }) { groups[i].off = !on }
    raw(["type": "setGroupOn", "aux": aux, "id": id, "on": on])
  }

  func ackRequest(_ id: String) {
    requests.removeAll { $0.id == id }
    raw(["type": "ackRequest", "id": id])
  }

  /** Groepspositie in dB; bij loslaten `final`, dan sluit de bridge het gebaar af. */
  func setGroup(_ id: String, _ value: Double, final: Bool) {
    guard let aux else { return }
    if let i = groups.firstIndex(where: { $0.id == id }) { groups[i].position = value }
    let key = "group:\(id)"
    coalesced(key, ["type": "setGroup", "aux": aux, "id": id, "value": value])
    if final {
      flush(key)
      raw(["type": "endGroup", "aux": aux, "id": id])
    }
  }

  func setEq(band: Int, freq: Double? = nil, gain: Double? = nil, final: Bool) {
    guard let aux else { return }
    var b = eq[band] ?? EqBand()
    var msg: [String: Any] = ["type": "setEq", "aux": aux, "band": band]
    var key = "eq:\(band):"
    if let freq { b.freq = freq; msg["freq"] = freq; key += "freq" }
    if let gain { b.gain = gain; msg["gain"] = gain; key += "gain" }
    eq[band] = b
    coalesced(key, msg)
    if final { flush(key) }
  }

  // MARK: admin

  private func refJSON(_ refs: [ChannelRef]) -> [[String: Any]] { refs.map { chJSON($0) } }
  private func orNull(_ v: Any?) -> Any { v ?? NSNull() }

  func defineGroup(id: String?, name: String, members: [ChannelRef], color: String?) {
    guard let aux else { return }
    var g: [String: Any] = ["name": name, "members": refJSON(members)]
    if let id { g["id"] = id }
    if let color { g["color"] = color }
    raw(["type": "defineGroup", "aux": aux, "group": g])
  }

  func deleteGroup(_ id: String) {
    guard let aux else { return }
    raw(["type": "deleteGroup", "aux": aux, "id": id])
  }

  func moveGroup(_ id: String, by delta: Int) {
    guard let aux, let i = groups.firstIndex(where: { $0.id == id }) else { return }
    let j = i + delta
    guard j >= 0, j < groups.count else { return }
    var ids = groups.map(\.id)
    ids.swapAt(i, j)
    groups.swapAt(i, j)
    raw(["type": "reorderGroups", "aux": aux, "ids": ids])
  }

  func copyGroup(_ id: String, to target: Int) {
    guard let aux else { return }
    raw(["type": "copyGroup", "aux": aux, "id": id, "toAux": target])
  }

  /** nil = terug naar de naam/kleur van de console. */
  func setAuxLabel(_ index: Int, name: String??, color: String??) {
    var msg: [String: Any] = ["type": "setAuxLabel", "aux": index]
    if let name { msg["name"] = orNull(name) }
    if let color { msg["color"] = orNull(color) }
    raw(msg)
  }

  func setChannelColor(_ ref: ChannelRef, _ color: String?) {
    if let color { channelColors[ref.key] = color } else { channelColors[ref.key] = nil }
    raw(["type": "setChannelColor", "ch": chJSON(ref), "color": orNull(color)])
  }

  func saveShow(id: String? = nil, name: String? = nil) {
    var msg: [String: Any] = ["type": "saveShow"]
    if let id { msg["id"] = id }
    if let name { msg["name"] = name }
    raw(msg)
  }
  func loadShow(_ id: String) { raw(["type": "loadShow", "id": id]) }
  func deleteShow(_ id: String) { raw(["type": "deleteShow", "id": id]) }

  func saveProfile(name: String) {
    guard let aux else { return }
    raw(["type": "saveProfile", "aux": aux, "name": name])
  }
  func applyProfile(_ id: String) {
    guard let aux else { return }
    raw(["type": "applyProfile", "aux": aux, "id": id])
  }
  func deleteProfile(_ id: String) { raw(["type": "deleteProfile", "id": id]) }

  func renameDevice(_ id: String, _ name: String) { raw(["type": "setDevice", "device": id, "name": name]) }
  func assignDevice(_ id: String, aux: Int?) { raw(["type": "setDevice", "device": id, "aux": orNull(aux)]) }
  func forgetDevice(_ id: String) { raw(["type": "forgetDevice", "device": id]) }

  // MARK: versturen

  private func raw(_ msg: [String: Any]) {
    guard let task, let data = try? JSONSerialization.data(withJSONObject: msg),
          let text = String(data: data, encoding: .utf8) else { return }
    task.send(.string(text)) { _ in }
  }

  /** Eerste direct, daarna hoogstens elke 33 ms de laatste waarde per sleutel. */
  private func coalesced(_ key: String, _ msg: [String: Any]) {
    let now = Date()
    if var p = pending[key], p.scheduled {
      p.msg = msg
      pending[key] = p
      return
    }
    let last = pending[key]?.last ?? .distantPast
    let wait = last.addingTimeInterval(Self.sendInterval).timeIntervalSince(now)
    if wait <= 0 {
      raw(msg)
      pending[key] = Pending(msg: msg, last: now, scheduled: false)
      return
    }
    pending[key] = Pending(msg: msg, last: last, scheduled: true)
    DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in
      MainActor.assumeIsolated { self?.fire(key) }
    }
  }

  private func fire(_ key: String) {
    guard var p = pending[key], p.scheduled else { return }
    p.scheduled = false
    p.last = Date()
    pending[key] = p
    raw(p.msg)
  }

  private func flush(_ key: String) {
    if pending[key]?.scheduled == true { fire(key) }
  }
}
