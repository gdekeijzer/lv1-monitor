import SwiftUI

/** Hoofdvenster: mixbalk, dan de mixer (groep kiezen, dan volume) of de beheertabbladen. */
struct MainView: View {
  @Bindable var model: AppModel

  var body: some View {
    let c = model.client
    let ready = c.conn == .open && c.isEngineer
    GeometryReader { geo in
      VStack(spacing: 0) {
        if ready { MixBar(model: model, width: geo.size.width) }
        if ready, !c.requests.isEmpty { RequestBanner(model: model) }
        Group {
          if c.conn != .open {
            ConnectState(model: model)
          } else if !c.isEngineer {
            PinPrompt(model: model)
          } else {
            switch model.tab {
            case .mixer: MixerView(model: model)
            case .shows: ShowsView(model: model)
            case .profiles: ProfilesView(model: model)
            case .devices: DevicesView(model: model)
            case .bridge: BridgeStatusView(model: model)
            }
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        StatusBar(model: model)
      }
    }
    .background(BrushedBackground())
    .foregroundColor(Theme.text)
    .frame(minWidth: 980, minHeight: 700)
    .toolbar {
      ToolbarItem(placement: .principal) {
        if ready {
          Picker("Weergave", selection: $model.tab) {
            ForEach(MainTab.allCases) { t in Text(t.rawValue).tag(t) }
          }
          .pickerStyle(.segmented)
          .frame(width: 440)
        }
      }
      ToolbarItem(placement: .primaryAction) { BridgePill(model: model) }
      ToolbarItem(placement: .primaryAction) {
        SettingsLink { Image(systemName: "gearshape") }.help("Instellingen (⌘,)")
      }
    }
    .navigationTitle("LV1 Monitor")
    .sheet(item: $model.groupDraft) { d in GroupEditor(model: model, draft: d) }
    .sheet(item: $model.mixLabelDraft) { d in MixLabelEditor(model: model, draft: d) }
    .preferredColorScheme(.dark)
  }
}

struct BrushedBackground: View {
  var body: some View {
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
  }
}

// MARK: - Mixbalk

/** Alle mixen als grote knoppen over de volle breedte; bij een smal venster in meer rijen. */
struct MixBar: View {
  @Bindable var model: AppModel
  var width: CGFloat

  var body: some View {
    let auxes = model.client.console?.auxes ?? []
    let cols = columns(auxes.count)
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: max(1, cols)), spacing: 6) {
      ForEach(auxes) { a in MixButton(model: model, aux: a) }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .background(Theme.bar)
    .overlay(Rectangle().fill(Color.black).frame(height: 1), alignment: .bottom)
  }

  /** Zoveel mogelijk op één rij; knoppen niet smaller dan 104 pt. */
  private func columns(_ n: Int) -> Int {
    guard n > 0 else { return 1 }
    let usable = width - 32
    var rows = 1
    while rows < 4 {
      let cols = Int(ceil(Double(n) / Double(rows)))
      if usable / CGFloat(cols) - 6 >= 104 { return cols }
      rows += 1
    }
    return Int(ceil(Double(n) / Double(rows)))
  }
}

struct MixButton: View {
  @Bindable var model: AppModel
  var aux: AuxInfo

  var body: some View {
    let c = model.client
    let on = aux.index == c.aux
    let hex = aux.color ?? Theme.palette[aux.index % Theme.palette.count]
    let warm = c.warm.contains(aux.index)
    Button { c.selectAux(aux.index) } label: {
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 6) {
          Text(aux.name).font(.system(size: 15, weight: .bold)).lineLimit(1).minimumScaleFactor(0.7)
          Spacer(minLength: 0)
          if warm || on { Circle().fill(on ? inkOn(hex) : Theme.green).frame(width: 6, height: 6).opacity(on ? 0.6 : 1) }
        }
        Text(sub).font(.system(size: 10, weight: .medium)).lineLimit(1).opacity(0.75)
      }
      .foregroundColor(on ? inkOn(hex) : Theme.text)
      .padding(.horizontal, 10)
      .padding(.top, 7)
      .padding(.bottom, 6)
      .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
      .background(
        RoundedRectangle(cornerRadius: 6).fill(on ? Color(hex: hex) : Color(hex: "#303237"))
      )
      .overlay(alignment: .top) {
        if !on { RoundedRectangle(cornerRadius: 1).fill(Color(hex: hex)).frame(height: 3).padding(.horizontal, 6).padding(.top, 2) }
      }
      .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.black, lineWidth: 1))
      .shadow(color: on ? Color(hex: hex).opacity(0.6) : .clear, radius: 6)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .help(warm && !on ? "Blijft verbonden: terugwisselen is direct" : aux.name)
    .contextMenu {
      Button("Naam en kleur…") { model.mixLabelDraft = MixLabelDraft(aux) }
      if aux.consoleName != nil, aux.consoleName != aux.name {
        Button("Terug naar consolenaam (\(aux.consoleName!))") { c.setAuxLabel(aux.index, name: .some(nil), color: nil) }
      }
    }
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private var sub: String {
    var s = "AUX \(aux.index + 1)"
    if let cn = aux.consoleName, cn != aux.name { s += " · \(cn)" }
    return s
  }
}

// MARK: - Werkbalk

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

private let stripStep: CGFloat = 86      // strip 80 + tussenruimte 6
private let stripChrome: CGFloat = 196   // strip zonder fader (naamveld, pan, toets, venster, marges)
private let faderFull: CGFloat = 320
private let faderMin: CGFloat = 230
private let rowGap: CGFloat = 10

struct MixerView: View {
  @Bindable var model: AppModel

  var body: some View {
    GeometryReader { geo in
      content(size: geo.size)
    }
  }

  @ViewBuilder
  private func content(size: CGSize) -> some View {
    let c = model.client
    let groups = c.groups
    let selected = groups.first { $0.id == model.selectedGroup }
    let all = members(selected)
    let hideOff = model.settings.hideOff
    let chans = hideOff ? all.filter(\.on) : all
    let hidden = all.count - chans.count
    // Rijen: zoveel als de hoogte toelaat (faders desnoods wat korter), maar niet meer dan nodig.
    let avail = size.height - 32 - 54
    let maxRows = max(1, (1...4).last { r in (avail - CGFloat(r - 1) * rowGap) / CGFloat(r) - stripChrome >= faderMin } ?? 1)
    let groupCols0 = groups.isEmpty ? 0 : min(6, groups.count)
    let groupsW0: CGFloat = groups.isEmpty ? 210 : CGFloat(groupCols0) * stripStep
    let chanW = size.width - 32 - 28 - (groupsW0 + 24) - 174 - 24
    let fit = max(1, Int((chanW + 6) / stripStep))
    let rows = max(1, min(maxRows, Int(ceil(Double(max(chans.count, 1)) / Double(fit)))))
    let perRow = max(1, Int(ceil(Double(chans.count) / Double(rows))))
    let groupCols = groups.isEmpty ? 0 : min(6, Int(ceil(Double(groups.count) / Double(rows))))
    let groupsW: CGFloat = groups.isEmpty ? 210 : CGFloat(groupCols) * stripStep
    let fader = min(faderFull, max(faderMin, (avail - CGFloat(rows - 1) * rowGap) / CGFloat(rows) - stripChrome))

    HStack(alignment: .top, spacing: 14) {
      Panel(title: "GROEPEN") {
        HStack(spacing: 10) {
          Button { model.newGroup() } label: { Image(systemName: "plus") }
            .buttonStyle(.plain).help("Nieuwe groep")
          Button("Alle kanalen") { model.selectedGroup = nil }
            .buttonStyle(.plain)
            .font(.system(size: 11, weight: selected == nil ? .bold : .regular))
            .foregroundColor(selected == nil ? Theme.amber : Theme.dim)
        }
      } content: {
        if groups.isEmpty {
          VStack(alignment: .leading, spacing: 8) {
            Text("Nog geen groepen voor deze mix.").foregroundColor(Theme.dim)
            Button("Nieuwe groep…") { model.newGroup() }
          }
          .frame(width: groupsW, height: fader + stripChrome - 4, alignment: .topLeading)
        } else {
          ScrollView(.horizontal, showsIndicators: false) {
            VStack(alignment: .leading, spacing: rowGap) {
              ForEach(Array(chunks(Array(groups.indices), groupCols).enumerated()), id: \.offset) { _, row in
                HStack(spacing: 6) {
                  ForEach(row, id: \.self) { i in
                    GroupStrip(model: model, group: groups[i], hex: model.groupColor(groups[i], at: i), fader: fader)
                  }
                }
              }
            }
          }
          .frame(width: groupsW)
        }
      }
      .fixedSize(horizontal: true, vertical: false)

      Panel(title: membersTitle(selected, count: chans.count)) {
        HStack(spacing: 12) {
          if let selected {
            Button("Bewerk groep…") { model.editGroup(selected) }.buttonStyle(.plain).foregroundColor(Theme.amber)
          }
          Text("⌥ = fijn").font(.system(size: 11))
          Button { model.settings.hideOff.toggle() } label: {
            HStack(spacing: 5) {
              LED(color: hideOff ? Theme.amber : Color(hex: "#4a4c52"))
              Text(hideOff ? "Alleen ON\(hidden > 0 ? " · \(hidden) verborgen" : "")" : "Alleen ON")
                .font(.system(size: 11, weight: .semibold))
            }
            .padding(.horizontal, 8)
            .frame(height: 20)
            .background(RoundedRectangle(cornerRadius: 4).fill(hideOff ? Theme.amber.opacity(0.18) : Color(hex: "#303237")))
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(hideOff ? Theme.amber.opacity(0.6) : Color.black, lineWidth: 1))
            .foregroundColor(hideOff ? Theme.amber : Theme.dim)
          }
          .buttonStyle(.plain)
          .help(hideOff ? "Toon ook de kanalen die uit staan (⇧⌘O)" : "Verberg kanalen die uit staan, in alle mixen (⇧⌘O)")
          .accessibilityLabel("Alleen kanalen die aan staan")
          .accessibilityAddTraits(hideOff ? .isSelected : [])
        }
      } content: {
        if chans.isEmpty, hidden > 0 {
          VStack(alignment: .leading, spacing: 8) {
            Text("Alle \(hidden) kanalen staan uit en zijn verborgen.").foregroundColor(Theme.dim)
            Button("Toon ze") { model.settings.hideOff = false }
          }
          .frame(maxWidth: .infinity, minHeight: fader + stripChrome - 4, alignment: .topLeading)
        } else {
        ScrollView(.horizontal) {
          VStack(alignment: .leading, spacing: rowGap) {
            ForEach(Array(chunks(chans, perRow).enumerated()), id: \.offset) { _, row in
              HStack(spacing: 6) {
                ForEach(row) { ch in
                  ChannelStrip(model: model, channel: ch, hex: memberColor(ch, selected), fader: fader)
                }
              }
            }
          }
        }
        }
      }

      Panel(title: "MIX") { EmptyView() } content: {
        MasterStrip(model: model, fader: rows > 1 ? faderFull : fader)
      }
      .fixedSize()
    }
    .padding(16)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func chunks<T>(_ items: [T], _ size: Int) -> [[T]] {
    guard size > 0, !items.isEmpty else { return items.isEmpty ? [] : [items] }
    return stride(from: 0, to: items.count, by: size).map { Array(items[$0..<min($0 + size, items.count)]) }
  }

  private func membersTitle(_ g: GroupState?, count: Int) -> String {
    guard let g else { return "ALLE KANALEN · \(count)" }
    return "\(g.name.uppercased()) · \(count) KANALEN"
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
  var fader: CGFloat = 320

  var body: some View {
    let selected = model.selectedGroup == group.id
    let c = model.client
    VStack(spacing: 8) {
      Button { model.selectedGroup = group.id } label: {
        Scribble(top: "GROEP", name: group.name, hex: hex, selected: selected)
      }
      .buttonStyle(.plain)
      .help("Klik: kanalen tonen · rechtsklik: bewerken, volgorde, kopiëren")
      .contextMenu {
        Button("Bewerk…") { model.editGroup(group) }
        Button("Naar links") { c.moveGroup(group.id, by: -1) }.disabled(c.groups.first?.id == group.id)
        Button("Naar rechts") { c.moveGroup(group.id, by: 1) }.disabled(c.groups.last?.id == group.id)
        Menu("Kopieer naar") {
          ForEach((c.console?.auxes ?? []).filter { $0.index != c.aux }) { a in
            Button(a.name) { c.copyGroup(group.id, to: a.index) }
          }
        }
        Divider()
        Button("Verwijder…", role: .destructive) { model.deleteGroup(group) }
      }
      Button { model.editGroup(group) } label: {
        Text("\(group.members.count) kanalen").font(.system(size: 11)).foregroundColor(Theme.dim)
          .underline(false)
      }
      .buttonStyle(.plain)
      .frame(height: 50)
      .help("Groep bewerken")
      HStack(spacing: 4) {
        LitKey(title: "SEL", lit: selected, color: Theme.amber, width: 34) {
          model.selectedGroup = selected ? nil : group.id
        }
        .help("Kanalen van deze groep tonen")
        LitKey(title: "ON", lit: group.off != true, color: Theme.green, width: 34) {
          c.setGroupOn(group.id, group.off == true)
        }
        .help(group.off == true ? "Groep weer aan (de kanalen die aan stonden)" : "Hele groep uit")
      }
      FaderView(value: group.position, color: Color(hex: hex), label: "Groepsfader \(group.name)", height: fader) { db, final in
        c.setGroup(group.id, db, final: final)
      }
      LCD(text: FaderLaw.offset(group.position))
    }
    .frame(width: 80)
    .modifier(StripBack())
    .opacity(group.off == true ? 0.6 : 1)
  }
}

struct ChannelStrip: View {
  @Bindable var model: AppModel
  var channel: ChannelState
  var hex: String
  var fader: CGFloat = 320

  var body: some View {
    let ch = channel
    let c = model.client
    VStack(spacing: 8) {
      Scribble(top: number, name: ch.name, hex: hex)
        .contextMenu {
          Menu("Kleur") {
            ForEach(Array(Theme.palette.enumerated()), id: \.offset) { i, col in
              Button(paletteNames[i]) { c.setChannelColor(ch.ref, col) }
            }
            Divider()
            Button("Standaard") { c.setChannelColor(ch.ref, nil) }
          }
          Text("Kleur geldt voor alle mixen")
        }
      PanKnob(value: ch.pan, label: "Pan \(ch.name)") { v, final in
        c.setPan(ch.ref, v, final: final)
      }
      LitKey(title: "ON", lit: ch.on, color: Theme.green) {
        c.setOn(ch.ref, !ch.on)
      }
      FaderView(value: ch.gain, color: Color(hex: hex), label: "Fader \(ch.name)", height: fader) { db, final in
        c.setGain(ch.ref, db, final: final)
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
  var fader: CGFloat = 320

  var body: some View {
    let c = model.client
    let aux = model.currentAux
    let hex = aux?.color ?? "#ffe629"
    let muted = c.master.muted ?? false
    VStack(spacing: 8) {
      Button { if let aux { model.mixLabelDraft = MixLabelDraft(aux) } } label: {
        Scribble(top: aux.map { "AUX \($0.index + 1)" } ?? "AUX", name: aux?.name ?? "–", hex: hex, width: 138)
      }
      .buttonStyle(.plain)
      .help("Naam en kleur van deze mix")
      VStack(spacing: 4) {
        LitKey(title: "EQ", lit: model.showEq || eqActive, color: Theme.amber, width: 72) { model.showEq.toggle() }
          .popover(isPresented: $model.showEq, arrowEdge: .leading) { EqPanel(model: model) }
        Text(eqSummary).font(.system(size: 10)).foregroundColor(Theme.faint)
      }
      .frame(height: 50)
      HStack(spacing: 6) {
        LitKey(title: "MUTE", lit: muted, color: Theme.red, width: 64) { c.setMute(!muted) }
        LitKey(title: "DIM", lit: c.dim, color: Theme.amber, width: 64) { c.setDim(!c.dim) }
          .help(c.dim ? "DIM uit: terug naar het oude niveau" : "DIM: mix 20 dB zachter")
      }
      FaderView(value: c.master.gain ?? -144, color: Color(hex: hex), label: "Mixvolume", dark: true, width: 120, height: fader) { db, final in
        c.setMaster(db, final: final)
      }
      LCD(text: FaderLaw.format(c.master.gain) + " dB", width: 90)
    }
    .frame(width: 150)
    .modifier(StripBack())
  }

  /** EQ "doet iets" als een band niet op 0 dB staat. */
  private var eqActive: Bool {
    model.client.eq.values.contains { ($0.gain ?? 0) != 0 && $0.on != false }
  }

  private var eqSummary: String {
    let active = model.client.eq.values.filter { ($0.gain ?? 0) != 0 && $0.on != false }.count
    return active == 0 ? "vlak" : "\(active) band\(active == 1 ? "" : "en") actief"
  }
}

// MARK: - Verzoeken van muzikanten

struct RequestBanner: View {
  @Bindable var model: AppModel

  var body: some View {
    let c = model.client
    VStack(alignment: .leading, spacing: 6) {
      ForEach(c.requests) { r in
        HStack(spacing: 10) {
          Image(systemName: "bubble.left.fill").foregroundColor(Theme.amber)
          Text(r.deviceName).bold().foregroundColor(Theme.amber)
          if let n = r.auxName { Text(n).foregroundColor(Theme.dim) }
          Text(Date(timeIntervalSince1970: r.at / 1000), style: .time).font(.system(size: 11)).foregroundColor(Theme.faint)
          Text(r.text).bold()
          Spacer()
          if let a = r.aux, a != c.aux {
            Button("Naar mix") { c.selectAux(a) }
          }
          Button("Gezien") { c.ackRequest(r.id) }
            .keyboardShortcut(.defaultAction)
        }
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
    .background(Theme.amber.opacity(0.12))
    .overlay(Rectangle().frame(height: 1).foregroundColor(Theme.amber.opacity(0.4)), alignment: .bottom)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Verzoeken van muzikanten")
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

/** Tekstinvoer zonder @State: een klein ObservableObject. */
final class TextBox: ObservableObject {
  @Published var text = ""
}

struct PinPrompt: View {
  @Bindable var model: AppModel
  @StateObject private var box = TextBox()

  var body: some View {
    VStack(spacing: 14) {
      Image(systemName: "lock").font(.system(size: 36)).foregroundColor(Theme.dim)
      Text("Engineer-pincode").font(.title2.weight(.semibold))
      Text("Deze bridge vraagt een pincode voor de engineer.").foregroundColor(Theme.dim)
      HStack {
        SecureField("Pincode", text: $box.text)
          .textFieldStyle(.roundedBorder)
          .frame(width: 160)
          .onSubmit { model.login(box.text) }
        Button("Log in") { model.login(box.text) }.keyboardShortcut(.defaultAction)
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
      if let name = c.shows.first(where: { $0.id == c.activeShow })?.name {
        Text("Show: \(name)\(c.showDirty ? " (gewijzigd)" : "")")
      }
      if let n = c.notice { Text(n).foregroundColor(Theme.green) }
      if let e = c.error { Text(e).foregroundColor(Theme.red) }
      Spacer()
      Text("Fijn regelen: houd ⌥ ingedrukt · Mix: ⌘1–⌘9, ⌘[ ⌘] · rechtsklik voor meer")
    }
    .font(.system(size: 11))
    .foregroundColor(Theme.dim)
    .padding(.horizontal, 16)
    .frame(height: 28)
    .background(Theme.bar)
    .overlay(Rectangle().fill(Color.black).frame(height: 1), alignment: .top)
  }
}
