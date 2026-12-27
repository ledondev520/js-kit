#!/usr/bin/env bash
# The test for a Mac with Xcode, in Terminal or over ssh: makes every kind of icon from a small drawing and has
# Apple's actool compile them. A platform that Xcode has not installed is left out, and it says so.
#   /bin/bash test/mac.sh [folder that keeps the results]
set -u
PATH=$PATH:/opt/homebrew/bin:/usr/local/bin # over ssh, a Mac does not look there
cd "$(dirname "$0")/.." || exit 1
command -v node > /dev/null || { echo 'there is no node' >&2; exit 1; }
work=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/apple-icon-assets.XXXXXX")" && pwd -P)
trap 'rm -rf "$work"' EXIT
out=${1:-$work/out}
mkdir -p "$out"
failures=0 compiled=0
failed() { failures=$((failures + 1)); printf 'FAILED %s\n' "$1"; }

echo '== make and check'
npm run build > "$work/build.log" 2>&1 || { cat "$work/build.log"; exit 1; }
cat > "$work/art.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="30" fill="#ff4000"/></svg>
SVG
node dist/bin.js make "$work/art.svg" --background '#101820' --out "$out/App" --targets ios,macos,tvos,icon || exit 1
# A Watch app is a target with a catalog of its own. In one set with the Mac's sizes, actool warns about it.
node dist/bin.js make "$work/art.svg" --background '#101820' --out "$out/App/Watch" --targets watchos || exit 1
node dist/bin.js check "$out/App" || failed 'the check of its own icons'

# compile NAME SDK DEVICES OLDEST-SYSTEM SOURCE ICON
compile() {
  local name=$1 sdk=$2 oldest=$4 source=$5 icon=$6 into=$out/$1 device said
  local devices=()
  for device in $3; do devices+=(--target-device "$device"); done
  if ! xcrun --sdk "$sdk" --show-sdk-path > /dev/null 2>&1; then echo "== $name: not tested, Xcode has no $sdk here"; return; fi
  echo "== $name"
  mkdir -p "$into"
  said=$(xcrun actool "$source" --compile "$into" --platform "$sdk" "${devices[@]}" --minimum-deployment-target "$oldest" \
    --app-icon "$icon" --output-partial-info-plist "$into/partial.plist" --output-format human-readable-text \
    --errors --warnings --notices 2>&1) || failed "$name: actool ended with $?"
  printf '%s\n' "$said" > "$into/actool.log"
  # actool can end with 0 and still have complained.
  if grep -Eq 'com\.apple\.actool\.(document\.)?(errors|warnings)|(error|warning): ' "$into/actool.log"; then
    failed "$name: actool complains"
    cat "$into/actool.log"
  fi
  [ -s "$into/Assets.car" ] || failed "$name: there is no Assets.car"
  grep -q "${icon%% *}" "$into/partial.plist" || failed "$name: the property list does not name the icon"
  compiled=$((compiled + 1))
}
catalog=$out/App/Assets.xcassets
compile iPhone iphoneos 'iphone ipad' 17.0 "$catalog" AppIcon
compile Watch watchos watch 10.0 "$out/App/Watch/Assets.xcassets" AppIcon
compile Mac macosx mac 14.0 "$catalog" AppIcon
compile TV appletvos tv 17.0 "$catalog" 'App Icon & Top Shelf Image'
version=$(xcodebuild -version | sed -n 's/^Xcode \([0-9]*\).*/\1/p')
if [ "${version:-0}" -ge 26 ]; then
  compile 'Icon Composer for Mac' macosx mac 14.0 "$out/App/AppIcon.icon" AppIcon
  compile 'Icon Composer for iPhone' iphoneos 'iphone ipad' 17.0 "$out/App/AppIcon.icon" AppIcon
else
  echo '== Icon Composer: not tested, that needs Xcode 26'
fi

[ "$compiled" -gt 0 ] || failed 'nothing was compiled'
if [ "$failures" -eq 0 ]; then echo "all passed on macOS $(sw_vers -productVersion), Xcode $version"; else echo "$failures failed"; exit 1; fi
