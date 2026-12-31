# Credits and licences

NewTERM Tweaks is a source of JavaScript tweaks for [jinsb](https://github.com/34306/jinsb) by 34306. jinsb is not
included here and was not modified: this project only uses its source format (`source.json`, `tweaks/<name>/package.json`,
`tweaks/<name>/tweak.js`, built with `tools/make_source.py` from the jinsb repository).

## The tweaks

| Tweak | Idea from | Code |
|---|---|---|
| DockFlow | Drift by Antony .M, InfiniDock / Jax Riffle, CirDock | written from scratch for this source |
| SideDock | Solo by oakstheawesome, the iPhone Duo Home Screen | written from scratch for this source |
| Snowfall | Stella by yandevelop | written from scratch for this source |
| Bloom | Bloom by yandevelop | written from scratch for this source, original artwork (tools/gen_bloom_assets.py) |
| AniClock | AniTime by yandevelop, aniclock by charlie0129 | written from scratch for this source |

No code, animation or artwork of those tweaks was copied. Their names are used only to say where the ideas came from.

## AniClock packs

AniClock is this source's port of the AniTime idea: one picture per digit and a colon. Five packs travel with it.

### AniClock pack (the original aniclock art)

- Source: [charlie0129/aniclock](https://github.com/charlie0129/aniclock), folder `public/m-static` (0-9 and the colon).
- Artwork: pixel-art characters by 日下こかげ (Kusaka Kokage), Twitter/X [@K_KOKAGE](https://x.com/K_KOKAGE).
- **The original repository has no licence file, and its README says the digit pictures come from image boards and credit
  the artist. This artwork is therefore not public domain or CC0.** It is included in this personal source because it
  was asked for ("the real aniclock ... for variety"). If this source is ever made public or redistributed, confirm the
  artist's permission first, or remove the `AniClock` pack (the other four packs are CC0 and work without it).
- Files: `assets/raw/aniclock_original/` (originals) and `assets/gen/aniclock/AniClock/` (built).

### LCD and Prism packs (CC0)

- "Clock digits" by netzapps, OpenGameArt, 7 July 2018: <https://opengameart.org/content/clock-digits>
- Licence: CC0 1.0 Universal (public domain dedication, no attribution required; credited here as a courtesy).
- LCD uses the green digits and colon as published (black background made transparent). Prism is the same CC0 artwork
  recoloured per digit.
- Files: `assets/raw/oga/clock-digits/`, built into `assets/gen/aniclock/LCD/` and `Prism/`.

### Pixel pack (CC0)

- "Pixel Numbers" by Blackwolfdave, OpenGameArt, 31 October 2017: <https://opengameart.org/content/pixel-numbers>
- Licence: CC0 1.0 Universal. The blue row (row 4 of the left block) is used; its dark outline is turned white and the
  green sheet background is removed. The colon is drawn for this pack in the same style.
- Files: `assets/raw/oga/pixel-numbers/`, built into `assets/gen/aniclock/Pixel/`.

### Pop pack (CC0)

- "Animated digits as gifs" (grow-in set) by scl, OpenGameArt, 9 August 2019: <https://opengameart.org/content/animated-digits-as-gifs>
- Licence: CC0 1.0 Universal. The finished (last) frame of each GIF is used and recoloured white; the colon is drawn
  for this pack.
- Files: `assets/raw/oga/animated-digits/`, built into `assets/gen/aniclock/Pop/`.

## Snowfall and Bloom artwork

The snowflakes, soft dots, stars, snow bank (tools/gen_snow_assets.py) and the peony petals, lotus line art, halo,
sparkle and petal (tools/gen_bloom_assets.py) were drawn for this source with Pillow and are released under the same
terms as the rest of the source (see `README.md`).

## Icons

The source icon and the five tweak icons (tools/gen_icons.py) were drawn for this source. The AniClock icon contains
one of the original aniclock pictures described above; the others are original.

## Licences of the reusable parts

- This project's own code, artwork and documentation: MIT-0 (free to use, change and share, no attribution needed).
- The CC0 packs listed above: CC0 1.0 Universal, <https://creativecommons.org/publicdomain/zero/1.0/>
- The AniClock pack: not licensed for redistribution by its author; included for personal use on request.
