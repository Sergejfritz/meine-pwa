#!/usr/bin/env bash
# Baut die Wasserwaagen-APK ohne Gradle.
#   BUILD_TOOLS=<sdk>/build-tools/35.0.1 PLATFORM=<sdk>/platforms/android-34 \
#   KEYSTORE=key.jks KEYSTORE_PASS=… android/build.sh ausgabe.apk
# Den Keystore aufbewahren: Updates gehen nur mit demselben Schlüssel.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$here/..
out=$(realpath -m "${1:?Ausgabedatei fehlt}"); w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
mkdir -p "$w"/{assets/js,assets/css,gen,cls,dex}
cp "$root/wasserwage.html" "$root/manifest.json" "$root/icon-192.png" "$root/apple-touch-icon.png" "$w/assets/"
cp "$root"/js/{level,levelref,levelui,vial,store}.js "$w/assets/js/"
cp "$root/css/styles.css" "$w/assets/css/"
"$BUILD_TOOLS/aapt2" compile --dir "$here/res" -o "$w/res.zip"
"$BUILD_TOOLS/aapt2" link -I "$PLATFORM/android.jar" --manifest "$here/AndroidManifest.xml" \
  -A "$w/assets" --java "$w/gen" -o "$w/app.apk" "$w/res.zip"
find "$here/src" "$w/gen" -name '*.java' -print0 | xargs -0 javac -nowarn -source 11 -target 11 \
  -encoding UTF-8 -classpath "$PLATFORM/android.jar" -d "$w/cls"
find "$w/cls" -name '*.class' -print0 | xargs -0 "$BUILD_TOOLS/d8" --min-api 26 --lib "$PLATFORM/android.jar" --output "$w/dex"
(cd "$w/dex" && zip -qj "$w/app.apk" classes.dex)
"$BUILD_TOOLS/zipalign" -f 4 "$w/app.apk" "$out"
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS "$out"
"$BUILD_TOOLS/apksigner" verify "$out" && echo "Fertig: $out"
