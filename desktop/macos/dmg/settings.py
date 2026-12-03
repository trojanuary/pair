# dmgbuild settings for the PairedX installer window. The Mac workflow runs, from desktop/macos:
#   dmgbuild -s dmg/settings.py -D app=dist/PairedX-darwin-arm64/PairedX.app PairedX dist/PairedX-mac-arm64.dmg
# dmg/make-background.py draws the background; the window size and icon spots below match it.
files = [defines["app"]]
symlinks = {"Applications": "/Applications"}
# No hide_extensions: it stores a Finder flag on the app that breaks strict signature checks. Finder hides ".app" anyway.
icon = "icon.icns"
background = "dmg/background.png"   # dmgbuild adds background@2x.png for Retina screens
window_rect = ((200, 120), (640, 420))
icon_size = 128
text_size = 14
icon_locations = {"PairedX.app": (170, 140), "Applications": (470, 140)}
