#!/bin/bash
# Bouwt de app en verpakt hem in een DMG om te delen (Apple Silicon, macOS 14+).
# Gebruik: npm run mac:dmg   → macos/build/LV1-Monitor-<versie>.dmg
# Niet bij Apple genotariseerd: de ontvanger opent hem de eerste keer via
# Systeeminstellingen → Privacy en beveiliging → "Open toch" (zie Read Me in de DMG).
set -euo pipefail
cd "$(dirname "$0")/.."

bash macos/build.sh

OUT=macos/build
VERSION="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' macos/Info.plist)"
DMG="$OUT/LV1-Monitor-$VERSION.dmg"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

echo "• DMG samenstellen"
cp -R "$OUT/LV1 Monitor.app" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
cat > "$STAGE/Read Me.txt" <<TXT
LV1 Monitor $VERSION — personal monitor mixes for Waves eMotion LV1

Requirements: a Mac with Apple Silicon (M1 or newer), macOS 14 or newer,
on the same network as the LV1.

Install
1. Drag "LV1 Monitor" to Applications.
2. Open it. macOS will say it can't check the app (it isn't notarized by Apple).
   Click Done, then go to System Settings → Privacy & Security, scroll down
   and click "Open Anyway". You only need to do this once.
3. Allow "Local Network" access when asked, otherwise it can't find the LV1.

Use
- Press ⌘, → Bridge: enter the LV1's IP address and press Start.
- Musicians open the address shown under the Bridge tab (or scan the QR code)
  on their phone and pick their mix.
- Test on a spare mix first. This is a free, unofficial tool, not made by Waves.
TXT

rm -f "$DMG"
hdiutil create -volname "LV1 Monitor $VERSION" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null
echo "Klaar: $DMG ($(du -h "$DMG" | cut -f1))"
