import AppKit
import SwiftUI

/** Instellingen (⌘,): hier start en stop je de lokale bridge, of kies je een bridge op het netwerk. */
struct SettingsView: View {
  @Bindable var model: AppModel

  var body: some View {
    TabView {
      BridgeSettings(model: model)
        .tabItem { Label("Bridge", systemImage: "point.3.connected.trianglepath.dotted") }
      GeneralSettings(model: model)
        .tabItem { Label("Algemeen", systemImage: "gearshape") }
    }
    .frame(width: 620)
    .preferredColorScheme(.dark)
  }
}

struct BridgeSettings: View {
  @Bindable var model: AppModel

  var body: some View {
    let source = Binding<BridgeSource>(get: { model.settings.source }, set: { model.useSource($0) })
    Form {
      Section {
        Picker("Waar draait de bridge?", selection: source) {
          Text("Op deze Mac").tag(BridgeSource.local)
          Text("Op het netwerk").tag(BridgeSource.network)
        }
        .pickerStyle(.segmented)
      }
      if model.settings.source == .local {
        LocalBridgeSection(model: model)
      } else {
        NetworkBridgeSection(model: model)
      }
    }
    .formStyle(.grouped)
    .frame(minHeight: 560)
  }
}

struct LocalBridgeSection: View {
  @Bindable var model: AppModel
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    @Bindable var s = model.settings
    let p = model.process
    Section {
      HStack(spacing: 12) {
        LED(color: ledColor)
        VStack(alignment: .leading, spacing: 2) {
          Text(title).fontWeight(.semibold)
          Text(subtitle).font(.caption).foregroundColor(.secondary).lineLimit(2)
        }
        Spacer()
        if p.isActive {
          Button("Stop bridge") { model.stopLocal() }.tint(.red)
        } else {
          Button("Start bridge") { model.startLocal() }.buttonStyle(.borderedProminent).disabled(p.phase == .stopping)
        }
      }
      .padding(.vertical, 4)
    }
    Section {
      TextField("LV1-console (IP-adres)", text: $s.lv1Host)
      TextField("Poort voor de apps (HTTP)", value: $s.httpPort, format: .number.grouping(.never))
      Toggle("HTTPS voor telefoons", isOn: $s.httpsEnabled)
      if s.httpsEnabled {
        TextField("HTTPS-poort", value: $s.httpsPort, format: .number.grouping(.never))
      }
      SecureField("Engineer-pincode", text: $s.pin, prompt: Text("geen"))
      TextField("Naam op het netwerk", text: $s.bridgeName, prompt: Text("LV1 Monitor (\(Host.current().localizedName ?? "Mac"))"))
      HStack {
        Text("Datamap")
        Spacer()
        Text(s.dataDir).font(.caption).foregroundColor(.secondary).lineLimit(1).truncationMode(.middle)
        Button("Kies…") { chooseDataDir() }
        Button { NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: s.dataDir) } label: { Image(systemName: "folder") }
          .help("Toon in Finder")
      }
    } footer: {
      Text("Groepen, shows, profielen en certificaten staan in de datamap. Wijzigingen gelden na een herstart van de bridge.")
        .font(.caption).foregroundColor(.secondary)
    }
    Section {
      Toggle("Start de bridge als de app opent", isOn: $s.autoStart)
      Toggle("Bekendmaken op het netwerk (Bonjour)", isOn: $s.mdns)
      Toggle("Blijf draaien als het venster dicht is", isOn: $s.keepRunning)
    }
    Section {
      HStack {
        Button("Herstart bridge") { model.restartLocal() }.disabled(!p.isActive)
        Spacer()
        Button("Toon log…") { openWindow(id: "log") }
      }
    }
  }

  private var ledColor: Color {
    switch model.process.phase {
    case .running: return model.client.bridgeStatus?.lv1.status == "ready" ? Theme.green : Theme.amber
    case .starting, .stopping: return Theme.amber
    case .failed: return Theme.red
    case .stopped: return Color(hex: "#6b6e74")
    }
  }

  private var title: String {
    switch model.process.phase {
    case .running: return "Lokale bridge draait"
    case .starting: return "Bridge start…"
    case .stopping: return "Bridge stopt…"
    case .failed: return "Bridge gestopt met een fout"
    case .stopped: return "Lokale bridge staat uit"
    }
  }

  private var subtitle: String {
    let p = model.process
    if case let .failed(reason) = p.phase { return reason }
    guard p.isActive else { return "Telefoons en de admin kunnen nu niet verbinden." }
    var parts: [String] = []
    if let t = p.startedAt { parts.append("Sinds " + t.formatted(date: .omitted, time: .shortened)) }
    if let b = model.client.bridgeStatus {
      let lv1 = b.lv1
      parts.append(lv1.status == "ready" ? "LV1 \(lv1.version.map { "\($0.hasPrefix("v") ? $0 : "v" + $0) " } ?? "")op poort \(lv1.port.map(String.init) ?? "?")" : "LV1: \(lv1.status)")
      parts.append("\(b.clients) verbonden")
      parts.append("\(b.auxes.count) mixen open")
    }
    return parts.joined(separator: " · ")
  }

  private func chooseDataDir() {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = true
    panel.prompt = "Kies"
    panel.directoryURL = URL(fileURLWithPath: model.settings.dataDir)
    if panel.runModal() == .OK, let url = panel.url { model.settings.dataDir = url.path }
  }
}

struct NetworkBridgeSection: View {
  @Bindable var model: AppModel

  var body: some View {
    @Bindable var s = model.settings
    let found = model.discovery.found
    Section {
      if found.isEmpty {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text("Zoeken naar bridges op dit netwerk…").foregroundColor(.secondary)
        }
      }
      ForEach(found) { b in
        Button {
          s.remoteAddress = b.address
          model.connectRemote()
        } label: {
          HStack(spacing: 10) {
            LED(color: Theme.green)
            VStack(alignment: .leading, spacing: 2) {
              Text(b.name).fontWeight(.semibold)
              Text([b.address, b.version.map { "versie \($0)" }, b.pin ? "pincode gevraagd" : nil].compactMap { $0 }.joined(separator: " · "))
                .font(.caption).foregroundColor(.secondary)
            }
            Spacer()
            if s.remoteAddress == b.address { Image(systemName: "checkmark").foregroundColor(.accentColor) }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    } header: {
      Text("Gevonden via Bonjour")
    }
    Section {
      TextField("Adres (host:poort)", text: $s.remoteAddress, prompt: Text("192.168.8.40:8080"))
      SecureField("Engineer-pincode", text: $s.remotePin, prompt: Text("als de bridge erom vraagt"))
      HStack {
        Text(status).font(.caption).foregroundColor(.secondary)
        Spacer()
        Button("Verbind") { model.connectRemote() }.buttonStyle(.borderedProminent).disabled(model.remoteURL == nil)
      }
    } footer: {
      Text("De lokale bridge blijft uit zolang je met een andere bridge verbonden bent.")
        .font(.caption).foregroundColor(.secondary)
    }
  }

  private var status: String {
    switch model.client.conn {
    case .open: return model.client.isEngineer ? "Verbonden als engineer" : "Verbonden, pincode nodig"
    case .connecting: return "Verbinden…"
    case .closed: return "Geen verbinding, opnieuw proberen…"
    case .idle: return "Niet verbonden"
    }
  }
}

struct GeneralSettings: View {
  @Bindable var model: AppModel

  var body: some View {
    Form {
      Section {
        LabeledContent("Monitor-app voor telefoons") {
          if let link = model.monitorLink {
            HStack {
              Text(link).textSelection(.enabled)
              Button { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(link, forType: .string) } label: {
                Image(systemName: "doc.on.doc")
              }
              .help("Kopieer")
            }
          } else {
            Text("–").foregroundColor(.secondary)
          }
        }
        HStack {
          Button("Open admin in de browser") { model.openAdmin() }
          Button("Open monitor-app") { model.openMonitor() }
        }
      } footer: {
        Text("Alles van de admin zit ook in deze app (tabbladen Shows, Profielen, Telefoons, Bridge). De admin in de browser blijft werken, bijvoorbeeld op een iPad.")
          .font(.caption).foregroundColor(.secondary)
      }
      Section {
        LabeledContent("Versie", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev")
        if let b = model.client.bridgeStatus { LabeledContent("Bridge", value: "\(b.name) · \(b.version)") }
        if let v = model.client.console?.version { LabeledContent("Console", value: "eMotion LV1 \(v)") }
      }
    }
    .formStyle(.grouped)
    .frame(minHeight: 300)
  }
}

/** Live log van de bridge: van het lokale proces, of via de verbinding bij een bridge op het netwerk. */
struct LogView: View {
  @Bindable var model: AppModel

  var body: some View {
    let lines = model.settings.source == .local
      ? model.process.lines
      : model.client.logs.map { Date(timeIntervalSince1970: $0.time / 1000).formatted(date: .omitted, time: .standard) + " " + $0.line }
    VStack(spacing: 0) {
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 1) {
            ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
              Text(line)
                .font(.system(size: 11, design: .monospaced))
                .foregroundColor(color(line))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .id(i)
            }
          }
          .padding(10)
        }
        .onChange(of: lines.count) { _, n in if n > 0 { proxy.scrollTo(n - 1, anchor: .bottom) } }
        .onAppear { if !lines.isEmpty { proxy.scrollTo(lines.count - 1, anchor: .bottom) } }
      }
      Divider()
      HStack {
        Text("\(lines.count) regels").font(.caption).foregroundColor(.secondary)
        Spacer()
        Button("Kopieer alles") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(lines.joined(separator: "\n"), forType: .string)
        }
        if model.settings.source == .local { Button("Wis") { model.process.clearLog() } }
      }
      .padding(8)
    }
    .frame(minWidth: 560, minHeight: 300)
    .background(Color(hex: "#151619"))
    .preferredColorScheme(.dark)
  }

  private func color(_ line: String) -> Color {
    let l = line.lowercased()
    if l.contains("fout") || l.contains("mislukt") || l.contains("error") || l.contains("in gebruik") { return Theme.red }
    if l.contains("let op") || l.contains("herverbind") || l.contains("reconnect") { return Theme.amber }
    return Color(hex: "#c9cbcf")
  }
}
