# SAFE FRAME

A free pre-flight check for vertical video. Before you upload, see what the YouTube Shorts, Instagram Reels and TikTok interfaces will cover, and how the first three seconds actually play.

**Live tool: https://8c96ng84b7-stack.github.io/safe-frame/**

No account, no server. The video, audio and frames are decoded in the browser tab and never leave the device.

## What it checks

**Safe zones on your own export** — at 1080 × 1920:

| Platform | Top | Bottom | Right rail | Pixels (top / bottom / right) |
|---|---|---|---|---|
| YouTube Shorts | 12% | 24% | 16% | 230 / 461 / 173 |
| Instagram Reels | 13% | 28% | 20% | 250 / 538 / 216 |
| TikTok | 13% | 31% | 20% | 250 / 595 / 216 |
| All 3 (strictest) | 13% | 31% | 20% | safe box 864 × 1229 |

Drop a vertical MP4 or MOV and it plays inside the frame with the overlays on top, so you can watch a clip and see what is being covered. Each percentage has a slider and is saved per platform, because phones crop differently.

**The first three seconds** — measured from the clip itself:

- dead air: gaps of 0.35 s or more before the sound starts (threshold taken from the clip's own noise floor, so quiet recordings are not flagged wholesale)
- first visual change, and whether it lands inside the first second
- loop match between the last and first frame
- peak level and clipping

**Caption fit** — the real glyph width against each platform's action rail (starting at 80 / 80 / 84% of the frame width), reported as clear or as the number of pixels it runs over.

## Run it locally

The site is four files and an image:

```
index.html   style.css   app.js   logic.js   cover.png
```

Download this repository and open `index.html` in a browser. There is no build step and no dependency. Or serve the folder with any static host.

## About the numbers

The percentages are practical baselines for a 1080 × 1920 export, not platform rules: each app's player covers a slightly different area, and the apps move their buttons. That is what the sliders are for — nudge them until the overlay matches what you see on your device.

The tool scores the frame, not the algorithm. Views are decided by viewers.

## Related

The diagnostic behind the 200-view plateau — three gates, 30 openings, a 30-day sprint — is a paid guide: [The 200-View Problem](https://needfreeson.gumroad.com/l/200-view-problem). The checker on this page is free and stays free.
