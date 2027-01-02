# Aiden's tweaks for jinsb

[Browse all tweaks](https://justaiden9.github.io/) or add `https://justaiden9.github.io/` in **jinsb → Sources**. Install a tweak, enable it in **Tweaks**, restart jinsb and tap **Inject** on the Log tab.

| Tweak | What it does |
| --- | --- |
| <img src="icons/io.github.justaiden9.bloom.png" width="40" alt=""> **Bloom** | Lights up the camera cutout for notifications. [Preview the animations](https://justaiden9.github.io/bloom.html) |
| <img src="icons/io.github.justaiden9.cove.png" width="40" alt=""> **Cove** | Fluid OLED Dynamic Notch for notched iPhones with Now Playing, Notifications, System HUDs, Flashlight and Quick Shelf. [Interactive preview](https://justaiden9.github.io/cove.html) |
| <img src="icons/io.github.justaiden9.drift.png" width="40" alt=""> **Drift** | Plays live wallpapers on the Lock Screen and Home Screen. |
| <img src="icons/io.github.justaiden9.driftclips.png" width="40" alt=""> **Drift Clips** | Plays lock and unlock videos. Requires Drift. |
| <img src="icons/io.github.justaiden9.snowfall.png" width="40" alt=""> **Snowfall** | Snow falls on the Lock Screen and Home Screen, with adjustable speed, wind and flake size. |

## Cove

Cove 2.0 (`io.github.justaiden9.cove`) brings an everyday, Apple-fluid Dynamic Notch experience built natively for notched iPhones (iPhone X through base iPhone 14). Mounted at SpringBoard's interactive window level (`1101`) with a `UIView`-backed pure-OLED `#000000` surface, gliding concave top-corner ears, continuous bottom corners and real UIKit spring pop-in/pop-out physics (`UIView.animateWithDuration:usingSpringWithDamping:` with scalar `CASpringAnimation` fallback):

- **Always-ready Notch Handle**: tap the subtle pill handle right below the hardware cutout anytime (or pull down) to spring open the 4-tab Cove Hub (**Now**, **Timer**, **Controls**, **Customize**).
- **Live Countdown Timer**: 1m–30m presets, live amber countdown ticking in the compact notch chin (keeping status bar clock & battery untouched), Pause / `+1 min` / Cancel controls, and a pulsing **Timer Done** alarm banner.
- **Now Playing**: compact album art + animated equalizer bars with **swipe left/right to skip tracks**; tap to expand a full playback card with live progress bar, Previous / Play-Pause / Next, Volume `−`/`+`, and one-tap app jump.
- **Everyday Controls & Live Customizer**: real screen **Brightness** stops (`25%–100%`), **Flashlight** toggle & 4-step dimmer, **Silent / Ring**, **Screenshot**, **Lock**, plus a `⚙` Customize tab to tune Idle Handle/Hidden, Accent color, Spring feel, and Width/Drop live right on the notch.
- **System HUDs & Notch Notifications**: Volume bar, Charging & Low Battery, Low Power Mode, Silent/Ring bell shake, AirPods/Bluetooth audio route, Unlock padlock, and interactive notch notification banners (tap to open, long-press to expand, swipe up to dismiss).

1. Add https://justaiden9.github.io/ in jinsb → Sources.
2. Install or update **Cove** (`2.0.0`), keep **Stay without jinsb** enabled, enable Cove and tap **Inject**.
3. Tap the subtle handle below your notch to open Cove, or use **Preview demo** + **Flip to preview Cove** in settings.

`source/tweaks/Cove/tweak.js` is the tweak; `cove.html` shares its geometry and spring functions for browser preview. Verified with `node test-cove.cjs` against both resident (`newClass` + `callback`) and fallback mocked SpringBoard runtimes.

## Drift

DriftLive (`io.github.justaiden9.drift`) follows the wallpaper applied in Drift. Drift writes `Library/Application Support/Drift/Active/manifest.json` in its own container; the tweak reads it, stages the files for SpringBoard and shows the wallpaper on the lock screen and/or home screen. Video loops use `AVQueuePlayer`; web pages and layered scenes use `WKWebView`. **Smart Pause** is on by default in jinsb's tweak settings and pauses a video loop while the display is off, Low Power Mode is on or an app covers the home screen; LPM and backlight state are polled on the 1 s tick without hooking SpringBoard's power/backlight callbacks. Video loops and wake/lock clips mix with other apps' audio, even when Play sound is off, so music and Picture in Picture (such as YouTube) keep playing when the Home Screen appears. **Tilt parallax** is selected in Drift's Apply sheet for web and scene wallpapers and feeds gyroscope tilt into `window.driftTilt` (built into converted scenes; free-form web projects can define it).

1. Add https://justaiden9.github.io/ in jinsb → Sources.
2. Install **Drift** and enable it. For wake / lock transition clips, also install and enable **Drift Clips** (`io.github.justaiden9.driftclips`) from the same source, then tap **Inject** on the Log tab. Keep jinsb in the background.
3. In the Drift app, open a wallpaper and tap **Apply**. Changes apply within a second; no re-inject is needed.
4. Interactive HTML pages can be given touch input in Drift's Apply sheet. Leave it off for clocks and animations. Pick an **Unlock clip** and/or **Lock clip** under **Wake and lock clips** to play one-shot videos when unlocking and locking (Drift Clips required).

`source/tweaks/DriftLive/tweak.js` and `source/tweaks/DriftClips/tweak.js` are the tweaks. They were tested with a mocked jinsb bridge and the Drift payload generator; real SpringBoard delivery still needs a device test.

## Snowfall

Snowfall (`io.github.justaiden9.snowfall`) renders depth-layered Core Animation snowflakes natively on the Lock Screen (`CSCoverSheetView` inside `SBCoverSheetWindow`) and Home Screen (`SBRootFolderView` inside `SBHomeScreenWindow`) so snow stays visible while locked, moves smoothly with the Cover Sheet and never appears on top of apps. Snow gradually piles up in sculpted snowdrifts on the Dock (`SBDockView`) and Home Screen app icons and widgets (`SBIconView`, placed above the icon artwork and behind notification badges), while gyroscope gravity (`CMMotionManager`) redirects snowfall along real-world tilt, shifts 3D depth parallax as you move your phone, and lets you shake or flip your iPhone to swirl the snow and shed snowdrifts so fresh snow builds back up. Settings in jinsb: **Show Snow On** (Both, Lock Screen or Home Screen), **Snowflake** (Snowflake, Soft Dot or Star), **Colour** (White, Ice, Pink or Gold), **Snowfall density**, **Speed (%)**, **Wind (negative = left)**, **Flake size (%)**, **Home Screen: In front of icons**, **Pile up on dock & apps** and **Gyroscope gravity & tilt**.

1. Add https://justaiden9.github.io/ in jinsb → Sources.
2. Install **Snowfall**, enable it, then tap **Inject** on the Log tab. Keep jinsb in the background.
3. Adjust density, speed, wind, flake size, pileup and gyroscope settings in jinsb; snow updates cleanly after changes.

`source/tweaks/Snowfall/tweak.js` is the tweak. Flakes are drawn with shared cached `UIBezierPath` / `CAShapeLayer` buckets at native display scale inside three rotated depth-band layers. It was tested with `node test-snowfall.cjs` against a mocked jinsb bridge; real SpringBoard delivery still needs a device test.

## Bloom for jinsb · 2.3.0

An independent notification lighting tweak by Aiden inspired by [Bloom by yandevelop](https://havoc.app/package/bloom). This is a fresh implementation with vector paths and a separate package ID. No original Havoc package assets or previous NewTERM code are included.

### Animations

- **Bloom**: mirror-symmetric translucent bokeh discs emerge from underneath the center of the notch (or Dynamic Island), wave outward along the bottom edge, curl up around both corners into the status-bar ears, and float up past the top bezel as they dissipate.
- **Pulse**: full closed screen outline hugging the exact notch contour and display corners, breathing smoothly twice per pass.
- **Outline**: a crisp single segment racing clockwise all the way around the screen border and notch.
- **Symmetric**: splits from the bottom-center of the notch, wraps down both edges until the entire screen border is lit, then retracts cleanly from notch-center to bottom-center.
- **Contrary**: two opposing 180°-offset arcs orbiting clockwise continuously around the full perimeter.
- **Blossom** & **Halo**: unfolding floral petals with sparkles, and a glowing notch/corner halo sweep.

### Install

Already on 2.2? Refresh Sources, update Bloom, restart jinsb and inject again. Existing animation preferences may persist (legacy `Trace` and `Echo` selections map cleanly to `Symmetric` and `Contrary`). If automatic placement looks off, select Notch or Island under Camera shape.


1. Remove or disable the old Bloom 1.0. Add or refresh https://justaiden9.github.io/ in [jinsb](https://github.com/34306/jinsb) under Sources.
2. Get Bloom by Aiden (io.github.justaiden9.bloom). Enable it, close and reopen jinsb, then tap Inject.
3. Flip **Flip to test animation** either way. Choose Bloom, Pulse, Outline, Symmetric, Contrary, Blossom or Halo and adjust color (default **App Icon** automatically matches the notifying app), time, passes, line width and **Black lock screen**.
4. Test a new banner while unlocked and a new alert while locked. Check the jinsb log for the banner and list registration flags. Enable **Log animation triggers** to see which event ran. No message text is read.

### Verification and limits

Tested animation paths and Core Animation layers in an iPhone 14 simulator on iOS 27.2 with simulated notification callbacks. Real SpringBoard delivery through jinsb remains unverified. The two notification methods are private and can change. Notification list insertions can include quiet alerts. The optional locked backdrop is temporary and does not control screen wake or Focus. Colors are presets or a custom hex value.

## Website and icons

The catalog loads `repo.json` over HTTP. Run `python3 -m http.server 8000` here and open <http://localhost:8000/> to preview it. New packages use their manifest descriptions unless you add custom notes in `index.html`.

Edit `source/mark.svg` or a tweak’s `icon.svg`, then run `sh render-icons.sh` with Node and librsvg installed to refresh the source and published PNGs.

## Build

Use the [jinsb source template](https://github.com/34306/jinsb/tree/7da18b57674285bae8eab8b77dc8bf51237888ea/source_template) layout in source/. With that revision of jinsb checked out beside this folder, run the following from the site root.

    python3 ../jinsb/tools/make_source.py source -o .
    node test.cjs
    node test-cove.cjs
    node test-snowfall.cjs

Bump the version in source/tweaks/Bloom/package.json before publishing changes. The site and native renderer share cameraArt() and lightPaths().
