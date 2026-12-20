import AppKit
import CoreImage.CIFilterBuiltins
import SwiftUI

// Beheerkant (voorheen de admin in de browser): shows, profielen, telefoons, bridge.

/** Kaart met kop, in de stijl van de mixerpanelen. */
struct Card<Content: View>: View {
  var title: String
  var subtitle: String? = nil
  @ViewBuilder var content: () -> Content

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(title.uppercased()).font(.system(size: 11, weight: .bold)).tracking(1.1).foregroundColor(Theme.dim)
        if let subtitle { Text(subtitle).font(.system(size: 12)).foregroundColor(Theme.faint).fixedSize(horizontal: false, vertical: true) }
      }
      content()
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(RoundedRectangle(cornerRadius: 10).fill(Theme.panel))
  }
}

/** Eén regel in een lijst. */
struct Row<Content: View>: View {
  @ViewBuilder var content: () -> Content
  var body: some View {
    HStack(spacing: 12) { content() }
      .padding(.horizontal, 12)
      .padding(.vertical, 9)
      .background(RoundedRectangle(cornerRadius: 6).fill(Theme.strip))
  }
}

struct AdminPage<Content: View>: View {
  @ViewBuilder var content: () -> Content
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) { content() }
        .padding(20)
        .frame(maxWidth: 900, alignment: .leading)
        .frame(maxWidth: .infinity)
    }
  }
}

// MARK: - Shows

struct ShowsView: View {
  @Bindable var model: AppModel
  @StateObject private var box = TextBox()

  var body: some View {
    let c = model.client
    let active = c.shows.first { $0.id == c.activeShow }
    AdminPage {
      Card(title: "Shows", subtitle: "Een show bewaart de groepen van alle mixen en welke telefoon bij welke mix hoort. Laden raakt de console niet: de mix zelf komt uit de LV1-scene.") {
        if let active {
          HStack(spacing: 10) {
            LED(color: c.showDirty ? Theme.amber : Theme.green)
            Text("Actief: \(active.name)").fontWeight(.semibold)
            if c.showDirty { Text("gewijzigd").font(.caption).foregroundColor(Theme.amber) }
            Spacer()
            Button("Bewaar wijzigingen") { c.saveShow(id: active.id) }.disabled(!c.showDirty)
          }
        }
        HStack {
          TextField("Naam van een nieuwe show", text: $box.text).textFieldStyle(.roundedBorder).frame(maxWidth: 320)
            .onSubmit(save)
          Button("Bewaar als nieuwe show", action: save).disabled(box.text.trimmingCharacters(in: .whitespaces).isEmpty)
        }
      }
      if c.shows.isEmpty {
        Text("Nog geen shows.").foregroundColor(Theme.dim)
      }
      ForEach(c.shows) { s in
        Row {
          Image(systemName: s.id == c.activeShow ? "checkmark.circle.fill" : "circle").foregroundColor(s.id == c.activeShow ? Theme.green : Theme.faint)
          VStack(alignment: .leading, spacing: 2) {
            Text(s.name).fontWeight(.semibold)
            Text("\(s.groups) groepen · \(s.devices) telefoons · \(ago(s.updated))").font(.caption).foregroundColor(Theme.dim)
          }
          Spacer()
          Button(s.id == c.activeShow ? "Opnieuw laden" : "Laden") { load(s) }
          Button { if confirm("Show \"\(s.name)\" verwijderen?", ok: "Verwijder", destructive: true) { c.deleteShow(s.id) } } label: {
            Image(systemName: "trash")
          }
          .help("Verwijderen")
        }
      }
    }
  }

  private func save() {
    let n = box.text.trimmingCharacters(in: .whitespaces)
    guard !n.isEmpty else { return }
    model.client.saveShow(name: n)
    box.text = ""
  }

  private func load(_ s: ShowInfo) {
    let lost = model.client.showDirty ? "\n\nWijzigingen die je nog niet bewaarde gaan verloren." : ""
    if confirm("Show \"\(s.name)\" laden?", "Groepen en telefoonkoppelingen worden vervangen; de console zelf verandert niet.\(lost)", ok: "Laad") {
      model.client.loadShow(s.id)
    }
  }
}

// MARK: - Profielen

struct ProfilesView: View {
  @Bindable var model: AppModel
  @StateObject private var box = TextBox()

  var body: some View {
    let c = model.client
    let here = model.currentAux?.name ?? "deze mix"
    AdminPage {
      Card(title: "Profielen", subtitle: "Een profiel bewaart de groepen en de mixstand (niveaus, aan/uit, pan, master, EQ) van één mix. Zet je het op een mix, dan gaan de verschillen naar de console.") {
        HStack {
          TextField("Naam, bijv. \"Bas – Anna\"", text: $box.text).textFieldStyle(.roundedBorder).frame(maxWidth: 320)
            .onSubmit(save)
          Button("Bewaar \(here) als profiel", action: save).disabled(box.text.trimmingCharacters(in: .whitespaces).isEmpty)
        }
      }
      if c.profiles.isEmpty {
        Text("Nog geen profielen.").foregroundColor(Theme.dim)
      }
      ForEach(c.profiles) { p in
        Row {
          VStack(alignment: .leading, spacing: 2) {
            Text(p.name).fontWeight(.semibold)
            Text("van \(auxName(p.fromAux)) · \(p.groups) groepen · \(p.channelsOn) kanalen aan · \(ago(p.updated))")
              .font(.caption).foregroundColor(Theme.dim)
          }
          Spacer()
          Button("Zet op \(here)") {
            if confirm("Profiel \"\(p.name)\" op \(here) zetten?",
                       "De groepen van \(here) worden vervangen en niveaus, aan/uit, pan, master en EQ worden op de console gezet.",
                       ok: "Zet op \(here)") {
              c.applyProfile(p.id)
            }
          }
          .disabled(c.aux == nil)
          Button { if confirm("Profiel \"\(p.name)\" verwijderen?", ok: "Verwijder", destructive: true) { c.deleteProfile(p.id) } } label: {
            Image(systemName: "trash")
          }
          .help("Verwijderen")
        }
      }
    }
  }

  private func auxName(_ i: Int) -> String {
    model.client.console?.auxes.first { $0.index == i }?.name ?? "Aux \(i + 1)"
  }

  private func save() {
    let n = box.text.trimmingCharacters(in: .whitespaces)
    guard !n.isEmpty else { return }
    model.client.saveProfile(name: n)
    box.text = ""
  }
}

// MARK: - Telefoons

struct DevicesView: View {
  @Bindable var model: AppModel

  var body: some View {
    let c = model.client
    AdminPage {
      Card(title: "Telefoons", subtitle: "Een telefoon hoort bij één mix: de eerste die de muzikant kiest, of die je hier toewijst. Alleen jij wisselt of maakt los.") {
        if let link = model.monitorLink {
          HStack {
            Text("Monitor-app:").foregroundColor(Theme.dim)
            Text(link).textSelection(.enabled)
            Button { copy(link) } label: { Image(systemName: "doc.on.doc") }.help("Kopieer")
          }
        }
      }
      if c.devices.isEmpty {
        Text("Nog geen telefoons aangemeld.").foregroundColor(Theme.dim)
      }
      ForEach(c.devices) { d in DeviceRow(model: model, device: d) }
    }
  }
}

final class NameBox: ObservableObject {
  @Published var text: String
  init(_ t: String) { text = t }
}

struct DeviceRow: View {
  @Bindable var model: AppModel
  var device: DeviceInfo
  @StateObject private var box: NameBox

  init(model: AppModel, device: DeviceInfo) {
    self.model = model
    self.device = device
    _box = StateObject(wrappedValue: NameBox(device.name))
  }

  var body: some View {
    let c = model.client
    let mix = Binding<Int>(get: { device.aux ?? -1 }, set: { c.assignDevice(device.id, aux: $0 < 0 ? nil : $0) })
    Row {
      LED(color: device.online ? Theme.green : Color(hex: "#6b6e74"))
      TextField("Naam", text: $box.text)
        .textFieldStyle(.roundedBorder)
        .frame(width: 220)
        .onSubmit { rename() }
      Text(device.online ? "online" : ago(device.lastSeen)).font(.caption).foregroundColor(Theme.dim).frame(width: 110, alignment: .leading)
      Spacer()
      Picker("Mix", selection: mix) {
        Text("Los (kiest zelf)").tag(-1)
        ForEach(c.console?.auxes ?? []) { a in Text(a.name).tag(a.index) }
      }
      .frame(width: 220)
      Button { if confirm("\"\(device.name)\" vergeten?", "De telefoon meldt zich opnieuw aan als hij weer verbindt.", ok: "Vergeet", destructive: true) { c.forgetDevice(device.id) } } label: {
        Image(systemName: "trash")
      }
      .help("Vergeten")
    }
    .onChange(of: device.name) { _, n in box.text = n }
  }

  private func rename() {
    let n = box.text.trimmingCharacters(in: .whitespaces)
    if !n.isEmpty, n != device.name { model.client.renameDevice(device.id, n) }
  }
}

// MARK: - Bridge

struct BridgeStatusView: View {
  @Bindable var model: AppModel
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    let c = model.client
    AdminPage {
      if let b = c.bridgeStatus {
        HStack(alignment: .top, spacing: 16) {
          Card(title: "Bridge") {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
              GridRow { Text("Naam").foregroundColor(Theme.dim); Text(b.name) }
              GridRow { Text("Versie").foregroundColor(Theme.dim); Text(b.version) }
              GridRow { Text("Draait").foregroundColor(Theme.dim); Text(duration(b.uptimeSec)) }
              GridRow { Text("Verbonden").foregroundColor(Theme.dim); Text("\(b.clients) apps") }
              GridRow { Text("Pincode").foregroundColor(Theme.dim); Text(b.pinRequired ? "aan" : "uit — iedereen mag alles").foregroundColor(b.pinRequired ? Theme.text : Theme.amber) }
              GridRow { Text("Poorten").foregroundColor(Theme.dim); Text([b.httpPort.map { "HTTP \($0)" }, b.httpsPort.map { "HTTPS \($0)" }].compactMap { $0 }.joined(separator: " · ")) }
              GridRow { Text("LV1").foregroundColor(Theme.dim); Text(lv1Line(b.lv1)) }
            }
            HStack {
              Button("Toon log…") { openWindow(id: "log") }
              Button("Admin in de browser") { model.openAdmin() }
            }
          }
          Card(title: "Telefoons koppelen") {
            if let link = model.monitorLink {
              HStack(alignment: .top, spacing: 14) {
                if let qr = qrImage(link) {
                  Image(nsImage: qr).interpolation(.none).resizable().frame(width: 150, height: 150)
                    .padding(8).background(Color.white).cornerRadius(6)
                    .accessibilityLabel("QR-code naar \(link)")
                }
                VStack(alignment: .leading, spacing: 8) {
                  Text("Scan met de camera van de telefoon:").foregroundColor(Theme.dim)
                  Text(link).font(.system(size: 13, design: .monospaced)).textSelection(.enabled)
                  Button("Kopieer link") { copy(link) }
                  if b.httpsPort != nil, let ip = b.addresses.first, let p = b.httpPort {
                    Text("Certificaat installeren: http://\(ip):\(p)/setup").font(.caption).foregroundColor(Theme.dim).textSelection(.enabled)
                  }
                }
              }
            } else {
              Text("Geen netwerkadres bekend.").foregroundColor(Theme.dim)
            }
          }
          .frame(width: 400)
        }
        Card(title: "Verbindingen met de LV1", subtitle: "Eén verbinding per mix, net als elk MyMon-apparaat. Mix 1 blijft altijd open; andere sluiten 30 s na de laatste gebruiker.") {
          Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 6) {
            GridRow {
              ForEach(["Mix", "Status", "Poort", "Gebruikers", "Herverbonden", "Open sinds"], id: \.self) {
                Text($0).font(.caption.weight(.semibold)).foregroundColor(Theme.dim)
              }
            }
            ForEach(b.auxes, id: \.aux) { a in
              GridRow {
                Text(c.console?.auxes.first { $0.index == a.aux }?.name ?? "Aux \(a.aux + 1)")
                HStack(spacing: 6) { LED(color: a.status == "ready" ? Theme.green : Theme.amber); Text(a.status) }
                Text(a.port.map(String.init) ?? "–")
                Text("\(a.users)")
                Text("\(a.reconnects)").foregroundColor(a.reconnects > 0 ? Theme.amber : Theme.text)
                Text(duration(a.openForSec))
              }
            }
          }
          .font(.system(size: 12, design: .monospaced))
        }
      } else {
        Text("Wachten op de status van de bridge…").foregroundColor(Theme.dim)
      }
    }
  }

  private func lv1Line(_ l: Lv1Info) -> String {
    var s = "\(l.host)\(l.port.map { ":\($0)" } ?? "") · \(l.status)"
    if let v = l.version { s += " · \(v)" }
    if let sc = l.scene { s += " · scene \(sc)" }
    return s
  }
}

func duration(_ sec: Double) -> String {
  let s = Int(sec)
  if s < 60 { return "\(s) s" }
  if s < 3600 { return "\(s / 60) min" }
  return "\(s / 3600) u \(s % 3600 / 60) min"
}

func copy(_ text: String) {
  NSPasteboard.general.clearContents()
  NSPasteboard.general.setString(text, forType: .string)
}

func qrImage(_ text: String) -> NSImage? {
  let f = CIFilter.qrCodeGenerator()
  f.message = Data(text.utf8)
  f.correctionLevel = "M"
  guard let out = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else { return nil }
  let rep = NSCIImageRep(ciImage: out)
  let img = NSImage(size: rep.size)
  img.addRepresentation(rep)
  return img
}
