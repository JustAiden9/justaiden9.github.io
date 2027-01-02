// Shared geometry for Core Animation and the web preview.
const BEZIER_K = 0.55228475;

function notchMetrics(w, format, wide) {
  const island = format === "Island", flat = format === "Flat";
  if (flat) return { island: false, flat: true, notch: false, nh: Math.min(w * 0.24, 96), ny: 0 };
  if (island) return { island: true, flat: false, notch: false, nh: Math.min(w * 0.165, 63), ny: 48 };
  const nh = wide ? Math.min(104, w * 0.268) : Math.min(81, w * 0.21);
  const ny = wide ? 30 : 33;
  return { island: false, flat: false, notch: true, nh, ny };
}

// Clockwise closed perimeter path hugging the screen corners and exact notch
// contour. Starts on the left edge at startYFrac and traces `laps` full loops.
function perimeterPath(w, h, radius, notch, pad, nh, ny, startYFrac, laps) {
  const cx = w / 2, k = BEZIER_K;
  const r = Math.max(6, Math.min(radius - pad, (w - 2 * pad) * 0.45, (h - 2 * pad) * 0.45));
  const yMin = pad + r, yMax = Math.max(yMin, h - pad - r);
  const startY = yMin + (yMax - yMin) * startYFrac;
  const path = [[pad, startY]];
  for (let lap = 0; lap < laps; lap++) {
    path.push([pad, pad + r]);
    path.push([pad, pad + r * (1 - k), pad + r * (1 - k), pad, pad + r, pad]);
    if (notch) {
      const nx = Math.min(nh + pad, Math.max(16, cx - pad - r - 8));
      const nBot = ny + pad;
      const fTop = Math.min(6, Math.max(2, (cx - pad - r - nx) * 0.45));
      const rBot = Math.min(17, Math.max(4, (nBot - pad - fTop) * 0.88));
      path.push([cx - nx - fTop, pad]);
      path.push([cx - nx - fTop * (1 - k), pad, cx - nx, pad + fTop * (1 - k), cx - nx, pad + fTop]);
      path.push([cx - nx, nBot - rBot]);
      path.push([cx - nx, nBot - rBot * (1 - k), cx - nx + rBot * (1 - k), nBot, cx - nx + rBot, nBot]);
      path.push([cx + nx - rBot, nBot]);
      path.push([cx + nx - rBot * (1 - k), nBot, cx + nx, nBot - rBot * (1 - k), cx + nx, nBot - rBot]);
      path.push([cx + nx, pad + fTop]);
      path.push([cx + nx, pad + fTop * (1 - k), cx + nx + fTop * (1 - k), pad, cx + nx + fTop, pad]);
    }
    path.push([w - pad - r, pad]);
    path.push([w - pad - r * (1 - k), pad, w - pad, pad + r * (1 - k), w - pad, pad + r]);
    path.push([w - pad, h - pad - r]);
    path.push([w - pad, h - pad - r * (1 - k), w - pad - r * (1 - k), h - pad, w - pad - r, h - pad]);
    path.push([pad + r, h - pad]);
    path.push([pad + r * (1 - k), h - pad, pad, h - pad - r * (1 - k), pad, h - pad - r]);
    path.push([pad, startY]);
  }
  return path;
}

// Border animations matching OG Bloom: Pulse, Outline, Symmetric, Contrary.
// Legacy names ("Trace", "Echo") map cleanly so upgraded prefs never break.
function lightPaths(w, h, radius, notch, style, weight, wide) {
  const mode = style === "Trace" ? "Symmetric" : style === "Echo" ? "Contrary" : style;
  const cx = w / 2, k = BEZIER_K;
  const pad = 2.5 + weight / 2;
  const r = Math.max(6, Math.min(radius - pad, (w - 2 * pad) * 0.45, (h - 2 * pad) * 0.45));
  const { nh, ny } = notchMetrics(w, notch ? "Notch" : "Flat", wide);

  if (mode === "Pulse") {
    // Full closed perimeter breathing smoothly twice per pass.
    const path = perimeterPath(w, h, radius, notch, pad, nh, ny, 0.5, 1);
    return [{
      path,
      times: [0, 0.12, 0.24, 0.36, 0.48, 0.60, 0.72, 0.86, 1],
      opacity: [0, 0.55, 0.94, 0.58, 0.26, 0.64, 1, 0.48, 0],
      start: null, end: null, width: weight, strength: 1
    }];
  }

  if (mode === "Outline") {
    // Single constant-length beam racing clockwise around the full perimeter.
    const path = perimeterPath(w, h, radius, notch, pad, nh, ny, 0.80, 2);
    const seg = 0.072; // ~14.4% of one full perimeter lap
    const times = [0, 0.08, 0.92, 1];
    return [{
      path, times,
      opacity: [0, 1, 1, 0],
      start: times.map(t => t * 0.5),
      end: times.map(t => t * 0.5 + seg),
      width: weight, strength: 1
    }];
  }

  if (mode === "Contrary") {
    // Two opposing 180-degree-offset arcs orbiting clockwise continuously.
    const path = perimeterPath(w, h, radius, notch, pad, nh, ny, 0.14, 2);
    const seg = 0.11; // ~22% of one full perimeter lap per arc
    const times = [0, 0.08, 0.92, 1];
    return [0, 0.25].map(phase => ({
      path, times,
      opacity: [0, 1, 1, 0],
      start: times.map(t => phase + t * 0.5),
      end: times.map(t => phase + t * 0.5 + seg),
      width: weight, strength: 1
    }));
  }

  // Symmetric: splits from bottom-center of notch down both halves to meet at
  // bottom-center (lighting 100% of the border), then retracts from notch-center.
  const output = [];
  for (const sign of [-1, 1]) {
    const x = d => cx + sign * d;
    const edge = cx - pad, a = edge - r;
    const path = [];
    if (notch) {
      const nx = Math.min(nh + pad, Math.max(16, edge - r - 8));
      const nBot = ny + pad;
      const fTop = Math.min(6, Math.max(2, (edge - r - nx) * 0.45));
      const rBot = Math.min(17, Math.max(4, (nBot - pad - fTop) * 0.88));
      path.push([cx, nBot], [x(nx - rBot), nBot],
        [x(nx - rBot * (1 - k)), nBot, x(nx), nBot - rBot * (1 - k), x(nx), nBot - rBot],
        [x(nx), pad + fTop],
        [x(nx), pad + fTop * (1 - k), x(nx + fTop * (1 - k)), pad, x(nx + fTop), pad]);
    } else {
      path.push([cx, pad]);
    }
    path.push([x(a), pad],
      [x(edge - r * (1 - k)), pad, x(edge), pad + r * (1 - k), x(edge), pad + r],
      [x(edge), h - pad - r],
      [x(edge), h - pad - r * (1 - k), x(edge - r * (1 - k)), h - pad, x(a), h - pad],
      [cx, h - pad]);
    output.push({
      path,
      times: [0, 0.03, 0.48, 0.52, 0.97, 1],
      opacity: [0, 1, 1, 1, 1, 0],
      start: [0, 0, 0, 0.02, 0.96, 1],
      end: [0, 0.05, 1, 1, 1, 1],
      width: weight, strength: 1
    });
  }
  return output;
}

// Shapes use local coordinates around their own animation pivot.
// The browser preview and native layers consume the same keyframes.
function cameraArt(w, format, style, weight, wide) {
  const cx = w / 2, k = BEZIER_K;
  const { island, flat, nh, ny } = notchMetrics(w, format, wide);
  const base = ny;
  const span = nh;
  const items = [];

  if (style === "Bloom") {
    // Signature OG Bloom wave: mirror-symmetric translucent bokeh discs emerge
    // as a unified center cluster underneath the notch, billow outward along
    // the notch underside in varied overlapping sizes, curl UP around both
    // notch corners into the status-bar ears, and float up past the top bezel
    // as they dissipate.
    // Sorted back-to-front by shade so soft halo discs layer behind bright heroes.
    // [radius, drop, earOut, earYOff, delay, dur, alpha, shade]
    const seeds = [
      // Soft translucent outer halo & trailing wisps (shade 0)
      [21, 16, 22,  6, 0.00, 0.61, 0.16, 0],
      [23, 22, 26,  9, 0.10, 0.62, 0.20, 0],
      [20, 18, 19,  5, 0.21, 0.62, 0.18, 0],
      [21, 15, 22,  4, 0.33, 0.63, 0.16, 0],
      // Billowy mid-body overlapping circles with scalloped vertical variety (shade 1)
      [17, 10, 14,  2, 0.03, 0.61, 0.36, 1],
      [20, 19, 20,  5, 0.14, 0.62, 0.42, 1],
      [16,  9, 13,  1, 0.24, 0.62, 0.38, 1],
      [19, 16, 18,  3, 0.35, 0.62, 0.40, 1],
      // Vivid bright front hero discs (shades 2 & 3)
      [15,  7, 10,  0, 0.06, 0.60, 0.54, 2],
      [19, 16, 16,  2, 0.18, 0.61, 0.66, 2],
      [18, 12, 13,  0, 0.28, 0.62, 0.72, 3],
      [20, 13, 16, -1, 0.38, 0.60, 0.78, 3]
    ];
    const wp = [0, 0.12, 0.26, 0.42, 0.57, 0.70, 0.82, 0.91, 1];
    const scCurve = [0.34, 0.84, 0.98, 1.04, 1.02, 0.98, 0.94, 0.88, 0.78];
    const opCurve = [0, 0.76, 1.00, 1.00, 1.00, 0.96, 0.74, 0.30, 0];

    for (const [r, drop, earOut, earYOff, delay, dur, alpha, shade] of seeds) {
      const earScale = Math.min(1, Math.max(0.55, (w / 2 - nh - 18) / 56));
      const eo = earOut * earScale;
      const dxs = island
        ? [0, 0.04 * nh, 0.30 * nh, 0.72 * nh, nh + 10 + eo * 0.48, nh + 19 + eo * 0.82, nh + 23 + eo * 0.98, nh + 26 + eo * 1.08, nh + 28 + eo * 1.15]
        : [0, 0.03 * nh, 0.28 * nh, 0.68 * nh, nh + 8 + eo * 0.48, nh + 18 + eo * 0.82, nh + 22 + eo * 0.98, nh + 25 + eo * 1.08, nh + 27 + eo * 1.16];
      const ys = flat
        ? [-r * 0.6, drop * 0.72, drop * 1.05, drop * 0.90, drop * 0.38, 6 + earYOff * 0.4, -2, -r * 0.58, -r - 6]
        : island
          ? [35, 48 + drop * 0.62, 48 + drop * 0.90, 46 + drop * 0.66, 32 + drop * 0.16, 15 + earYOff * 0.45, 1 + earYOff * 0.25, -r * 0.58, -r - 6]
          : [ny - 8, ny + drop * 0.74, ny + drop * 1.00, ny + drop * 0.92, ny + drop * 0.30 - 3, ny * 0.38 + earYOff, 1 + earYOff * 0.30, -r * 0.58, -r - 6];

      for (const sign of [-1, 1]) {
        const xs = dxs.map(d => cx + sign * d);
        const times = [], px = [], py = [], sc = [], op = [];
        if (delay > 0) {
          times.push(0); px.push(xs[0]); py.push(ys[0]); sc.push(scCurve[0]); op.push(0);
        }
        for (let i = 0; i < wp.length; i++) {
          times.push(delay + dur * wp[i]);
          px.push(xs[i]); py.push(ys[i]); sc.push(scCurve[i]); op.push(opCurve[i] * alpha);
        }
        if (times[times.length - 1] < 1) {
          times.push(1); px.push(xs[xs.length - 1]); py.push(ys[ys.length - 1]);
          sc.push(scCurve[scCurve.length - 1]); op.push(0);
        }
        items.push({
          x: xs[0], y: ys[0], times, shade, r,
          tracks: {
            "position.x": px, "position.y": py,
            "transform.scale": sc, opacity: op
          }
        });
      }
    }
    return items;
  }

  function add(x, y, delay, alpha, shade, tracks, shape) {
    const times = [0, delay, delay + .12, delay + .28, delay + .49, delay + .66, 1];
    tracks.opacity = [0, 0, .72, 1, .83, 0, 0].map(v => v * alpha);
    items.push({ x, y, times, tracks, shade, ...shape });
  }

  if (style === "Blossom") {
    // Three alternating fans of pointed petals. Each fan unfurls from
    // a single pivot and the fine outlines draw themselves on.
    for (let row = 0; row < 3; row++) {
      const path = [], n = 9 - row * 2, length = 78 - row * 17;
      for (let i = 0; i < n; i++) {
        const angle = (i - (n - 1) / 2) * .35;
        const point = (x, y) => [x * Math.cos(angle) + y * Math.sin(angle), y * Math.cos(angle) - x * Math.sin(angle)];
        const tip = length * (1 - .13 * Math.abs(Math.sin(angle)));
        if (!i) path.push([0, 0]);
        path.push([...point(-12, tip * .35), ...point(-14, tip * .67), ...point(0, tip)],
                  [...point(14, tip * .67), ...point(12, tip * .35), 0, 0]);
      }
      add(cx, base - 3, .02 + row * .091, .87, 1 + row, {
        "transform.scale": [.02, .02, .56, 1.05, 1, .45, .02],
        "transform.rotation.z": [-.26, -.26, -.13, 0, .055, .18, .18].map(v => row === 1 ? -v : v),
        strokeEnd: [0, 0, .48, 1, 1, 1, 1]
      }, { path, width: weight * .55, fill: .045 + row * .026 });
    }
    for (let i = 0; i < 9; i++) {
      const angle = (i - 4) * .325;
      const distance = 82 + 9 * (i % 2), x = cx + Math.sin(angle) * distance, y = base + Math.cos(angle) * distance;
      add(x, y, .2 + .026 * (i % 5), .94, 3, {
        "transform.scale": [0, 0, 1, .54, .82, 0, 0],
        "position.y": [-18, -18, -9, 0, 4, 10, 10].map(d => d + y)
      }, { r: i % 2 ? 1.4 : 2.1 });
    }
  } else if (style === "Halo") {
    const pad = 4, side = w / 2 - pad, cr = 43;
    const nx = Math.min(span + pad, side - cr - 8), nBot = base + pad;
    const fTop = Math.min(6, Math.max(2, (side - cr - nx) * 0.45));
    const rBot = Math.min(17, Math.max(4, (nBot - pad - fTop) * 0.88));
    for (const sign of [-1, 1]) {
      const path = island
        ? [[0, base + 2], [sign * (span - 18), base + 2],
           [sign * (span + 10), base + 2, sign * (span + 10), 10, sign * (span - 18), 10], [0, 10]]
        : flat
          ? [[0, pad], [sign * (side - cr), pad],
             [sign * (side - cr * (1 - k)), pad, sign * side, pad + cr * (1 - k), sign * side, pad + cr], [sign * side, 92]]
          : [[0, nBot], [sign * (nx - rBot), nBot],
             [sign * (nx - rBot * (1 - k)), nBot, sign * nx, nBot - rBot * (1 - k), sign * nx, nBot - rBot],
             [sign * nx, pad + fTop],
             [sign * nx, pad + fTop * (1 - k), sign * (nx + fTop * (1 - k)), pad, sign * (nx + fTop), pad],
             [sign * (side - cr), pad],
             [sign * (side - cr * (1 - k)), pad, sign * side, pad + cr * (1 - k), sign * side, pad + cr],
             [sign * side, 92]];
      for (let n = 0; n < 2; n++) add(cx, 0, .015 + n * .19, n ? .55 : 1, n ? 1 : 3, {
        strokeStart: [0, 0, 0, .18, .63, 1, 1], strokeEnd: [0, 0, .34, .8, 1, 1, 1]
      }, { path, width: weight * (n ? 3.0 : 1.4), fill: 0 });
    }
  }
  return items;
}

function pigment(code, level) {
  const mix = [-.34, 0, .14, .30][level];
  return [code >> 16, (code >> 8) & 255, code & 255].map(c =>
    (mix < 0 ? c * (1 + mix) : c + (255 - c) * mix) / 255);
}

// Curated brand colors for apps with monochrome/multicolor icons or when
// icon sampling is unavailable. Live icon color extraction runs first.
const APP_PALETTE = {
  "com.apple.MobileSMS": 0x30D158, "com.apple.mobilephone": 0x30D158,
  "com.apple.facetime": 0x30D158, "com.apple.mobilemail": 0x389BFF,
  "com.apple.mobilecal": 0xFF453A, "com.apple.reminders": 0xFF9F0A,
  "com.apple.Music": 0xFA2D48, "com.apple.Podcasts": 0x9E4BFF,
  "com.apple.mobileslideshow": 0xFFCC00, "com.apple.Maps": 0x38C6FF,
  "com.apple.weather": 0x45B3FF, "com.apple.mobilenotes": 0xFFD60A,
  "com.apple.Passbook": 0x409CFF, "com.apple.Health": 0xFF375F,
  "com.apple.Fitness": 0xA6FF33, "com.apple.mobiletimer": 0xFF9F0A,
  "com.apple.shortcuts": 0x6E56FF, "com.apple.AppStore": 0x248BFF,
  "com.apple.mobilesafari": 0x2CA3FF, "com.apple.Preferences": 0x9BA4B5,
  "com.apple.Home": 0xFFB830, "com.apple.findmy": 0x30D158,
  "com.burbn.instagram": 0xF23E8E, "net.whatsapp.WhatsApp": 0x25D366,
  "com.toyopagroup.picaboo": 0xFFFC00, "com.zhiliaoapp.musically": 0x25F4EE,
  "com.hammerandchisel.discord": 0x5865F2, "com.atebits.Tweetie2": 0xD8E6FF,
  "com.google.ios.youtube": 0xFF2828, "com.spotify.client": 0x1ED760,
  "com.reddit.Reddit": 0xFF4500, "ph.telegra.Telegraph": 0x2AABEE,
  "org.whispersystems.signal": 0x3A76F0, "com.facebook.Messenger": 0x0099FF,
  "com.facebook.Facebook": 0x1877F2, "com.tinyspeck.chatlyio": 0x4A9EFF,
  "com.microsoft.skype.teams": 0x6264A7, "com.google.Gmail": 0xEA4335,
  "com.microsoft.Office.Outlook": 0x2890FF, "tv.twitch": 0x9146FF,
  "com.valvesoftware.Steam": 0x2A75FF, "pinterest": 0xE60023,
  "com.linkedin.LinkedIn": 0x0A66C2, "com.amazon.Amazon": 0xFF9900,
  "com.netflix.Netflix": 0xE50914, "com.squareup.cash": 0x00D632,
  "net.kortina.labs.Venmo": 0x3D95CE, "com.ubercab.UberClient": 0xE2E8F0,
  "doordash.DoorDashConsumer": 0xFF3008, "com.github.stormcrow": 0xC9D6FF,
  "com.burbn.barcelona": 0xE6ECFF, "com.openai.chat": 0x10A37F,
  "com.anthropic.claude": 0xE07A5F, "com.airbnb.app": 0xFF5A5F
};
const TEST_APPS = [
  "com.apple.MobileSMS", "com.burbn.instagram", "com.apple.mobilemail",
  "com.google.ios.youtube", "com.hammerandchisel.discord", "com.toyopagroup.picaboo"
];
const APP_PALETTE_LOWER = Object.fromEntries(
  Object.entries(APP_PALETTE).map(([k, v]) => [k.toLowerCase(), v])
);

function hsvToCode(h, s, v) {
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  const [r, g, b] = [[v,t,p],[q,v,p],[p,v,t],[p,q,v],[t,p,v],[v,p,q]][((i % 6) + 6) % 6];
  return (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);
}

// Lift sampled icon RGB into a vivid glow color; returns null for neutral greys/white/black.
function boostAppColor(r, g, b) {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d < 0.08 || mx < 0.12) return null;
  const sat = d / mx;
  if (sat < 0.16) return null;
  let hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue / 6 + 1) % 1;
  return hsvToCode(hue, Math.min(0.96, Math.max(0.58, sat * 1.18)), Math.min(1, Math.max(0.84, mx * 1.12)));
}

function decodeBase64(b64) {
  const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = table.indexOf(clean[i]), c1 = table.indexOf(clean[i + 1]);
    const c2 = clean[i + 2] === "=" ? -1 : table.indexOf(clean[i + 2]);
    const c3 = clean[i + 3] === "=" ? -1 : table.indexOf(clean[i + 3]);
    if (c0 < 0 || c1 < 0) break;
    out.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) out.push(((c1 & 15) << 4) | (c2 >> 2));
    if (c3 >= 0) out.push(((c2 & 3) << 6) | c3);
  }
  return out;
}

// Extract the dominant chromatic accent from an RGBA8 pixel grid (ignoring white/black backgrounds).
function dominantRgbFromBytes(bytes) {
  let bestW = 0, wr = 0, wg = 0, wb = 0, wsum = 0, peak = null;
  for (let i = 0; i + 3 < bytes.length; i += 4) {
    if (bytes[i + 3] < 128) continue;
    const r = bytes[i] / 255, g = bytes[i + 1] / 255, b = bytes[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    const sat = mx > 0.01 ? d / mx : 0;
    if (sat < 0.18 || mx < 0.15) continue;
    const w = sat * sat * (0.4 + 0.6 * mx);
    if (w > bestW) { bestW = w; peak = [r, g, b]; }
    wr += r * w; wg += g * w; wb += b * w; wsum += w;
  }
  if (!wsum || !peak) return null;
  const r = wr / wsum, g = wg / wsum, b = wb / wsum;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const avgSat = mx > 0.01 ? (mx - mn) / mx : 0;
  return avgSat < 0.25 ? boostAppColor(peak[0], peak[1], peak[2]) : boostAppColor(r, g, b);
}

function paletteAppColor(bundleId) {
  if (!bundleId) return null;
  const id = String(bundleId);
  if (APP_PALETTE[id] !== undefined) return APP_PALETTE[id];
  const lower = id.toLowerCase();
  if (APP_PALETTE_LOWER[lower] !== undefined) return APP_PALETTE_LOWER[lower];
  return null;
}

function hashAppColor(bundleId) {
  const text = String(bundleId || "bloom");
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return hsvToCode((h % 360) / 360, 0.72, 0.96);
}

function installBloom() {
  let windowRef, current, generation = 0, previous = -Infinity;
  let test = !!pref("preview"), running = true, blackoutActive = false;
  let ciCtx = null, CurtainCls = null, curtainTried = false, testAppIndex = 0;
  const visited = new Map(), appColors = new Map();
  const supports = (obj, name) => !!(obj && typeof obj.call === "function" && obj.call("respondsToSelector:", name));
  const read = (obj, key) => supports(obj,key) ? obj.call(key) : null;
  const boolVal = v => typeof v === "boolean" ? v : (v === 0 || v === 1 ? !!v : null);
  const limit = (key, fallback, low, high) =>
    Math.min(high, Math.max(low, Number(pref(key)) || fallback));

  function isLocked() {
    const cs = cls("SBCoverSheetPresentationManager");
    if (cs) {
      const m = read(cs,"sharedInstanceForMainDisplay") || read(cs,"sharedInstance");
      if (m) {
        const vis = boolVal(read(m,"isVisible"));
        if (vis !== null) {
          if (!vis) return false;
          if (boolVal(read(m,"isDismissGestureActive")) === true ||
              boolVal(read(m,"dismissingCoverSheet")) === true) return false;
          return true;
        }
      }
    }
    const lsm = cls("SBLockScreenManager");
    if (lsm) {
      const m = read(lsm,"sharedInstance") || read(lsm,"sharedInstanceForMainDisplay");
      if (m) {
        const ui = boolVal(read(m,"isUILocked"));
        if (ui === true) return true;
        const vis = boolVal(read(m,"isLockScreenVisible"));
        if (vis === true) return true;
        if (ui === false || vis === false) return false;
      }
    }
    return false;
  }

  function isScreenOn() {
    const bc = cls("SBBacklightController");
    if (!bc) return true;
    const ctrl = read(bc,"sharedInstanceForMainDisplay") || read(bc,"sharedInstance");
    if (!ctrl || !supports(ctrl,"screenIsOn")) return true;
    const on = boolVal(read(ctrl,"screenIsOn"));
    return on === null ? true : on;
  }

  function ensureCurtainClass() {
    if (curtainTried) return CurtainCls;
    curtainTried = true;
    if (typeof newClass !== "function") return null;
    try {
      CurtainCls = newClass("BloomCurtainView","UIView",{
        "bl_dismiss:": ["v24@0:8@16", () => { if (running) { generation++; dismiss(); } }]
      });
    } catch (e) { CurtainCls = null; }
    return CurtainCls;
  }

  function sampleIconColor(img) {
    if (!img) return null;
    // In resident mode (in-process SpringBoard), render a tiny 6x6 RGBA8 grid
    // via Core Image to extract the dominant vibrant accent of any app icon.
    if (typeof newClass === "function") {
      try {
        const cg = read(img,"CGImage");
        const CIImage = cls("CIImage"), CIFilter = cls("CIFilter"),
          CIContext = cls("CIContext"), NSMutableData = cls("NSMutableData");
        if (cg && CIImage && CIFilter && CIContext && NSMutableData) {
          const ci = CIImage.imageWithCGImage_(cg);
          const ext = ci ? read(ci,"extent") : null;
          if (ext && ext[2] > 0 && ext[3] > 0) {
            const grid = 6, filter = CIFilter.filterWithName_("CILanczosScaleTransform");
            if (filter) {
              filter.setValue_forKey_(ci,"inputImage");
              filter.setValue_forKey_(grid / ext[3],"inputScale");
              filter.setValue_forKey_(ext[3] / ext[2],"inputAspectRatio");
              const out = read(filter,"outputImage");
              if (out) {
                if (!ciCtx) ciCtx = CIContext.contextWithOptions_(null);
                const data = NSMutableData.dataWithLength_(grid * grid * 4);
                const oext = read(out,"extent") || [0,0,grid,grid];
                const ptr = data ? read(data,"mutableBytes") : null;
                if (ciCtx && data && ptr) {
                  ciCtx.render_toBitmap_rowBytes_bounds_format_colorSpace_(
                    out, ptr, grid * 4, [oext[0],oext[1],grid,grid], 264, read(ci,"colorSpace"));
                  const b64 = data.base64EncodedStringWithOptions_(0);
                  if (b64) {
                    const code = dominantRgbFromBytes(decodeBase64(b64));
                    if (code !== null) return code;
                  }
                }
              }
            }
          }
        }
      } catch (e) {}
    }
    // Safe fallback for both resident and pump modes using UIImage average color.
    try {
      const avg = read(img,"pui_averageColor") || read(img,"sbf_averageColor") || read(img,"averageColor");
      const CIColor = avg ? cls("CIColor") : null;
      if (avg && CIColor) {
        const cc = CIColor.alloc().initWithColor_(avg);
        if (cc) return boostAppColor(Number(read(cc,"red")), Number(read(cc,"green")), Number(read(cc,"blue")));
      }
    } catch (e) {}
    return null;
  }

  function resolveAppColor(bundleId, notifIcon) {
    const id = bundleId ? String(bundleId) : TEST_APPS[testAppIndex++ % TEST_APPS.length];
    if (appColors.has(id)) return appColors.get(id);
    let icon = null;
    try {
      const UIImage = cls("UIImage");
      if (UIImage && supports(UIImage,"_applicationIconImageForBundleIdentifier:format:scale:"))
        icon = UIImage.call("_applicationIconImageForBundleIdentifier:format:scale:", id, 0, 1);
    } catch (e) {}
    if (!icon && notifIcon) icon = notifIcon;
    let code = sampleIconColor(icon);
    if (code === null) code = paletteAppColor(id);
    if (code === null) code = hashAppColor(id);
    appColors.set(id, code);
    return code;
  }

  function dismiss() {
    blackoutActive = false;
    if (windowRef) {
      windowRef.setUserInteractionEnabled_(false);
      windowRef.setHidden_(true);
    }
    if (current) current.removeFromSuperview();
    current = null;
  }
  function panel() {
    const app = cls("UIApplication").sharedApplication();
    const scene = read(app,"embeddedDisplayWindowScene") ||
      read(read(app,"windowSceneManager"),"embeddedDisplayWindowScene") ||
      read(read(app,"windowSceneManager"),"activeDisplayWindowScene");
    if (!scene) throw Error("No display scene");
    if (!windowRef) {
      const win = cls("UIWindow").alloc().initWithWindowScene_(scene);
      win.setUserInteractionEnabled_(false);
      win.setBackgroundColor_(cls("UIColor").clearColor());
      win.setWindowLevel_(100000);
      if (supports(win,"_setSecure:")) win._setSecure_(true);
      whenGone(win,"setHidden:",1);
      windowRef = win;
    }
    windowRef.setFrame_(scene.coordinateSpace().bounds());
    return windowRef;
  }
  function illuminate(locked, token, bundleId, notifIcon) {
    const blackout = !!(locked && pref("dim"));
    const keepBlackout = !!(blackout && blackoutActive && current);
    const oldRoot = keepBlackout ? current : null;
    if (!keepBlackout) dismiss();
    const win = panel(), rect = win.bounds();
    const w = rect[2], h = rect[3], screen = win.windowScene().screen();
    const radius = Number(read(screen,"_displayCornerRadius")) || (w < 500 ? 46 : 22);
    const inset = win.safeAreaInsets()[0];
    const model = String((device && device.model) || "");
    const notch = h > w && w < 500 && ((inset >= 40 && inset < 55) ||
      (!inset && /^iPhone(10,[36]|1[1-4],|17,5)/.test(model)));
    const wide = /^iPhone1[0-3],/.test(model);
    const seconds = limit("seconds",2.2,1,4), count = Math.round(limit("passes",1,1,3));
    const tone = pref("tone");
    let code;
    if (tone === "App Icon") {
      code = resolveAppColor(bundleId, notifIcon);
    } else {
      const colors = {Peach:"FF8366",Ice:"63EAFF",Orchid:"D08BFF",Citrus:"FFCF45",Custom:pref("custom")};
      const hex = String(colors[tone] || "").trim().replace(/^#/,"");
      code = parseInt(/^[\da-f]{6}$/i.test(hex) ? hex : "63EAFF",16);
    }
    const tint = cls("UIColor").colorWithRed_green_blue_alpha_(
      (code >> 16)/255, ((code >> 8)&255)/255, (code&255)/255, 1);
    const tintCG = tint.CGColor();
    const tapDismiss = !!(blackout && ensureCurtainClass());
    const root = (tapDismiss ? CurtainCls : cls("UIView")).alloc().initWithFrame_(rect);
    root.setUserInteractionEnabled_(tapDismiss);
    root.setClipsToBounds_(true);
    function animate(layer, property, times, values, repeats) {
      const motion = cls("CAKeyframeAnimation").animationWithKeyPath_(property);
      motion.setDuration_(repeats ? seconds : seconds * count);
      motion.setRepeatCount_(repeats ? count : 1);
      motion.setKeyTimes_(times);
      motion.setValues_(values);
      // Keep animations on detached layers across jinsb bridge runloop turns
      // until root enters the visible window, then start all layers in sync.
      motion.setRemovedOnCompletion_(false);
      motion.setFillMode_("both");
      layer.addAnimation_forKey_(motion, property);
    }
    if (blackout) {
      // Solid pure-OLED black curtain behind the animation while locked;
      // tapping anywhere (or unlocking / screen sleep) dismisses it cleanly.
      const curtain = (tapDismiss ? cls("UIButton") : cls("UIView")).alloc().initWithFrame_(rect);
      curtain.setBackgroundColor_(cls("UIColor").blackColor());
      curtain.layer().setOpacity_(1);
      if (tapDismiss) curtain.addTarget_action_forControlEvents_(root,"bl_dismiss:",65);
      root.addSubview_(curtain);
    }
    const style = pref("style") || "Bloom", weight = limit("weight",2.5,1,5);
    let format = pref("camera");
    if (!["Notch","Island","Flat"].includes(format))
      format = w>=500 || w>h ? "Flat" : notch ? "Notch" : "Island";
    const artwork = cameraArt(w,format,style,weight,wide);
    if (artwork.length) {
      const palette = [0,1,2,3].map(level=>
        cls("UIColor").colorWithRed_green_blue_alpha_(...pigment(code,level),1));
      const paletteCG = palette.map(c => c.CGColor());
      for (const art of artwork) {
        const layer = cls("CAShapeLayer").layer();
        layer.setPosition_([art.x,art.y]);
        const color = palette[art.shade];
        const colorCG = paletteCG[art.shade];
        if (art.r) {
          const r = art.r;
          layer.setBounds_([0,0,2*r,2*r]);
          layer.setCornerRadius_(r);
          layer.setBackgroundColor_(colorCG);
        } else {
          const curve = cls("UIBezierPath").bezierPath();
          curve.moveToPoint_(art.path[0]);
          for(const p of art.path.slice(1)){
            if (p.length===2) curve.addLineToPoint_(p);
            else curve.addCurveToPoint_controlPoint1_controlPoint2_(p.slice(4),p.slice(0,2),p.slice(2,4));
          }
          layer.setBounds_([-w/2,-115,w,230]);
          layer.setPath_(curve.CGPath());
          const fill = color.colorWithAlphaComponent_(art.fill);
          layer.setFillColor_(fill.CGColor());
          layer.setStrokeColor_(colorCG);
          layer.setLineWidth_(art.width);
          layer.setLineCap_("round");
          layer.setShadowColor_(tintCG);
          layer.setShadowOffset_([0,0]);
          layer.setShadowRadius_(style==="Halo"?5:2);
          layer.setShadowOpacity_(.85);
        }
        layer.setOpacity_(0);
        root.layer().addSublayer_(layer);
        for (const key of Object.keys(art.tracks))
          animate(layer,key,art.times,art.tracks[key],true);
      }
      if (format === "Island" && style === "Bloom") {
        // Keep the Dynamic Island pill crisp black above emerging bubbles.
        const pill = cls("CALayer").layer();
        pill.setFrame_([w/2 - 62, 12, 124, 35]);
        pill.setCornerRadius_(17.5);
        pill.setBackgroundColor_(cls("UIColor").blackColor().CGColor());
        root.layer().addSublayer_(pill);
      }
    }
    const paths = artwork.length ? [] : lightPaths(w,h,radius,format==="Notch",style,weight,wide);
    for (const p of paths) {
      const curve = cls("UIBezierPath").bezierPath();
      curve.moveToPoint_(p.path[0]);
      for (const points of p.path.slice(1)) {
        if (points.length === 2) curve.addLineToPoint_(points);
        else curve.addCurveToPoint_controlPoint1_controlPoint2_(points.slice(4),points.slice(0,2),points.slice(2,4));
      }
      const line = cls("CAShapeLayer").layer();
      line.setFrame_(rect);
      line.setPath_(curve.CGPath());
      line.setFillColor_(null);
      line.setStrokeColor_(tintCG);
      line.setLineWidth_(p.width);
      line.setLineCap_("round");
      line.setShadowColor_(tintCG);
      line.setShadowOffset_([0,0]);
      line.setShadowRadius_(4.5);
      line.setShadowOpacity_(.88);
      line.setOpacity_(0);
      root.layer().addSublayer_(line);
      animate(line,"opacity",p.times,p.opacity.map(v=>v*p.strength),true);
      if (p.start) {
        animate(line,"strokeStart",p.times,p.start,true);
        animate(line,"strokeEnd",p.times,p.end,true);
      }
    }
    current = root;
    blackoutActive = blackout;
    win.setUserInteractionEnabled_(tapDismiss);
    if (!keepBlackout) win.setHidden_(false);
    win.addSubview_(root);
    if (oldRoot) oldRoot.removeFromSuperview();
    if (blackout) {
      // Keep the OLED screen black through the animation and until the display
      // sleeps, the user taps/unlocks, or the safety timeout expires.
      const deadline = Date.now() + (seconds * count + 8) * 1000;
      function watch() {
        if (!running || generation !== token || !blackoutActive) return;
        if (!isScreenOn() || !isLocked() || Date.now() >= deadline) { dismiss(); return; }
        after(.25, watch);
      }
      after(.25, watch);
    } else {
      after(seconds*count+.15, () => { if (generation === token) dismiss(); });
    }
  }
  function queue(source, delay, bundleId, notifIcon) {
    const token = ++generation;
    after(delay, () => {
      if (!running || token !== generation) return;
      try {
        illuminate(isLocked(), token, bundleId, notifIcon);
        if (pref("debug") || source === "test") log("Bloom played",source,bundleId||"");
      } catch (e) { log("Bloom display error", String(e)); dismiss(); }
    });
  }
  function receive(request, source) {
    if (!running || !request) return;
    const now = Date.now();
    const stamp = Number(read(read(request,"timestamp"),"timeIntervalSince1970"));
    if (stamp && now - stamp*1000 > 10000) return;
    const id = read(request,"notificationIdentifier");
    for (const [key,time] of visited) if (now-time > 10000) visited.delete(key);
    if (id && visited.has(String(id))) return;
    if (id) visited.set(String(id),now);
    if (now-previous < 600) return;
    previous = now;
    const bundleId = String(read(request,"sectionIdentifier") ||
      read(read(request,"bulletin"),"sectionID") || "");
    const content = read(request,"content");
    const icons = read(content,"icons");
    const notifIcon = read(content,"icon") || (Array.isArray(icons) ? icons[0] : null) || null;
    const fastBlackout = source === "list" && !!pref("dim") && isLocked();
    queue(source, fastBlackout ? .02 : source === "list" ? .28 : .045, bundleId, notifIcon);
  }
  function listen(name, method, source) {
    return hook(name,method,(_self,original,request) => {
      const result = original(request);
      try { receive(request,source); } catch(e) { log("Bloom event error",String(e)); }
      return result;
    });
  }
  const banner = listen("SBNotificationBannerDestination","postNotificationRequest:","banner");
  const list = listen("NCNotificationStructuredListViewController","insertNotificationRequest:","list");
  log("Bloom • banner",banner,"list",list);
  onPrefs(() => {
    if (blackoutActive && !pref("dim")) { generation++; dismiss(); }
    const next = !!pref("preview");
    if (running && next !== test) queue("test",.08);
    test = next;
  });
  onSwitch(on => {
    running = !!on;
    if (!running) { generation++; dismiss(); visited.clear(); previous = -Infinity; }
  });
}
if (typeof hook === "function") installBloom();
