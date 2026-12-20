import AppKit
import SwiftUI

/** Sleepstatus zonder hertekenen (SwiftUI's @State is een macro die alleen in Xcode werkt). */
final class DragBox: ObservableObject {
  var active = false
  var cur = 0.0
  var lastY: CGFloat = 0
}

/**
 * Fader zoals op een console: metalen knop met ribbels en gekleurde streep, zwarte gleuf,
 * dB-schaal (0 dB op driekwart). Slepen is relatief; ⌥ ingedrukt = 4× zo fijn; dubbelklik = 0 dB.
 */
struct FaderView: View {
  var value: Double
  var color: Color
  var label: String
  var dark = false
  var width: CGFloat = 76
  var height: CGFloat = 320
  var showScale = true
  var onChange: (Double, Bool) -> Void

  @StateObject private var drag = DragBox()

  private static let ticks: [Double] = [10, 5, 0, -5, -10, -20, -30, -40, -60, -144]
  private var top: CGFloat { 16 }
  private var travel: CGFloat { height - 32 }
  private var slotX: CGFloat { showScale ? width / 2 - 3 : width / 2 - 3 }

  var body: some View {
    let pos = FaderLaw.pos(value)
    ZStack(alignment: .topLeading) {
      Canvas { ctx, size in
        for d in Self.ticks {
          let y = top + (1 - FaderLaw.pos(d)) * travel
          let zero = d == 0
          var line = Path()
          line.move(to: CGPoint(x: slotX - 13, y: y))
          line.addLine(to: CGPoint(x: slotX + 19, y: y))
          ctx.stroke(line, with: .color(zero ? Color(hex: "#c8ccd2") : Color(hex: "#4a4e55")), lineWidth: 1)
          if showScale {
            let t = Text(d <= -144 ? "∞" : String(Int(abs(d))))
              .font(.system(size: 9, weight: .medium, design: .monospaced))
              .foregroundColor(zero ? Theme.text : Theme.faint)
            ctx.draw(t, at: CGPoint(x: slotX - 17, y: y), anchor: .trailing)
          }
        }
      }
      RoundedRectangle(cornerRadius: 3)
        .fill(Color(hex: "#050506"))
        .overlay(RoundedRectangle(cornerRadius: 3).stroke(Color.black, lineWidth: 1))
        .shadow(color: .white.opacity(0.06), radius: 0, y: 1)
        .frame(width: 6, height: height - 20)
        .offset(x: slotX, y: 10)
      FaderCap(color: color, dark: dark)
        .frame(width: 40, height: 60)
        .offset(x: slotX + 3 - 20, y: top + (1 - pos) * travel - 30)
    }
    .frame(width: width, height: height, alignment: .topLeading)
    .contentShape(Rectangle())
    .gesture(
      DragGesture(minimumDistance: 1)
        .onChanged { g in
          if !drag.active {
            drag.active = true
            drag.cur = pos
            drag.lastY = 0
          }
          let dy = g.translation.height - drag.lastY
          drag.lastY = g.translation.height
          let fine = NSEvent.modifierFlags.contains(.option) ? 0.25 : 1
          drag.cur = min(1, max(0, drag.cur - Double(dy / travel) * fine))
          onChange(FaderLaw.db(drag.cur), false)
        }
        .onEnded { _ in
          drag.active = false
          onChange(FaderLaw.db(drag.cur), true)
        }
    )
    .onTapGesture(count: 2) { onChange(0, true) }
    .accessibilityElement()
    .accessibilityLabel(label)
    .accessibilityValue(FaderLaw.format(value) + " dB")
    .accessibilityAdjustableAction { dir in
      let step = dir == .increment ? 0.02 : -0.02
      onChange(FaderLaw.db(min(1, max(0, pos + step))), true)
    }
  }
}

struct FaderCap: View {
  var color: Color
  var dark = false

  var body: some View {
    let metal = Gradient(stops: [
      .init(color: Color(hex: "#f4f5f6"), location: 0),
      .init(color: Color(hex: "#c9ccd1"), location: 0.18),
      .init(color: Color(hex: "#9da1a7"), location: 0.46),
      .init(color: Color(hex: "#55595f"), location: 0.5),
      .init(color: Color(hex: "#9da1a7"), location: 0.54),
      .init(color: Color(hex: "#c3c6cb"), location: 0.82),
      .init(color: Color(hex: "#e8e9eb"), location: 1),
    ])
    let black = Gradient(stops: [
      .init(color: Color(hex: "#4a4d52"), location: 0),
      .init(color: Color(hex: "#2b2d31"), location: 0.46),
      .init(color: Color(hex: "#0f1012"), location: 0.5),
      .init(color: Color(hex: "#2b2d31"), location: 0.54),
      .init(color: Color(hex: "#3a3d42"), location: 1),
    ])
    ZStack {
      RoundedRectangle(cornerRadius: 4)
        .fill(LinearGradient(gradient: dark ? black : metal, startPoint: .top, endPoint: .bottom))
      Canvas { ctx, size in
        var y: CGFloat = 6
        while y < size.height - 6 {
          if abs(y - size.height / 2) > 4 {
            var p = Path()
            p.move(to: CGPoint(x: 4, y: y))
            p.addLine(to: CGPoint(x: size.width - 4, y: y))
            ctx.stroke(p, with: .color(.black.opacity(dark ? 0.35 : 0.18)), lineWidth: 1)
            var q = Path()
            q.move(to: CGPoint(x: 4, y: y + 1))
            q.addLine(to: CGPoint(x: size.width - 4, y: y + 1))
            ctx.stroke(q, with: .color(.white.opacity(dark ? 0.08 : 0.35)), lineWidth: 1)
          }
          y += 4
        }
      }
      RoundedRectangle(cornerRadius: 1)
        .fill(color)
        .frame(height: 4)
        .padding(.horizontal, 3)
        .shadow(color: color, radius: 3)
    }
    .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.white.opacity(dark ? 0.15 : 0.6), lineWidth: 0.5))
    .shadow(color: .black.opacity(0.6), radius: 2, y: 2)
    .shadow(color: .black.opacity(0.45), radius: 8, y: 8)
  }
}

/** Pan-knop: verticaal slepen, dubbelklik = midden. −45 (L) … +45 (R). */
struct PanKnob: View {
  var value: Double
  var label: String
  var onChange: (Double, Bool) -> Void
  @StateObject private var drag = DragBox()

  var body: some View {
    VStack(spacing: 3) {
      Canvas { ctx, size in
        let c = CGPoint(x: size.width / 2, y: size.height / 2)
        var arc = Path()
        arc.addArc(center: c, radius: 16, startAngle: .degrees(135), endAngle: .degrees(405), clockwise: false)
        ctx.stroke(arc, with: .color(Color(hex: "#45484e")), lineWidth: 2)
        let a = Angle.degrees(270 + value / 45 * 135)
        var lit = Path()
        lit.addArc(center: c, radius: 16, startAngle: .degrees(270), endAngle: a, clockwise: value < 0)
        ctx.stroke(lit, with: .color(Theme.amber), lineWidth: 2)
        ctx.fill(Path(ellipseIn: CGRect(x: c.x - 11, y: c.y - 11, width: 22, height: 22)), with: .color(Color(hex: "#3b3e44")))
        ctx.stroke(Path(ellipseIn: CGRect(x: c.x - 11, y: c.y - 11, width: 22, height: 22)), with: .color(Color(hex: "#0c0d0f")), lineWidth: 1.5)
        var ind = Path()
        let r = a.radians
        ind.move(to: CGPoint(x: c.x + cos(r) * 4, y: c.y + sin(r) * 4))
        ind.addLine(to: CGPoint(x: c.x + cos(r) * 10, y: c.y + sin(r) * 10))
        ctx.stroke(ind, with: .color(.white), style: StrokeStyle(lineWidth: 2, lineCap: .round))
      }
      .frame(width: 36, height: 36)
      Text(value.rounded() == 0 ? "C" : (value < 0 ? "L" : "R") + String(Int(abs(value).rounded())))
        .font(.system(size: 10, weight: .medium, design: .monospaced))
        .foregroundColor(Theme.dim)
    }
    .frame(height: 50)
    .contentShape(Rectangle())
    .gesture(
      DragGesture(minimumDistance: 1)
        .onChanged { g in
          if !drag.active { drag.active = true; drag.cur = value; drag.lastY = 0 }
          let dy = g.translation.height - drag.lastY
          drag.lastY = g.translation.height
          drag.cur = min(45, max(-45, drag.cur - Double(dy) * 0.6))
          onChange(drag.cur.rounded(), false)
        }
        .onEnded { _ in
          drag.active = false
          onChange(drag.cur.rounded(), true)
        }
    )
    .onTapGesture(count: 2) { onChange(0, true) }
    .help("Pan: verticaal slepen, dubbelklik = midden")
    .accessibilityElement()
    .accessibilityLabel(label)
    .accessibilityValue(value.rounded() == 0 ? "midden" : (value < 0 ? "links " : "rechts ") + String(Int(abs(value))))
    .accessibilityAdjustableAction { dir in onChange(min(45, max(-45, value + (dir == .increment ? 5 : -5))), true) }
  }
}

/** Verlichte toets (ON, MUTE, SEL). */
struct LitKey: View {
  var title: String
  var lit: Bool
  var color: Color
  var width: CGFloat = 56
  var action: () -> Void

  var body: some View {
    Button(action: action) {
      Text(title)
        .font(.system(size: 10, weight: .bold))
        .tracking(0.8)
        .foregroundColor(lit ? Color(hex: "#111111") : Theme.faint)
        .frame(width: width, height: 26)
        .background(RoundedRectangle(cornerRadius: 4).fill(lit ? color : Theme.keyOff))
        .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.black, lineWidth: 1))
        .shadow(color: lit ? color.opacity(0.8) : .clear, radius: 5)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(lit ? .isSelected : [])
  }
}

/** Gekleurd naamveld bovenaan een strip. */
struct Scribble: View {
  var top: String
  var name: String
  var hex: String
  var width: CGFloat = 72
  var selected = false

  var body: some View {
    VStack(spacing: 2) {
      Text(top).font(.system(size: 10, weight: .semibold)).opacity(0.7)
      Text(name).font(.system(size: 13, weight: .bold)).lineLimit(1).minimumScaleFactor(0.7)
    }
    .foregroundColor(inkOn(hex))
    .frame(width: width, height: 44)
    .background(RoundedRectangle(cornerRadius: 4).fill(Color(hex: hex)))
    .overlay(RoundedRectangle(cornerRadius: 4).stroke(selected ? Color.white : .clear, lineWidth: 2))
    .shadow(color: selected ? Color(hex: hex).opacity(0.9) : .clear, radius: 7)
  }
}

/** Amber dB-venstertje. */
struct LCD: View {
  var text: String
  var width: CGFloat = 64

  var body: some View {
    Text(text)
      .font(.system(size: 12, weight: .semibold, design: .monospaced))
      .foregroundColor(Theme.lcd)
      .frame(width: width, height: 24)
      .background(RoundedRectangle(cornerRadius: 3).fill(Theme.lcdBack))
      .overlay(RoundedRectangle(cornerRadius: 3).stroke(Color.black, lineWidth: 1))
  }
}

/** Achtergrond van een strip. */
struct StripBack: ViewModifier {
  func body(content: Content) -> some View {
    content
      .padding(.vertical, 10)
      .background(RoundedRectangle(cornerRadius: 6).fill(Theme.strip))
      .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.white.opacity(0.05), lineWidth: 1))
      .shadow(color: .black.opacity(0.5), radius: 1, y: 1)
  }
}

/** Paneel met kop (GROEPEN, kanalen, MIX). */
struct Panel<Content: View, Trailing: View>: View {
  var title: String
  @ViewBuilder var trailing: () -> Trailing
  @ViewBuilder var content: () -> Content

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(title).font(.system(size: 11, weight: .bold)).tracking(1.1)
        Spacer(minLength: 12)
        trailing()
      }
      .foregroundColor(Theme.dim)
      content()
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .background(RoundedRectangle(cornerRadius: 10).fill(Theme.panel))
  }
}

/** Statuslampje. */
struct LED: View {
  var color: Color
  var body: some View {
    Circle().fill(color).frame(width: 8, height: 8).shadow(color: color, radius: 3)
  }
}
