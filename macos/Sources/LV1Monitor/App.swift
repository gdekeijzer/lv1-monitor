import AppKit
import SwiftUI

@main
struct LV1MonitorApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  private let model = AppModel.shared

  var body: some Scene {
    Window("LV1 Monitor", id: "main") {
      MainView(model: model)
    }
    .defaultSize(width: 1280, height: 720)
    .commands { AppCommands(model: model) }

    Window("Bridge Log", id: "log") {
      LogView(model: model)
    }
    .defaultSize(width: 760, height: 440)

    Settings {
      SettingsView(model: model)
    }
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ notification: Notification) {
    MainActor.assumeIsolated { AppModel.shared.launch() }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    MainActor.assumeIsolated { !AppModel.shared.settings.keepRunning }
  }

  /** Eerst de lokale bridge netjes stoppen (LV1-verbindingen sluiten, mDNS afmelden). */
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    MainActor.assumeIsolated {
      let model = AppModel.shared
      model.client.disconnect()
      guard model.process.isActive || model.process.phase == .stopping else { return .terminateNow }
      model.process.stop { sender.reply(toApplicationShouldTerminate: true) }
      return .terminateLater
    }
  }
}

struct AppCommands: Commands {
  let model: AppModel
  @Environment(\.openWindow) private var openWindow

  var body: some Commands {
    CommandGroup(replacing: .newItem) {
      Button("New Group…") { model.tab = .mixer; model.newGroup() }
        .keyboardShortcut("n", modifiers: .command)
        .disabled(model.client.aux == nil)
    }
    CommandGroup(before: .toolbar) {
      Toggle("Only Channels That Are On", isOn: Binding(get: { model.settings.hideOff }, set: { model.settings.hideOff = $0 }))
        .keyboardShortcut("o", modifiers: [.command, .shift])
      Divider()
      ForEach(Array(MainTab.allCases.enumerated()), id: \.element) { i, t in
        Button(t.rawValue) { model.tab = t }
          .keyboardShortcut(KeyEquivalent(Character(String(i + 1))), modifiers: [.command, .option])
      }
      Divider()
    }
    CommandGroup(after: .appSettings) {
      Button(model.process.isActive ? "Stop Local Bridge" : "Start Local Bridge") { model.toggleLocal() }
        .keyboardShortcut("b", modifiers: [.command, .shift])
      Button("Show Log") { openWindow(id: "log") }
        .keyboardShortcut("l", modifiers: [.command, .option])
    }
    CommandMenu("Mix") {
      let auxes = model.client.console?.auxes ?? []
      ForEach(Array(auxes.prefix(9).enumerated()), id: \.element.id) { i, a in
        Button((a.index == model.client.aux ? "✓ " : "") + a.name) { model.client.selectAux(a.index) }
          .keyboardShortcut(KeyEquivalent(Character(String(i + 1))), modifiers: .command)
      }
      if !auxes.isEmpty { Divider() }
      Button("Previous Mix") { model.client.stepAux(-1) }
        .keyboardShortcut("[", modifiers: .command)
        .disabled(auxes.isEmpty)
      Button("Next Mix") { model.client.stepAux(1) }
        .keyboardShortcut("]", modifiers: .command)
        .disabled(auxes.isEmpty)
      Divider()
      Button("EQ…") { model.tab = .mixer; model.showEq.toggle() }
        .keyboardShortcut("e", modifiers: .command)
        .disabled(model.client.aux == nil)
      Button("Name and Color…") { if let a = model.currentAux { model.mixLabelDraft = MixLabelDraft(a) } }
        .disabled(model.client.aux == nil)
      Button((model.client.master.muted ?? false) ? "Unmute Mix" : "Mute Mix") {
        model.client.setMute(!(model.client.master.muted ?? false))
      }
      .keyboardShortcut("m", modifiers: [.command, .shift])
      .disabled(model.client.aux == nil)
      Divider()
      Button("Open Admin in the Browser") { model.openAdmin() }
        .keyboardShortcut("a", modifiers: [.command, .shift])
      Button("Open Monitor App") { model.openMonitor() }
    }
  }
}
