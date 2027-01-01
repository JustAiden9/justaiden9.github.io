# Aiden's tweaks for jinsb

This source currently contains **Bloom** (notification lighting), **Drift** (live wallpapers selected in the Drift app) and **Drift Clips** (optional wake / lock transition videos for Drift).

## Drift

DriftLive (`io.github.justaiden9.drift`) follows the wallpaper applied in Drift. Drift writes `Library/Application Support/Drift/Active/manifest.json` in its own container; the tweak reads it, stages the files for SpringBoard and shows the wallpaper on the lock screen and/or home screen. Video loops use `AVQueuePlayer`; web pages and layered scenes use `WKWebView`. **Smart Pause** is on by default in jinsb's tweak settings and pauses a video loop while the display is off, Low Power Mode is on or an app covers the home screen; LPM and backlight state are polled on the 1 s tick without hooking SpringBoard's power/backlight callbacks. **Tilt parallax** is selected in Drift's Apply sheet for web and scene wallpapers and feeds gyroscope tilt into `window.driftTilt` (built into converted scenes; free-form web projects can define it).

1. Add https://justaiden9.github.io/ in jinsb → Sources.
2. Install **Drift** and enable it. For wake / lock transition clips, also install and enable **Drift Clips** (`io.github.justaiden9.driftclips`) from the same source, then tap **Inject** on the Log tab. Keep jinsb in the background.
3. In the Drift app, open a wallpaper and tap **Apply**. Changes apply within a second; no re-inject is needed.
4. Interactive HTML pages can be given touch input in Drift's Apply sheet. Leave it off for clocks and animations. Pick an **Unlock clip** and/or **Lock clip** under **Wake and lock clips** to play one-shot videos when unlocking and locking (Drift Clips required).

`source/tweaks/DriftLive/tweak.js` and `source/tweaks/DriftClips/tweak.js` are the tweaks. They were tested with a mocked jinsb bridge and the Drift payload generator; real SpringBoard delivery still needs a device test.

## Bloom for jinsb · 2.1.0 beta

An independent notification lighting tweak by Aiden inspired by [Bloom by yandevelop](https://havoc.app/package/bloom). This is a fresh implementation with vector paths and a separate package ID. No original Havoc package assets or previous NewTERM code are included.

## Camera animations

Bloom sends two clusters of translucent discs out from under the camera. Blossom opens three fans of petals with drifting points of light. Halo sweeps the camera outline and top corners. The effects are original interpretations based on the [Havoc gallery](https://havoc.app/package/bloom) and [iDownloadBlog’s coverage](https://www.idownloadblog.com/2024/04/13/bloom/). Timing is approximate. The web preview illustrates different color choices. On the phone your selected color applies to every effect.

## Install

Already on 2.0? Refresh Sources, update Bloom, restart jinsb and inject again. Existing animation preferences may persist. Choose **Bloom** in Animation. If automatic placement looks off, select Notch or Island under Camera shape.


1. Remove or disable the old Bloom 1.0. Add or refresh https://justaiden9.github.io/ in [jinsb](https://github.com/34306/jinsb) under Sources.
2. Get Bloom by Aiden (io.github.justaiden9.bloom). Enable it, close and reopen jinsb, then tap Inject.
3. Flip **Flip to test animation** either way. Choose Bloom, Blossom, Halo, Trace, Pulse or Echo and adjust color, time and passes. Line width applies to stroked shapes.
4. Test a new banner while unlocked and a new alert while locked. Check the jinsb log for the banner and list registration flags. Enable **Log animation triggers** to see which event ran. No message text is read.

## Verification and limits

Tested animation paths and Core Animation layers in an iPhone 14 simulator on iOS 27.2 with simulated notification callbacks. Real SpringBoard delivery through jinsb remains unverified. The two notification methods are private and can change. Notification list insertions can include quiet alerts. The optional locked backdrop is temporary and does not control screen wake or Focus. Colors are presets or a custom hex value.

## Build

Use the [jinsb source template](https://github.com/34306/jinsb/tree/7da18b57674285bae8eab8b77dc8bf51237888ea/source_template) layout in source/. With that revision of jinsb checked out beside this folder, run the following from the site root.

    python3 ../jinsb/tools/make_source.py source -o .
    node test.cjs

Bump the version in source/tweaks/Bloom/package.json before publishing changes. The site and native renderer share cameraArt() and lightPaths().
