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
        .tabItem { Label("General", systemImage: "gearshape") }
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
        Picker("Where does the bridge run?", selection: source) {
          Text("On this Mac").tag(BridgeSource.local)
          Text("On the network").tag(BridgeSource.network)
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
      TextField("LV1 console (IP address)", text: $s.lv1Host)
      TextField("Port for the apps (HTTP)", value: $s.httpPort, format: .number.grouping(.never))
      Toggle("HTTPS for phones", isOn: $s.httpsEnabled)
      if s.httpsEnabled {
        TextField("HTTPS port", value: $s.httpsPort, format: .number.grouping(.never))
      }
      SecureField("Engineer PIN", text: $s.pin, prompt: Text("none"))
      TextField("Name on the network", text: $s.bridgeName, prompt: Text("LV1 Monitor (\(Host.current().localizedName ?? "Mac"))"))
      HStack {
        Text("Data folder")
        Spacer()
        Text(s.dataDir).font(.caption).foregroundColor(.secondary).lineLimit(1).truncationMode(.middle)
        Button("Choose…") { chooseDataDir() }
        Button { NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: s.dataDir) } label: { Image(systemName: "folder") }
          .help("Show in Finder")
      }
    } footer: {
      Text("Groups, shows, profiles and certificates are stored in the data folder. Changes take effect after restarting the bridge.")
        .font(.caption).foregroundColor(.secondary)
    }
    Section {
      Toggle("Start the bridge when the app opens", isOn: $s.autoStart)
      Toggle("Announce on the network (Bonjour)", isOn: $s.mdns)
      Toggle("Keep running when the window is closed", isOn: $s.keepRunning)
    }
    Section {
      HStack {
        Button("Restart Bridge") { model.restartLocal() }.disabled(!p.isActive)
        Spacer()
        Button("Show Log…") { openWindow(id: "log") }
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
    case .running: return "Local bridge is running"
    case .starting: return "Bridge starting…"
    case .stopping: return "Bridge stopping…"
    case .failed: return "Bridge stopped with an error"
    case .stopped: return "Local bridge is off"
    }
  }

  private var subtitle: String {
    let p = model.process
    if case let .failed(reason) = p.phase { return reason }
    guard p.isActive else { return "Phones and the admin can't connect right now." }
    var parts: [String] = []
    if let t = p.startedAt { parts.append("Since " + t.formatted(date: .omitted, time: .shortened)) }
    if let b = model.client.bridgeStatus {
      let lv1 = b.lv1
      parts.append(lv1.status == "ready" ? "LV1 \(lv1.version.map { "\($0.hasPrefix("v") ? $0 : "v" + $0) " } ?? "")on port \(lv1.port.map(String.init) ?? "?")" : "LV1: \(lv1.status)")
      parts.append("\(b.clients) connected")
      parts.append("\(b.auxes.count) \(b.auxes.count == 1 ? "mix" : "mixes") open")
    }
    return parts.joined(separator: " · ")
  }

  private func chooseDataDir() {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = true
    panel.prompt = "Choose"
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
          Text("Looking for bridges on this network…").foregroundColor(.secondary)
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
              Text([b.address, b.version.map { "version \($0)" }, b.pin ? "PIN required" : nil].compactMap { $0 }.joined(separator: " · "))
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
      Text("Found via Bonjour")
    }
    Section {
      TextField("Address (host:port)", text: $s.remoteAddress, prompt: Text("192.168.8.40:8080"))
      SecureField("Engineer PIN", text: $s.remotePin, prompt: Text("if the bridge asks for it"))
      HStack {
        Text(status).font(.caption).foregroundColor(.secondary)
        Spacer()
        Button("Connect") { model.connectRemote() }.buttonStyle(.borderedProminent).disabled(model.remoteURL == nil)
      }
    } footer: {
      Text("The local bridge stays off while you are connected to another bridge.")
        .font(.caption).foregroundColor(.secondary)
    }
  }

  private var status: String {
    switch model.client.conn {
    case .open: return model.client.isEngineer ? "Connected as engineer" : "Connected, PIN required"
    case .connecting: return "Connecting…"
    case .closed: return "No connection, retrying…"
    case .idle: return "Not connected"
    }
  }
}

struct GeneralSettings: View {
  @Bindable var model: AppModel

  var body: some View {
    Form {
      Section {
        LabeledContent("Monitor app for phones") {
          if let link = model.monitorLink {
            HStack {
              Text(link).textSelection(.enabled)
              Button { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(link, forType: .string) } label: {
                Image(systemName: "doc.on.doc")
              }
              .help("Copy")
            }
          } else {
            Text("–").foregroundColor(.secondary)
          }
        }
        HStack {
          Button("Open Admin in the Browser") { model.openAdmin() }
          Button("Open Monitor App") { model.openMonitor() }
        }
      } footer: {
        Text("Everything in the admin is also in this app (tabs Shows, Profiles, Phones, Bridge). The admin in the browser keeps working, for example on an iPad.")
          .font(.caption).foregroundColor(.secondary)
      }
      Section {
        LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev")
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
        Text("\(lines.count) lines").font(.caption).foregroundColor(.secondary)
        Spacer()
        Button("Copy All") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(lines.joined(separator: "\n"), forType: .string)
        }
        if model.settings.source == .local { Button("Clear") { model.process.clearLog() } }
      }
      .padding(8)
    }
    .frame(minWidth: 560, minHeight: 300)
    .background(Color(hex: "#151619"))
    .preferredColorScheme(.dark)
  }

  private func color(_ line: String) -> Color {
    let l = line.lowercased()
    if l.contains("failed") || l.contains("aborted") || l.contains("error") || l.contains("already in use") { return Theme.red }
    if l.contains("warning") || l.contains("retrying") || l.contains("reconnect") { return Theme.amber }
    return Color(hex: "#c9cbcf")
  }
}
