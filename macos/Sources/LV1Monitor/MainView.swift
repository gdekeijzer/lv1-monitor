import SwiftUI

/** Hoofdvenster: eerst een groep kiezen, dan het volume (zoals een DP48 of Aviom). */
struct MainView: View {
  @Bindable var model: AppModel

  var body: some View {
    let c = model.client
    VStack(spacing: 0) {
      Group {
        if c.conn != .open {
          ConnectState(model: model)
        } else if !c.isEngineer {
          PinPrompt(model: model)
        } else {
          MixerView(model: model)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      StatusBar(model: model)
    }
    .background(
      ZStack {
        Theme.window
        Canvas { ctx, size in
          var x: CGFloat = 0
          while x < size.width {
            ctx.fill(Path(CGRect(x: x, y: 0, width: 1, height: size.height)), with: .color(.white.opacity(0.014)))
            x += 3
          }
        }
      }
    )
    .foregroundColor(Theme.text)
    .frame(minWidth: 980, minHeight: 660)
    .toolbar {
      ToolbarItem(placement: .navigation) { MixPicker(model: model) }
      ToolbarItem(placement: .primaryAction) { BridgePill(model: model) }
      ToolbarItem(placement: .primaryAction) {
        SettingsLink { Image(systemName: "gearshape") }.help("Instellingen (⌘,)")
      }
    }
    .navigationTitle(model.currentAux?.name ?? "LV1 Monitor")
    .preferredColorScheme(.dark)
  }
}

// MARK: - Werkbalk

struct MixPicker: View {
  @Bindable var model: AppModel

  var body: some View {
    let auxes = model.client.console?.auxes ?? []
    let quick = Array(auxes.prefix(5))
    HStack(spacing: 2) {
      ForEach(quick) { a in
        let on = a.index == model.client.aux
        Button { model.client.selectAux(a.index) } label: {
          HStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 2).fill(Color(hex: a.color ?? Theme.palette[a.index % Theme.palette.count]))
              .frame(width: 8, height: 8)
            Text(a.name).font(.system(size: 12, weight: .semibold)).lineLimit(1)
          }
          .padding(.horizontal, 10)
          .frame(minWidth: 60, minHeight: 24)
          .background(RoundedRectangle(cornerRadius: 5).fill(on ? Color(hex: "#55585e") : .clear))
          .foregroundColor(on ? .white : Color(hex: "#b9bcc1"))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
      }
      if auxes.count > quick.count {
        Menu {
          ForEach(auxes) { a in
            Button(a.name) { model.client.selectAux(a.index) }
          }
        } label: {
          Text(quickLabel(auxes: auxes, quick: quick)).font(.system(size: 12))
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .padding(.horizontal, 6)
      }
    }
    .padding(2)
    .background(RoundedRectangle(cornerRadius: 7).fill(Color(hex: "#1b1c1f")))
  }

  private func quickLabel(auxes: [AuxInfo], quick: [AuxInfo]) -> String {
    if let cur = auxes.first(where: { $0.index == model.client.aux }), !quick.contains(cur) { return cur.name }
    return "+\(auxes.count - quick.count)"
  }
}

struct BridgePill: View {
  @Bindable var model: AppModel

  var body: some View {
    let (color, text) = state
    HStack(spacing: 8) {
      LED(color: color)
      Text(text).font(.system(size: 12)).lineLimit(1)
    }
    .padding(.horizontal, 12)
    .frame(height: 24)
    .background(Capsule().fill(Color(hex: "#1b1c1f")))
    .foregroundColor(Color(hex: "#c9cbcf"))
  }

  private var state: (Color, String) {
    let c = model.client
    let place = model.settings.source == .local ? "Bridge op deze Mac" : "Bridge op het netwerk"
    if model.settings.source == .local, case .failed = model.process.phase { return (Theme.red, "Lokale bridge gestopt") }
    if model.settings.source == .local, !model.process.isActive { return (Color(hex: "#6b6e74"), "Lokale bridge uit") }
    switch c.conn {
    case .open:
      let lv1 = c.bridgeStatus?.lv1
      if let lv1, lv1.status == "ready" { return (Theme.green, "\(place) · LV1 \(lv1.host)") }
      return (Theme.amber, "\(place) · LV1 zoeken")
    case .connecting, .closed: return (Theme.amber, "Verbinden…")
    case .idle: return (Color(hex: "#6b6e74"), "Niet verbonden")
    }
  }
}

// MARK: - Mixer

struct MixerView: View {
  @Bindable var model: AppModel

  var body: some View {
    let c = model.client
    let groups = c.groups
    let selected = groups.first { $0.id == model.selectedGroup }
    HStack(alignment: .top, spacing: 14) {
      Panel(title: "GROEPEN") {
        Button("Alle kanalen") { model.selectedGroup = nil }
          .buttonStyle(.plain)
          .font(.system(size: 11, weight: selected == nil ? .bold : .regular))
          .foregroundColor(selected == nil ? Theme.amber : Theme.dim)
      } content: {
        if groups.isEmpty {
          VStack(alignment: .leading, spacing: 8) {
            Text("Nog geen groepen voor deze mix.").foregroundColor(Theme.dim)
            Button("Groepen maken in de admin…") { model.openAdmin() }
          }
          .frame(width: 200, height: 516, alignment: .topLeading)
        } else {
          ScrollView(.horizontal, showsIndicators: groups.count > 6) {
            HStack(spacing: 6) {
              ForEach(Array(groups.enumerated()), id: \.element.id) { i, g in
                GroupStrip(model: model, group: g, hex: model.groupColor(g, at: i))
              }
            }
          }
          .frame(maxWidth: CGFloat(min(groups.count, 6)) * 86)
        }
      }
      .fixedSize(horizontal: true, vertical: false)

      Panel(title: membersTitle(selected)) {
        Text("klik ON om te dempen · ⌥ = fijn").font(.system(size: 11))
      } content: {
        ScrollView(.horizontal) {
          HStack(spacing: 6) {
            ForEach(members(selected)) { ch in
              ChannelStrip(model: model, channel: ch, hex: memberColor(ch, selected))
            }
          }
        }
      }

      Panel(title: "MIX") { EmptyView() } content: {
        MasterStrip(model: model)
      }
      .fixedSize()
    }
    .padding(16)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func membersTitle(_ g: GroupState?) -> String {
    guard let g else { return "ALLE KANALEN · \(model.client.channels.count)" }
    return "\(g.name.uppercased()) · \(g.members.count) KANALEN"
  }

  private func members(_ g: GroupState?) -> [ChannelState] {
    let all = model.client.channels
    guard let g else { return all }
    return g.members.compactMap { m in all.first { $0.id == m.key } }
  }

  private func memberColor(_ ch: ChannelState, _ g: GroupState?) -> String {
    let groups = model.client.groups
    // Eigen kanaalkleur, anders die van de (eerste) groep waar het kanaal in zit.
    let home = g ?? groups.first { $0.members.contains(ch.ref) }
    if let home, let i = groups.firstIndex(of: home) { return model.channelColor(ch, fallback: model.groupColor(home, at: i)) }
    return model.channelColor(ch)
  }
}

struct GroupStrip: View {
  @Bindable var model: AppModel
  var group: GroupState
  var hex: String

  var body: some View {
    let selected = model.selectedGroup == group.id
    VStack(spacing: 8) {
      Button { model.selectedGroup = group.id } label: {
        Scribble(top: "GROEP", name: group.name, hex: hex, selected: selected)
      }
      .buttonStyle(.plain)
      .help("Toon de kanalen van \(group.name)")
      Text("\(group.members.count) kanalen")
        .font(.system(size: 11)).foregroundColor(Theme.dim)
        .frame(height: 50)
      LitKey(title: "SEL", lit: selected, color: Theme.amber) {
        model.selectedGroup = selected ? nil : group.id
      }
      FaderView(value: group.position, color: Color(hex: hex), label: "Groepsfader \(group.name)") { db, final in
        model.client.setGroup(group.id, db, final: final)
      }
      LCD(text: FaderLaw.offset(group.position))
    }
    .frame(width: 80)
    .modifier(StripBack())
  }
}

struct ChannelStrip: View {
  @Bindable var model: AppModel
  var channel: ChannelState
  var hex: String

  var body: some View {
    let ch = channel
    VStack(spacing: 8) {
      Scribble(top: number, name: ch.name, hex: hex)
      PanKnob(value: ch.pan, label: "Pan \(ch.name)") { v, final in
        model.client.setPan(ch.ref, v, final: final)
      }
      LitKey(title: "ON", lit: ch.on, color: Theme.green) {
        model.client.setOn(ch.ref, !ch.on)
      }
      FaderView(value: ch.gain, color: Color(hex: hex), label: "Fader \(ch.name)") { db, final in
        model.client.setGain(ch.ref, db, final: final)
      }
      LCD(text: FaderLaw.format(ch.gain))
    }
    .frame(width: 80)
    .modifier(StripBack())
    .opacity(ch.on ? 1 : 0.6)
  }

  private var number: String {
    switch channel.type {
    case 1: return "GRP \(channel.index + 1)"
    case 2: return "FX \(channel.index + 1)"
    default: return "CH \(channel.index + 1)"
    }
  }
}

struct MasterStrip: View {
  @Bindable var model: AppModel

  var body: some View {
    let c = model.client
    let aux = model.currentAux
    let hex = aux?.color ?? "#ffe629"
    let muted = c.master.muted ?? false
    VStack(spacing: 8) {
      Scribble(top: aux.map { "AUX \($0.index + 1)" } ?? "AUX", name: aux?.name ?? "–", hex: hex, width: 138)
      VStack(spacing: 4) {
        Button("Admin…") { model.openAdmin() }.controlSize(.small)
        Text("EQ en groepen").font(.system(size: 10)).foregroundColor(Theme.faint)
      }
      .frame(height: 50)
      LitKey(title: "MUTE", lit: muted, color: Theme.red, width: 72) { c.setMute(!muted) }
      FaderView(value: c.master.gain ?? -144, color: Color(hex: hex), label: "Mixvolume", dark: true, width: 120) { db, final in
        c.setMaster(db, final: final)
      }
      LCD(text: FaderLaw.format(c.master.gain) + " dB", width: 90)
    }
    .frame(width: 150)
    .modifier(StripBack())
  }
}

// MARK: - Niet verbonden / pincode

struct ConnectState: View {
  @Bindable var model: AppModel

  var body: some View {
    VStack(spacing: 14) {
      Image(systemName: icon).font(.system(size: 40)).foregroundColor(Theme.dim)
      Text(title).font(.title2.weight(.semibold))
      Text(detail).foregroundColor(Theme.dim).multilineTextAlignment(.center).frame(maxWidth: 460)
      HStack {
        if model.settings.source == .local, !model.process.isActive {
          Button("Start bridge") { model.startLocal() }.keyboardShortcut(.defaultAction)
        }
        SettingsLink { Text("Instellingen…") }
      }
      if model.client.conn == .connecting || model.process.phase == .starting { ProgressView().controlSize(.small) }
    }
    .padding(40)
  }

  private var icon: String {
    if case .failed = model.process.phase, model.settings.source == .local { return "exclamationmark.triangle" }
    return "slider.vertical.3"
  }

  private var title: String {
    let s = model.settings
    if s.source == .local {
      switch model.process.phase {
      case .stopped: return "De lokale bridge staat uit"
      case .starting: return "Bridge start…"
      case .stopping: return "Bridge stopt…"
      case .failed: return "De bridge is gestopt"
      case .running: return "Verbinden met de bridge…"
      }
    }
    return model.remoteURL == nil ? "Kies een bridge" : "Verbinden met \(s.remoteAddress)…"
  }

  private var detail: String {
    let s = model.settings
    if s.source == .local {
      if case let .failed(reason) = model.process.phase { return reason }
      if model.process.phase == .stopped { return "Start de bridge hier, of kies in Instellingen (⌘,) een bridge op het netwerk." }
      return "LV1 \(s.lv1Host) · poort \(s.httpPort)"
    }
    return model.remoteURL == nil ? "Open Instellingen (⌘,) en kies een bridge die op het netwerk gevonden is." : "De bridge antwoordt nog niet."
  }
}

/** Pincode-invoer zonder @State: een klein ObservableObject. */
final class PinBox: ObservableObject {
  @Published var pin = ""
}

struct PinPrompt: View {
  @Bindable var model: AppModel
  @StateObject private var box = PinBox()

  var body: some View {
    VStack(spacing: 14) {
      Image(systemName: "lock").font(.system(size: 36)).foregroundColor(Theme.dim)
      Text("Engineer-pincode").font(.title2.weight(.semibold))
      Text("Deze bridge vraagt een pincode voor de engineer.").foregroundColor(Theme.dim)
      HStack {
        SecureField("Pincode", text: $box.pin)
          .textFieldStyle(.roundedBorder)
          .frame(width: 160)
          .onSubmit { model.login(box.pin) }
        Button("Log in") { model.login(box.pin) }.keyboardShortcut(.defaultAction)
      }
      if model.client.pinRejected { Text("Pincode klopt niet.").foregroundColor(Theme.red) }
    }
    .padding(40)
  }
}

// MARK: - Statusbalk

struct StatusBar: View {
  @Bindable var model: AppModel

  var body: some View {
    let c = model.client
    HStack(spacing: 18) {
      if let s = c.console?.scene { Text("Scene: \(s.isEmpty ? "–" : s)") }
      if c.conn == .open { Text("\(c.channels.count) kanalen") }
      if let b = c.bridgeStatus { Text("\(b.clients) verbonden") }
      if let n = c.notice { Text(n).foregroundColor(Theme.green) }
      if let e = c.error { Text(e).foregroundColor(Theme.red) }
      Spacer()
      Text("Fijn regelen: houd ⌥ ingedrukt · Mix: ⌘1–⌘9, ⌘[ ⌘]")
    }
    .font(.system(size: 11))
    .foregroundColor(Theme.dim)
    .padding(.horizontal, 16)
    .frame(height: 28)
    .background(Theme.bar)
    .overlay(Rectangle().fill(Color.black).frame(height: 1), alignment: .top)
  }
}
