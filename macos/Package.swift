// swift-tools-version:5.10
// Native macOS-app (SwiftUI). Bouwen: `npm run mac` (zie build.sh); Xcode is niet nodig.
import PackageDescription

let package = Package(
  name: "LV1Monitor",
  platforms: [.macOS(.v14)],
  targets: [
    .executableTarget(name: "LV1Monitor", path: "Sources/LV1Monitor"),
  ]
)
