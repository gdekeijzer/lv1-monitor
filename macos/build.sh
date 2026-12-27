#!/bin/bash
# Bouwt "LV1 Monitor.app": de SwiftUI-app met de bridge, de web-apps en Node.js erin.
# Gebruik: npm run mac   (daarna: open "macos/build/LV1 Monitor.app")
set -euo pipefail
cd "$(dirname "$0")/.."

OUT=macos/build
APP="$OUT/LV1 Monitor.app"
RES="$APP/Contents/Resources"

echo "• web-apps bouwen"
npx vite build --logLevel warn
echo "• bridge bundelen"
node macos/bundle-bridge.ts "$OUT/bridge/main.mjs"
echo "• Swift-app bouwen"
swift build -c release --package-path macos 2>&1 | grep -v "search path .* not found" || true
BIN="$(swift build -c release --package-path macos --show-bin-path)/LV1Monitor"
[ -x "$BIN" ] || { echo "Swift-build mislukt"; exit 1; }

echo "• app samenstellen"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$RES/bridge"
cp "$BIN" "$APP/Contents/MacOS/LV1Monitor"
strip -S -x "$APP/Contents/MacOS/LV1Monitor"   # geen bouwpaden van deze Mac meesturen
cp macos/Info.plist "$APP/Contents/Info.plist"
cp "$OUT/bridge/main.mjs" "$RES/bridge/main.mjs"
cp -R web/dist "$RES/bridge/web"
cp LICENSE THIRD-PARTY-NOTICES.txt "$RES/"

# Node.js meenemen, alleen voor deze processorarchitectuur (scheelt de helft).
NODE="$(command -v node)"
ARCH="$(uname -m)"
if [ "$(lipo -archs "$NODE" | wc -w)" -gt 1 ]; then
  lipo "$NODE" -thin "$ARCH" -output "$RES/node"
else
  cp "$NODE" "$RES/node"
fi
chmod +x "$RES/node"

# Ad-hoc ondertekenen (geen Apple Developer-account nodig; draait op deze Mac).
codesign --force --sign - "$RES/node"
codesign --force --sign - "$APP"
echo "Klaar: $APP"
