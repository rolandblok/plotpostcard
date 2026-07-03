# Postcard Back

A small browser tool that generates the back side of a postcard for a **pen plotter**. It draws the classic layout — separator line, perforated stamp contour, address lines with single-stroke text, a message area, and a signature with QR code — and exports it as **SVG** or **G-code**.

No build step, no server: just open `index.html` in a browser.

![screenshot](screenshot.png)

## Features

- **Card sizes**: A6, A5, 15×10 cm, or custom (mm)
- **Address block**: name / address / zip+city / country fields drawn on configurable address lines
- **Message area**: free text on the left half, word-wrapped automatically
- **Stamp contour**: perforated (scalloped) or plain rectangle
- **Signature + QR code**: multiline signature and a QR code (e.g. your website) in the bottom-left corner — the QR is drawn as pen strokes, so it plots and stays scannable
- **Plotter-ready text**: all text uses the Hershey Simplex single-stroke font — pure pen paths, no filled outlines
- Live preview with mm rulers; every option updates the drawing instantly

## Export

- **SVG** — millimetre-accurate, one `<path>` per pen stroke
- **G-code** — configurable pen up/down commands (servo `M3 S…`/`M5` by default), draw/travel speeds, and a dwell after pen-down so servo pens don't clip the start of strokes. Y is flipped to plotter coordinates (origin bottom-left).

The QR fill density and text stroke rendering follow the stroke-width setting, so set it to your actual pen width.

## Files

| File | Purpose |
|---|---|
| `index.html` | UI: options panel + preview canvas |
| `script.js` | Layout generation, preview, SVG/G-code export |
| `hershey.js` | Hershey Simplex single-stroke font data (public domain) |
| `qrcode.js` | QR encoder — [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase (MIT) |
| `style.css` | Panel styling |

## Credits

- Hershey fonts by A.V. Hershey (public domain)
- QR encoding by [Kazuhiko Arase](https://github.com/kazuhikoarase/qrcode-generator) (MIT license)
- UI setup based on [FastMarchingTopoPlot](https://github.com/rolandblok/FastMarchingTopoPlot)
