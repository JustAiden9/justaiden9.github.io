# Bloom for jinsb · 2.1.0 beta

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
