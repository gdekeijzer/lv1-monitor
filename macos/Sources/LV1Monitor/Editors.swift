import SwiftUI

/** Kleurkeuze: het vaste palet, plus "geen" (dan de standaardkleur). */
struct Swatches: View {
  @Binding var value: String?
  var allowNone = true

  var body: some View {
    HStack(spacing: 6) {
      ForEach(Array(Theme.palette.enumerated()), id: \.offset) { i, hex in
        Button { value = hex } label: {
          Circle().fill(Color(hex: hex)).frame(width: 22, height: 22)
            .overlay(Circle().stroke(Color.white, lineWidth: value == hex ? 2 : 0))
            .padding(2)
        }
        .buttonStyle(.plain)
        .help(paletteNames[i])
        .accessibilityLabel(paletteNames[i])
        .accessibilityAddTraits(value == hex ? .isSelected : [])
      }
      if allowNone {
        Button { value = nil } label: {
          Image(systemName: "circle.slash").font(.system(size: 20)).foregroundColor(value == nil ? .white : Theme.dim)
        }
        .buttonStyle(.plain)
        .help("Standaardkleur")
      }
    }
  }
}

/** Groep maken of bewerken: naam, kleur en kanalen (per soort, met alle/geen). */
struct GroupEditor: View {
  @Bindable var model: AppModel
  @Bindable var draft: GroupDraft

  var body: some View {
    let c = model.client
    let byType = Dictionary(grouping: c.channels, by: \.type).sorted { $0.key < $1.key }
    let existing = c.groups.first { $0.id == draft.groupId }
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        Text(draft.groupId == nil ? "Nieuwe groep" : "Groep bewerken").font(.title2.weight(.bold))
        Spacer()
        Text("mix \(model.currentAux?.name ?? "–")").foregroundColor(.secondary)
      }
      HStack(spacing: 16) {
        TextField("Naam, bijv. Drums", text: $draft.name)
          .textFieldStyle(.roundedBorder)
          .font(.system(size: 14))
          .frame(width: 240)
        Swatches(value: $draft.color)
      }
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          ForEach(byType, id: \.key) { type, chans in
            let picked = chans.filter { draft.members.contains($0.id) }.count
            VStack(alignment: .leading, spacing: 8) {
              HStack {
                Text(typeName(type)).font(.headline)
                Text("\(picked) van \(chans.count)").foregroundColor(.secondary)
                Spacer()
                Button(picked == chans.count ? "Geen" : "Alle") {
                  if picked == chans.count { chans.forEach { draft.members.remove($0.id) } } else { chans.forEach { draft.members.insert($0.id) } }
                }
              }
              LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 6)], spacing: 6) {
                ForEach(chans) { ch in
                  let on = draft.members.contains(ch.id)
                  Button {
                    if on { draft.members.remove(ch.id) } else { draft.members.insert(ch.id) }
                  } label: {
                    Scribble(top: ch.on ? FaderLaw.format(ch.gain) : "uit", name: ch.name,
                             hex: on ? (draft.color ?? model.channelColor(ch)) : "#3a3c41", width: 80, selected: on)
                  }
                  .buttonStyle(.plain)
                  .accessibilityLabel(ch.name)
                  .accessibilityAddTraits(on ? .isSelected : [])
                }
              }
            }
          }
        }
        .padding(.vertical, 4)
      }
      HStack {
        if let existing {
          Button("Verwijder…", role: .destructive) { model.deleteGroup(existing) }
        }
        Spacer()
        Text("\(draft.members.count) kanalen").foregroundColor(.secondary)
        Button("Annuleer") { model.groupDraft = nil }.keyboardShortcut(.cancelAction)
        Button(draft.groupId == nil ? "Maak groep" : "Bewaar") { model.saveGroup(draft) }
          .keyboardShortcut(.defaultAction)
          .disabled(draft.name.trimmingCharacters(in: .whitespaces).isEmpty)
      }
    }
    .padding(20)
    .frame(width: 780, height: 640)
    .preferredColorScheme(.dark)
  }
}

/** Weergavenaam en kleur van een mix (alias in de bridge; de console houdt haar eigen naam). */
struct MixLabelEditor: View {
  @Bindable var model: AppModel
  @Bindable var draft: MixLabelDraft

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text("Mix \(draft.aux + 1)").font(.title2.weight(.bold))
      TextField(draft.consoleName, text: $draft.name).textFieldStyle(.roundedBorder).frame(width: 260)
      Swatches(value: $draft.color)
      Text("Op de console heet deze mix \"\(draft.consoleName)\". Naam en kleur hier gelden in alle apps; leeg = de consolenaam.")
        .font(.caption).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
      HStack {
        Spacer()
        Button("Annuleer") { model.mixLabelDraft = nil }.keyboardShortcut(.cancelAction)
        Button("Bewaar") { model.saveMixLabel(draft) }.keyboardShortcut(.defaultAction)
      }
    }
    .padding(20)
    .frame(width: 420)
    .preferredColorScheme(.dark)
  }
}

/** Aux-EQ: 4 banden, gain en frequentie (Q en aan/uit kan MyMon niet zetten, alleen lezen). */
struct EqPanel: View {
  @Bindable var model: AppModel

  var body: some View {
    let c = model.client
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Text("EQ · \(model.currentAux?.name ?? "–")").font(.headline)
        Spacer()
        Button("Alles vlak") { for b in 1...4 { c.setEq(band: b, gain: 0, final: true) } }
          .controlSize(.small)
      }
      ForEach(1...4, id: \.self) { band in
        let b = c.eq[band] ?? EqBand()
        VStack(alignment: .leading, spacing: 6) {
          HStack {
            Text("Band \(band)").fontWeight(.semibold)
            if b.on == false { Text("staat uit op de console").font(.caption).foregroundColor(Theme.amber) }
            Spacer()
            Text("\(FaderLaw.format(b.gain ?? 0)) dB · \(fmtHz(b.freq ?? 1000))")
              .font(.system(size: 12, design: .monospaced)).foregroundColor(Theme.lcd)
          }
          HStack(spacing: 10) {
            Text("Gain").font(.caption).frame(width: 34, alignment: .leading)
            Slider(
              value: Binding(get: { b.gain ?? 0 }, set: { c.setEq(band: band, gain: ($0 * 10).rounded() / 10, final: false) }),
              in: -15...15,
              onEditingChanged: { editing in if !editing { c.setEq(band: band, gain: c.eq[band]?.gain ?? 0, final: true) } }
            )
            Button("0") { c.setEq(band: band, gain: 0, final: true) }.controlSize(.mini)
          }
          HStack(spacing: 10) {
            Text("Freq").font(.caption).frame(width: 34, alignment: .leading)
            Slider(
              value: Binding(get: { Self.pos(b.freq ?? 1000) }, set: { c.setEq(band: band, freq: Self.hz($0), final: false) }),
              in: 0...1,
              onEditingChanged: { editing in if !editing { c.setEq(band: band, freq: c.eq[band]?.freq ?? 1000, final: true) } }
            )
            Color.clear.frame(width: 22, height: 1)
          }
        }
        .opacity(b.on == false ? 0.6 : 1)
      }
    }
    .padding(16)
    .frame(width: 420)
  }

  /** Frequentie op een logaritmische schaal, 20 Hz – 20 kHz. */
  static func pos(_ hz: Double) -> Double { log(max(20, min(20000, hz)) / 20) / log(1000) }
  static func hz(_ p: Double) -> Double { (20 * pow(1000, p)).rounded() }
}
