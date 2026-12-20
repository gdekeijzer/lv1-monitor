import Foundation
import SwiftUI

// Berichten en types van de bridge (zie src/bridge/api.ts). Alleen wat de Mac-app gebruikt.

struct ChannelRef: Codable, Hashable {
  var type: Int
  var index: Int
  var key: String { "\(type):\(index)" }
}

struct ChannelState: Codable, Identifiable, Equatable {
  var type: Int
  var index: Int
  var name: String
  var gain: Double
  var on: Bool
  var pan: Double
  var id: String { "\(type):\(index)" }
  var ref: ChannelRef { ChannelRef(type: type, index: index) }
}

struct AuxInfo: Codable, Identifiable, Equatable {
  var index: Int
  var name: String
  var consoleName: String?
  var color: String?
  var id: Int { index }
}

struct ConsoleInfo: Codable, Equatable {
  var status: String
  var version: String?
  var scene: String?
  var auxes: [AuxInfo]
}

struct GroupState: Codable, Identifiable, Equatable {
  var id: String
  var name: String
  var members: [ChannelRef]
  var color: String?
  var position: Double
  /** Groep staat uit (groep-ON); de bridge onthoudt welke kanalen aan stonden. */
  var off: Bool?
}

/** Verzoek van een muzikant aan de engineer ("meer gitaar, graag"). */
struct EngineerRequest: Codable, Identifiable, Equatable {
  var id: String
  var device: String
  var deviceName: String
  var aux: Int?
  var auxName: String?
  var text: String
  var at: Double
}

struct MasterState: Equatable {
  var gain: Double?
  var muted: Bool?
}

struct AuxHealth: Codable, Equatable {
  var aux: Int
  var status: String
  var port: Int?
  var users: Int
  var reconnects: Int
  var openForSec: Double
}

struct Lv1Info: Codable, Equatable {
  var host: String
  var port: Int?
  var status: String
  var version: String?
  var scene: String?
}

struct BridgeStatus: Codable, Equatable {
  var name: String
  var version: String
  var uptimeSec: Double
  var httpPort: Int?
  var httpsPort: Int?
  var pinRequired: Bool
  var clients: Int
  var addresses: [String]
  var lv1: Lv1Info
  var auxes: [AuxHealth]
}

struct LogEntry: Codable, Identifiable, Equatable {
  var seq: Int
  var time: Double
  var level: String
  var line: String
  var id: Int { seq }
}

// MARK: - Inkomende berichten

/** `req` mag een tekst of een getal zijn. */
struct ReqValue: Decodable {
  var value: String
  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let s = try? c.decode(String.self) { value = s } else { value = String(try c.decode(Double.self)) }
  }
}

struct Envelope: Decodable {
  var type: String
  var aux: Int?
  var req: ReqValue?
}

struct HelloMsg: Decodable { var console: ConsoleInfo; var role: String?; var pinRequired: Bool? }
struct RoleMsg: Decodable { var role: String }
struct LabelColor: Decodable { var color: String? }
struct LabelsMsg: Decodable { var channels: [String: LabelColor] }
struct BridgeStatusMsg: Decodable { var status: BridgeStatus }
struct LogsMsg: Decodable { var entries: [LogEntry] }
struct LogMsg: Decodable { var entry: LogEntry }
struct ConsoleMsg: Decodable { var console: ConsoleInfo }
struct SnapMaster: Decodable { var db: Double?; var muted: Bool? }
struct SnapshotMsg: Decodable { var sceneName: String?; var master: SnapMaster; var channels: [ChannelState] }
struct StateMsg: Decodable { var aux: Int; var status: String; var snapshot: SnapshotMsg?; var groups: [GroupState]; var dim: Bool? }
struct DimMsg: Decodable { var aux: Int; var on: Bool }
struct RequestMsg: Decodable { var request: EngineerRequest }
struct RequestAckMsg: Decodable { var id: String }
struct StatusMsg: Decodable { var aux: Int; var status: String }
struct SendMsg: Decodable { var aux: Int; var channel: ChannelState }
struct ChannelsMsg: Decodable { var aux: Int; var channels: [ChannelState] }
struct MasterMsg: Decodable { var aux: Int; var gain: Double?; var muted: Bool? }
struct GroupsMsg: Decodable { var aux: Int; var groups: [GroupState] }
struct GroupMsg: Decodable { var aux: Int; var id: String; var position: Double }
struct TextMsg: Decodable { var message: String }

// MARK: - Fadercurve (gelijk aan web/src/fader.tsx)

enum FaderLaw {
  /** stand 0–1 → dB. 0,75 = 0 dB, bovenaan +10, onderaan −∞. */
  static let law: [(Double, Double)] = [(0, -144), (0.05, -60), (0.25, -30), (0.5, -10), (0.75, 0), (1, 10)]

  static func db(_ p: Double) -> Double {
    if p <= 0 { return -144 }
    if p >= 1 { return 10 }
    for i in 1..<law.count where p <= law[i].0 {
      let (p0, d0) = law[i - 1], (p1, d1) = law[i]
      let v = d0 + (d1 - d0) * (p - p0) / (p1 - p0)
      return (v * 10).rounded() / 10
    }
    return 10
  }

  static func pos(_ db: Double) -> Double {
    if db <= -144 { return 0 }
    if db >= 10 { return 1 }
    for i in 1..<law.count where db <= law[i].1 {
      let (p0, d0) = law[i - 1], (p1, d1) = law[i]
      return p0 + (p1 - p0) * (db - d0) / (d1 - d0)
    }
    return 1
  }

  static func format(_ db: Double?) -> String {
    guard let db else { return "–" }
    if db <= -144 { return "−∞" }
    let r = (db * 10).rounded() / 10
    return (r > 0 ? "+" : r < 0 ? "−" : "") + String(format: "%.1f", abs(r))
  }

  /** Groepspositie: offset in dB, met ± bij 0. */
  static func offset(_ db: Double) -> String {
    let r = (db * 10).rounded() / 10
    if r <= -144 { return "−∞" }
    return (r > 0 ? "+" : r < 0 ? "−" : "±") + String(format: "%.1f", abs(r))
  }
}

// MARK: - Kleuren

enum Theme {
  static let window = Color(hex: "#1c1d20")
  static let panel = Color(hex: "#222327")
  static let strip = Color(hex: "#2a2c30")
  static let bar = Color(hex: "#26272b")
  static let text = Color(hex: "#e8e9eb")
  static let dim = Color(hex: "#a3a6ac")
  static let faint = Color(hex: "#8d9097")
  static let lcdBack = Color(hex: "#1a1206")
  static let lcd = Color(hex: "#ffb347")
  static let green = Color(hex: "#3dd68c")
  static let red = Color(hex: "#ff6369")
  static let amber = Color(hex: "#ffb347")
  static let keyOff = Color(hex: "#34363b")
  static let palette = ["#ff6369", "#bf7af0", "#ffa057", "#70b8ff", "#3dd68c", "#ffe629", "#f78fb3", "#7ce0e6"]

  /** Standaardkleur per kanaalsoort: ingang, LV1-groepsbus, FX-return. */
  static func channelDefault(_ type: Int) -> String {
    switch type {
    case 1: return "#ffe08a"
    case 2: return "#8fe3c0"
    default: return "#d0d3d8"
    }
  }
}

extension Color {
  init(hex: String) {
    var s = hex.trimmingCharacters(in: .whitespaces)
    if s.hasPrefix("#") { s.removeFirst() }
    let v = UInt64(s, radix: 16) ?? 0x888888
    self.init(
      red: Double((v >> 16) & 0xff) / 255,
      green: Double((v >> 8) & 0xff) / 255,
      blue: Double(v & 0xff) / 255
    )
  }
}

/** Zwarte of witte tekst op een gekleurde achtergrond. */
func inkOn(_ hex: String) -> Color {
  var s = hex
  if s.hasPrefix("#") { s.removeFirst() }
  let v = UInt64(s, radix: 16) ?? 0x888888
  let r = Double((v >> 16) & 0xff) / 255, g = Double((v >> 8) & 0xff) / 255, b = Double(v & 0xff) / 255
  let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 0.45 ? Color(hex: "#111111") : .white
}

// MARK: - Admin (EQ, shows, profielen, telefoons)

struct EqBand: Codable, Equatable {
  var freq: Double?
  var gain: Double?
  var q: Double?
  var on: Bool?
}

struct DeviceInfo: Codable, Identifiable, Equatable {
  var id: String
  var name: String
  var aux: Int?
  var lastSeen: Double
  var online: Bool
}

struct ShowInfo: Codable, Identifiable, Equatable {
  var id: String
  var name: String
  var updated: Double
  var groups: Int
  var devices: Int
}

struct ProfileInfo: Codable, Identifiable, Equatable {
  var id: String
  var name: String
  var updated: Double
  var fromAux: Int
  var groups: Int
  var channelsOn: Int
}

struct EqMsg: Decodable { var aux: Int; var band: Int; var values: EqBand }
struct DevicesMsg: Decodable { var devices: [DeviceInfo] }
struct ShowsMsg: Decodable { var shows: [ShowInfo]; var active: String?; var dirty: Bool }
struct ProfilesMsg: Decodable { var profiles: [ProfileInfo] }
struct SnapshotEq: Decodable { var eq: [String: EqBand]? }
struct StateEqMsg: Decodable { var snapshot: SnapshotEq? }

/** "3 min geleden" enz. */
func ago(_ ms: Double) -> String {
  let min = Int(((Date().timeIntervalSince1970 * 1000 - ms) / 60000).rounded())
  if min < 1 { return "zojuist" }
  if min < 60 { return "\(min) min geleden" }
  let h = Int((Double(min) / 60).rounded())
  return h < 48 ? "\(h) uur geleden" : "\(Int((Double(h) / 24).rounded())) dagen geleden"
}

func fmtHz(_ hz: Double) -> String {
  hz >= 1000 ? String(format: hz >= 10000 ? "%.0f kHz" : "%.1f kHz", hz / 1000) : String(format: "%.0f Hz", hz)
}

/** Naam van een kanaalsoort. */
func typeName(_ type: Int) -> String {
  switch type {
  case 1: return "Groepsbussen"
  case 2: return "FX-returns"
  default: return "Ingangen"
  }
}

/** Kleurnamen bij Theme.palette (voor menu's). */
let paletteNames = ["Rood", "Paars", "Oranje", "Blauw", "Groen", "Geel", "Roze", "Cyaan"]
