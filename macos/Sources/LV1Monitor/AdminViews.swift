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
      Card(title: "Shows", subtitle: "A show stores the groups of all mixes and which phone belongs to which mix. Loading does not touch the console: the mix itself comes from the LV1 scene.") {
        if let active {
          HStack(spacing: 10) {
            LED(color: c.showDirty ? Theme.amber : Theme.green)
            Text("Active: \(active.name)").fontWeight(.semibold)
            if c.showDirty { Text("changed").font(.caption).foregroundColor(Theme.amber) }
            Spacer()
            Button("Save changes") { c.saveShow(id: active.id) }.disabled(!c.showDirty)
          }
        }
        HStack {
          TextField("Name of a new show", text: $box.text).textFieldStyle(.roundedBorder).frame(maxWidth: 320)
            .onSubmit(save)
          Button("Save as new show", action: save).disabled(box.text.trimmingCharacters(in: .whitespaces).isEmpty)
        }
      }
      if c.shows.isEmpty {
        Text("No shows yet.").foregroundColor(Theme.dim)
      }
      ForEach(c.shows) { s in
        Row {
          Image(systemName: s.id == c.activeShow ? "checkmark.circle.fill" : "circle").foregroundColor(s.id == c.activeShow ? Theme.green : Theme.faint)
          VStack(alignment: .leading, spacing: 2) {
            Text(s.name).fontWeight(.semibold)
            Text("\(s.groups) \(s.groups == 1 ? "group" : "groups") · \(s.devices) \(s.devices == 1 ? "phone" : "phones") · \(ago(s.updated))").font(.caption).foregroundColor(Theme.dim)
          }
          Spacer()
          Button(s.id == c.activeShow ? "Reload" : "Load") { load(s) }
          Button { if confirm("Delete show \"\(s.name)\"?", ok: "Delete", destructive: true) { c.deleteShow(s.id) } } label: {
            Image(systemName: "trash")
          }
          .help("Delete")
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
    let lost = model.client.showDirty ? "\n\nUnsaved changes will be lost." : ""
    if confirm("Load show \"\(s.name)\"?", "Groups and phone assignments will be replaced; the console itself does not change.\(lost)", ok: "Load") {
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
    let here = model.currentAux?.name ?? "this mix"
    AdminPage {
      Card(title: "Profiles", subtitle: "A profile stores the groups and the mix settings (levels, on/off, pan, master, EQ) of one mix. When you apply it to a mix, the differences are sent to the console.") {
        HStack {
          TextField("Name, e.g. \"Bass – Anna\"", text: $box.text).textFieldStyle(.roundedBorder).frame(maxWidth: 320)
            .onSubmit(save)
          Button("Save \(here) as profile", action: save).disabled(box.text.trimmingCharacters(in: .whitespaces).isEmpty)
        }
      }
      if c.profiles.isEmpty {
        Text("No profiles yet.").foregroundColor(Theme.dim)
      }
      ForEach(c.profiles) { p in
        Row {
          VStack(alignment: .leading, spacing: 2) {
            Text(p.name).fontWeight(.semibold)
            Text("from \(auxName(p.fromAux)) · \(p.groups) \(p.groups == 1 ? "group" : "groups") · \(p.channelsOn) channels on · \(ago(p.updated))")
              .font(.caption).foregroundColor(Theme.dim)
          }
          Spacer()
          Button("Apply to \(here)") {
            if confirm("Apply profile \"\(p.name)\" to \(here)?",
                       "The groups of \(here) will be replaced, and levels, on/off, pan, master and EQ will be set on the console.",
                       ok: "Apply to \(here)") {
              c.applyProfile(p.id)
            }
          }
          .disabled(c.aux == nil)
          Button { if confirm("Delete profile \"\(p.name)\"?", ok: "Delete", destructive: true) { c.deleteProfile(p.id) } } label: {
            Image(systemName: "trash")
          }
          .help("Delete")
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
      Card(title: "Phones", subtitle: "A phone belongs to one mix: the first one the musician chooses, or the one you assign here. Only you can change or release it.") {
        if let link = model.monitorLink {
          HStack {
            Text("Monitor app:").foregroundColor(Theme.dim)
            Text(link).textSelection(.enabled)
            Button { copy(link) } label: { Image(systemName: "doc.on.doc") }.help("Copy")
          }
        }
      }
      if c.devices.isEmpty {
        Text("No phones registered yet.").foregroundColor(Theme.dim)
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
      TextField("Name", text: $box.text)
        .textFieldStyle(.roundedBorder)
        .frame(width: 220)
        .onSubmit { rename() }
      Text(device.online ? "online" : ago(device.lastSeen)).font(.caption).foregroundColor(Theme.dim).frame(width: 110, alignment: .leading)
      Spacer()
      Picker("Mix", selection: mix) {
        Text("Unassigned (chooses itself)").tag(-1)
        ForEach(c.console?.auxes ?? []) { a in Text(a.name).tag(a.index) }
      }
      .frame(width: 220)
      Button { if confirm("Forget \"\(device.name)\"?", "The phone registers again the next time it connects.", ok: "Forget", destructive: true) { c.forgetDevice(device.id) } } label: {
        Image(systemName: "trash")
      }
      .help("Forget")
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
              GridRow { Text("Name").foregroundColor(Theme.dim); Text(b.name) }
              GridRow { Text("Version").foregroundColor(Theme.dim); Text(b.version) }
              GridRow { Text("Uptime").foregroundColor(Theme.dim); Text(duration(b.uptimeSec)) }
              GridRow { Text("Connected").foregroundColor(Theme.dim); Text("\(b.clients) apps") }
              GridRow { Text("PIN").foregroundColor(Theme.dim); Text(b.pinRequired ? "on" : "off — anyone has full access").foregroundColor(b.pinRequired ? Theme.text : Theme.amber) }
              GridRow { Text("Ports").foregroundColor(Theme.dim); Text([b.httpPort.map { "HTTP \($0)" }, b.httpsPort.map { "HTTPS \($0)" }].compactMap { $0 }.joined(separator: " · ")) }
              GridRow { Text("LV1").foregroundColor(Theme.dim); Text(lv1Line(b.lv1)) }
            }
            HStack {
              Button("Show Log…") { openWindow(id: "log") }
              Button("Admin in the Browser") { model.openAdmin() }
            }
          }
          Card(title: "Connect phones") {
            if let link = model.monitorLink {
              HStack(alignment: .top, spacing: 14) {
                if let qr = qrImage(link) {
                  Image(nsImage: qr).interpolation(.none).resizable().frame(width: 150, height: 150)
                    .padding(8).background(Color.white).cornerRadius(6)
                    .accessibilityLabel("QR code for \(link)")
                }
                VStack(alignment: .leading, spacing: 8) {
                  Text("Scan with the phone's camera:").foregroundColor(Theme.dim)
                  Text(link).font(.system(size: 13, design: .monospaced)).textSelection(.enabled)
                  Button("Copy Link") { copy(link) }
                  if b.httpsPort != nil, let ip = b.addresses.first, let p = b.httpPort {
                    Text("Install the certificate: http://\(ip):\(p)/setup").font(.caption).foregroundColor(Theme.dim).textSelection(.enabled)
                  }
                }
              }
            } else {
              Text("No network address known.").foregroundColor(Theme.dim)
            }
          }
          .frame(width: 400)
        }
        Card(title: "Connections to the LV1", subtitle: "One connection per mix, just like every MyMon device. Mix 1 always stays open; the others close 30 s after the last user.") {
          Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 6) {
            GridRow {
              ForEach(["Mix", "Status", "Port", "Users", "Reconnects", "Open for"], id: \.self) {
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
        Text("Waiting for the bridge status…").foregroundColor(Theme.dim)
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
  return "\(s / 3600) h \(s % 3600 / 60) min"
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
