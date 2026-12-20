import Foundation
import Network
import Observation

/** Bridges op het netwerk vinden via Bonjour (`_lv1monitor._tcp`, zie src/bridge/mdns.ts). */
@MainActor @Observable
final class Discovery {
  struct Found: Identifiable, Equatable {
    var name: String
    var host: String
    var port: Int
    var version: String?
    var pin: Bool
    var id: String { name }
    var address: String { "\(host):\(port)" }
  }

  private(set) var found: [Found] = []
  private var browser: NWBrowser?
  private var resolving: [String: NWConnection] = [:]

  func start() {
    guard browser == nil else { return }
    let params = NWParameters()
    params.includePeerToPeer = false
    let b = NWBrowser(for: .bonjourWithTXTRecord(type: "_lv1monitor._tcp", domain: "local."), using: params)
    b.browseResultsChangedHandler = { [weak self] results, _ in
      Task { @MainActor in self?.update(results) }
    }
    b.start(queue: .main)
    browser = b
  }

  private func update(_ results: Set<NWBrowser.Result>) {
    var names = Set<String>()
    for r in results {
      guard case let .service(name, _, _, _) = r.endpoint else { continue }
      names.insert(name)
      var txt: [String: String] = [:]
      if case let .bonjour(record) = r.metadata { txt = record.dictionary }
      resolve(name: name, endpoint: r.endpoint, txt: txt)
    }
    found.removeAll { !names.contains($0.name) }
  }

  /** Bonjour-naam → IPv4-adres en poort, door kort te verbinden. */
  private func resolve(name: String, endpoint: NWEndpoint, txt: [String: String]) {
    guard resolving[name] == nil else { return }
    let params = NWParameters.tcp
    if let ip = params.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options { ip.version = .v4 }
    let c = NWConnection(to: endpoint, using: params)
    resolving[name] = c
    c.stateUpdateHandler = { [weak self] state in
      Task { @MainActor in
        guard let self else { return }
        switch state {
        case .ready:
          if case let .hostPort(host, port) = c.currentPath?.remoteEndpoint {
            var h = "\(host)"
            if let pct = h.firstIndex(of: "%") { h = String(h[..<pct]) }
            let item = Found(name: name, host: h, port: Int(port.rawValue), version: txt["v"], pin: txt["pin"] == "1")
            if let i = self.found.firstIndex(where: { $0.name == name }) { self.found[i] = item } else { self.found.append(item) }
            self.found.sort { $0.name < $1.name }
          }
          c.cancel()
        case .failed, .cancelled:
          self.resolving[name] = nil
        default:
          break
        }
      }
    }
    c.start(queue: .main)
  }
}
