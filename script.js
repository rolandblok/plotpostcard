// script.js — Postcard backside generator
//
// All geometry is built as polylines in millimetres, Y-down, origin at the
// card's top-left corner. The same path list feeds the canvas preview, the
// SVG export and the G-code export (which flips Y for plotter coordinates).

// ── state ─────────────────────────────────────────────────────────────────────
const S = {
  paths: [],          // [[ [x,y], ... ], ...] in mm
  s: 1, px: 0, py: 0, // canvas px per mm + card top-left, cached by redraw()
};

// ── DOM refs / helpers ────────────────────────────────────────────────────────
const canvas  = document.getElementById('canvas');
const ctx     = canvas.getContext('2d');
const $status = document.getElementById('status');

const $   = id => document.getElementById(id);
const num = (id, fallback) => {
  const v = parseFloat($(id).value);
  return isFinite(v) ? v : fallback;
};

// slider with live value label (same pattern as FastMarchingTopoPlot)
function slider(id, dec) {
  const el  = $(id);
  const lbl = $(id + '-val');
  const fmt = v => (+v).toFixed(dec);
  lbl.textContent = fmt(el.value);
  el.addEventListener('input', () => { lbl.textContent = fmt(el.value); });
  return () => +el.value;
}
const getSepPos = slider('sep-pos', 1);
const getStroke = slider('stroke', 2);

// ── card size ─────────────────────────────────────────────────────────────────
function getCardDims() {
  const preset = $('card-size').value;
  if (preset === 'a6')  return { pw: 148, ph: 105 };
  if (preset === 'a5')  return { pw: 210, ph: 148 };
  if (preset === 'c15') return { pw: 150, ph: 100 };
  return {
    pw: num('card-w', 148),
    ph: num('card-h', 105),
  };
}

// ── Hershey text ──────────────────────────────────────────────────────────────
// HERSHEY_SIMPLEX (hershey.js): [nv, width, x1,y1,...] per char, Y-up,
// baseline y=0, cap height 21. We scale by h/21 and flip Y to our Y-down mm.
const FONT_UNITS = 21;

function glyph(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 32 && c <= 126) ? HERSHEY_SIMPLEX[c - 32] : null;
}

// Chain polylines that share an endpoint into single strokes (reversing where
// needed), so the pen doesn't lift between them. The Hershey data splits many
// glyphs into abutting segments — 'w' is stored as 4 strokes but plots as 1.
function joinSegments(segs) {
  const eq = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
  const pool = segs.slice();
  const out  = [];
  while (pool.length) {
    let chain = pool.shift();
    let grown = true;
    while (grown) {
      grown = false;
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i], cEnd = chain[chain.length - 1], cStart = chain[0];
        if      (eq(cEnd, s[0]))            chain = chain.concat(s.slice(1));
        else if (eq(cEnd, s[s.length - 1])) chain = chain.concat(s.slice(0, -1).reverse());
        else if (eq(cStart, s[s.length-1])) chain = s.slice(0, -1).concat(chain);
        else if (eq(cStart, s[0]))          chain = s.slice(1).reverse().concat(chain);
        else continue;
        pool.splice(i, 1);
        grown = true;
        break;
      }
    }
    out.push(chain);
  }
  return out;
}

// Polylines for `str` with baseline at (x, y), cap height h mm.
function textPaths(str, x, y, h) {
  const sc  = h / FONT_UNITS;
  const out = [];
  let cx = x;
  for (const ch of str) {
    const g = glyph(ch);
    if (!g) { cx += 16 * sc; continue; }   // unknown char → advance like space
    const segs = [];
    let seg = [];
    for (let i = 2; i < g.length; i += 2) {
      if (g[i] === -1 && g[i + 1] === -1) {
        if (seg.length > 1) segs.push(seg);
        seg = [];
      } else {
        seg.push([cx + g[i] * sc, y - g[i + 1] * sc]);
      }
    }
    if (seg.length > 1) segs.push(seg);
    out.push(...joinSegments(segs));
    cx += g[1] * sc;
  }
  return out;
}

function textWidth(str, h) {
  const sc = h / FONT_UNITS;
  let w = 0;
  for (const ch of str) {
    const g = glyph(ch);
    w += (g ? g[1] : 16) * sc;
  }
  return w;
}

// Greedy word wrap against a max width in mm. Keeps explicit newlines.
function wrapText(text, maxW, h) {
  const out = [];
  for (const para of text.split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/)) {
      const cand = line ? line + ' ' + word : word;
      if (!line || textWidth(cand, h) <= maxW) line = cand;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

// ── stamp contour ─────────────────────────────────────────────────────────────
// Perforated: one closed polyline of semicircular bumps bulging outward along
// each edge, like a stamp torn from a perforated sheet.
function stampContour(x1, y1, x2, y2, perforated) {
  if (!perforated) {
    return [[[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]]];
  }
  const corners  = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];  // clockwise, Y-down
  const bumpDia  = 1.8;   // target bump diameter, mm
  const arcSteps = 8;
  const pts = [];
  for (let e = 0; e < 4; e++) {
    const a = corners[e], b = corners[(e + 1) % 4];
    const L  = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    const nx = uy, ny = -ux;                       // outward normal (CW winding)
    const n  = Math.max(2, Math.round(L / bumpDia));
    const r  = L / n / 2;
    for (let i = 0; i < n; i++) {
      const cx = a[0] + ux * (2 * i + 1) * r;
      const cy = a[1] + uy * (2 * i + 1) * r;
      for (let k = 0; k <= arcSteps; k++) {
        const th = Math.PI - Math.PI * k / arcSteps;   // π → 0: edge-start → edge-end
        pts.push([
          cx + (ux * Math.cos(th) + nx * Math.sin(th)) * r,
          cy + (uy * Math.cos(th) + ny * Math.sin(th)) * r,
        ]);
      }
    }
  }
  pts.push(pts[0]);
  return [pts];
}

// ── QR code ───────────────────────────────────────────────────────────────────
// Dark modules become horizontal pen strokes: consecutive dark modules in a row
// merge into one run, and each module row gets enough passes (spaced by the pen
// stroke width) to plot solid. Lines are inset by half the stroke so the inked
// area matches the module grid exactly — that keeps the code scannable.
function qrPaths(text, x, y, size, stroke) {
  let qr;
  try {
    qr = qrcode(0, 'M');   // type 0 = smallest version that fits
    qr.addData(text);
    qr.make();
  } catch (e) {
    return { paths: [], error: e.message || String(e) };
  }
  const n   = qr.getModuleCount();
  const mod = size / n;
  const band   = mod - stroke;                  // vertical span of line centres
  const passes = band <= 0 ? 1 : Math.ceil(band / (stroke * 0.9)) + 1;
  const paths  = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c)) continue;
      let c2 = c;
      while (c2 + 1 < n && qr.isDark(r, c2 + 1)) c2++;
      let x1 = x + c * mod + stroke / 2;
      let x2 = x + (c2 + 1) * mod - stroke / 2;
      if (x2 < x1) x1 = x2 = (x1 + x2) / 2;     // run narrower than the pen → dot
      // one serpentine stroke per run: the short verticals connecting the
      // passes lie inside the inked area, so no pen lift is needed
      const pts = [];
      for (let k = 0; k < passes; k++) {
        const ly = y + r * mod + stroke / 2 + (passes === 1 ? band / 2 : k * band / (passes - 1));
        if (k % 2) pts.push([x2, ly], [x1, ly]);
        else       pts.push([x1, ly], [x2, ly]);
      }
      paths.push(pts);
      c = c2;
    }
  }
  return { paths, mod };
}

// ── build the drawing ─────────────────────────────────────────────────────────
function buildPaths() {
  const { pw, ph } = getCardDims();
  const m     = num('margin', 5);
  const sepX  = pw * getSepPos() / 100;
  const paths = [];

  // separator
  paths.push([[sepX, m], [sepX, ph - m]]);

  // stamp, top-right corner
  const sw = num('stamp-w', 20), sh = num('stamp-h', 24);
  paths.push(...stampContour(pw - m - sw, m, pw - m, m + sh, $('stamp-perf').checked));

  // address lines below the stamp, right of the separator
  const nLines  = Math.max(1, Math.round(num('addr-lines', 3)));
  const spacing = num('line-spacing', 9);
  const addrH   = num('addr-size', 4);
  const lx1 = sepX + 6, lx2 = pw - m;
  const firstY = m + sh + 12;
  for (let i = 0; i < nLines; i++) {
    const y = firstY + i * spacing;
    if (y > ph - m) break;
    paths.push([[lx1, y], [lx2, y]]);
  }

  // address texts sit on the lines, top to bottom (empty fields keep their line)
  const texts = ['addr-name', 'addr-street', 'addr-zip', 'addr-country']
    .map(id => $(id).value.trim());
  texts.forEach((t, i) => {
    const y = firstY + i * spacing;
    if (!t || y > ph - m) return;
    paths.push(...textPaths(t, lx1 + 1, y - 1.2, addrH));
  });

  // signature + QR code, bottom-left. The signature can be multiline; lines
  // stack bottom-up so the last one keeps its baseline at the bottom margin.
  const sigLines = $('sig-text').value.split('\n')
    .map(t => t.trim()).filter(t => t);
  const qrText  = $('qr-enable').checked ? $('qr-content').value.trim() : '';
  const sigH    = num('sig-size', 3);
  const sigLead = sigH * 1.6;
  const qrSize  = num('qr-size', 15);
  let msgBottom = ph - m;
  S.qrError = null;

  const drawSig = x => {
    const right = $('sig-align').value === 'right';
    const maxW  = Math.max(...sigLines.map(t => textWidth(t, sigH)));
    sigLines.forEach((t, i) => {
      const y  = ph - m - 1 - (sigLines.length - 1 - i) * sigLead;
      const lx = right ? x + maxW - textWidth(t, sigH) : x;
      paths.push(...textPaths(t, lx, y, sigH));
    });
    return ph - m - 1 - (sigLines.length - 1) * sigLead - sigH;  // top of block
  };

  if (qrText) {
    const qrY = ph - m - qrSize;
    const qr  = qrPaths(qrText, m, qrY, qrSize, getStroke());
    if (qr.error) S.qrError = qr.error;
    paths.push(...qr.paths);
    // signature sits right of the QR; keep the QR's quiet zone
    // (~4 modules of white) clear on that side too
    msgBottom = qrY - 3;
    if (sigLines.length) {
      const sigTop = drawSig(m + qrSize + Math.max(4, 4 * (qr.mod || 1)));
      msgBottom = Math.min(msgBottom, sigTop - 2);
    }
  } else if (sigLines.length) {
    msgBottom = drawSig(m + 2) - 2;
  }

  // message on the left half
  const msgH = num('msg-size', 3.5);
  const lead = num('msg-leading', 1.7) * msgH;
  const mx1 = m + 2, mx2 = sepX - 6;
  let my = m + msgH + 2;
  for (const line of wrapText($('msg-text').value, mx2 - mx1, msgH)) {
    if (my > msgBottom) break;
    if (line) paths.push(...textPaths(line, mx1, my, msgH));
    my += lead;
  }

  S.paths = paths;
}

// ── canvas preview ────────────────────────────────────────────────────────────
const RULER_GUTTER = 34;   // px reserved around the card for tick marks + labels

function drawRuler(px, py, pw, ph, s) {
  const pr = px + pw * s, pb = py + ph * s;
  const drawMinor = s >= 4;
  const labelStep = s * 10 >= 22 ? 10 : s * 10 >= 12 ? 20 : 50;
  ctx.save();
  ctx.strokeStyle = '#9aa0a6';
  ctx.fillStyle   = '#5f6368';
  ctx.lineWidth   = 1;
  ctx.font        = '9px sans-serif';

  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  for (let mm = 0; mm <= pw + 0.001; mm++) {
    const major = mm % 10 === 0;
    if (!major && !drawMinor) continue;
    const x = px + mm * s, len = major ? 8 : 4;
    ctx.beginPath(); ctx.moveTo(x, py); ctx.lineTo(x, py - len);
    ctx.moveTo(x, pb); ctx.lineTo(x, pb + len); ctx.stroke();
    if (major && mm % labelStep === 0) ctx.fillText(mm, x, py - len - 1);
  }

  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let mm = 0; mm <= ph + 0.001; mm++) {
    const major = mm % 10 === 0;
    if (!major && !drawMinor) continue;
    const y = py + mm * s, len = major ? 8 : 4;
    ctx.beginPath(); ctx.moveTo(px, y); ctx.lineTo(px - len, y);
    ctx.moveTo(pr, y); ctx.lineTo(pr + len, y); ctx.stroke();
    if (major && mm % labelStep === 0) ctx.fillText(mm, px - len - 2, y);
  }
  ctx.restore();
}

function redraw() {
  canvas.width  = canvas.clientWidth;
  canvas.height = canvas.clientHeight;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const { pw, ph } = getCardDims();
  const s  = Math.min((canvas.width  - 2 * RULER_GUTTER) / pw,
                      (canvas.height - 2 * RULER_GUTTER) / ph);
  const px = (canvas.width  - pw * s) / 2;
  const py = (canvas.height - ph * s) / 2;
  S.s = s; S.px = px; S.py = py;

  // card outline
  ctx.save();
  ctx.fillStyle   = '#fff';
  ctx.strokeStyle = '#333';
  ctx.lineWidth   = 1;
  ctx.fillRect(px, py, pw * s, ph * s);
  ctx.strokeRect(px + 0.5, py + 0.5, pw * s, ph * s);
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = '#000';
  ctx.lineWidth   = Math.max(0.5, getStroke() * s);
  ctx.lineCap     = 'round';
  ctx.lineJoin    = 'round';
  for (const path of S.paths) {
    if (path.length < 2) continue;
    ctx.beginPath();
    ctx.moveTo(px + path[0][0] * s, py + path[0][1] * s);
    for (let i = 1; i < path.length; i++) {
      ctx.lineTo(px + path[i][0] * s, py + path[i][1] * s);
    }
    ctx.stroke();
  }
  ctx.restore();

  drawRuler(px, py, pw, ph, s);
}

new ResizeObserver(redraw).observe(canvas);

// ── regenerate on any input ───────────────────────────────────────────────────
function regenerate() {
  buildPaths();
  redraw();
  let len = 0;
  for (const p of S.paths) {
    for (let i = 1; i < p.length; i++) {
      len += Math.hypot(p[i][0] - p[i-1][0], p[i][1] - p[i-1][1]);
    }
  }
  $status.textContent = `${S.paths.length} paths, ${(len / 1000).toFixed(2)} m of drawing`
    + (S.qrError ? `\nQR error: ${S.qrError}` : '');
}

document.querySelectorAll('#panel input, #panel select, #panel textarea')
  .forEach(el => el.addEventListener('input', regenerate));

$('card-size').addEventListener('change', () => {
  $('custom-card').style.display =
    $('card-size').value === 'custom' ? '' : 'none';
  regenerate();
});

// ── SVG export ────────────────────────────────────────────────────────────────
$('save-svg').addEventListener('click', () => {
  const { pw, ph } = getCardDims();
  const sw = getStroke();
  const rows = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}mm" height="${ph}mm" viewBox="0 0 ${pw} ${ph}">`,
    '<rect width="100%" height="100%" fill="white"/>',
  ];
  for (const path of S.paths) {
    const d = 'M ' + path.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).join(' L ');
    rows.push(`<path d="${d}" stroke="black" fill="none" stroke-width="${sw.toFixed(3)}" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  rows.push('</svg>');
  download(rows.join('\n'), 'postcard.svg', 'image/svg+xml');
});

// ── G-code export ─────────────────────────────────────────────────────────────
$('save-gcode').addEventListener('click', () => {
  const { ph } = getCardDims();
  const zDown = $('gcode-z-down').value.trim() || 'M3 S20';
  const zUp   = $('gcode-z-up').value.trim()   || 'M5';
  const fDraw = num('gcode-f-draw', 3000);
  const fMove = num('gcode-f-move', 3000);
  // dwell after pen down: let the servo settle before drawing, otherwise the
  // start of every stroke is clipped (visible mostly on small glyphs)
  const dwell = num('gcode-dwell', 0.1);

  // Layout is Y-down (top-left origin); plotters are Y-up (bottom-left).
  // Mirror Y about the card height so the plot matches the preview.
  const X = x => x.toFixed(3);
  const Y = y => (ph - y).toFixed(3);

  const lines = [
    'G21 ; mm',
    'G90 ; absolute',
    zUp,
  ];
  for (const path of S.paths) {
    if (path.length < 2) continue;
    lines.push(`G0 X${X(path[0][0])} Y${Y(path[0][1])} F${fMove}`);
    lines.push(zDown);
    if (dwell > 0) lines.push(`G4 P${dwell}`);
    for (let i = 1; i < path.length; i++) {
      lines.push(`G1 X${X(path[i][0])} Y${Y(path[i][1])} F${fDraw}`);
    }
    lines.push(zUp);
  }
  lines.push(`G0 X0 Y0 F${fMove}`);
  lines.push(zUp);

  download(lines.join('\n'), 'postcard.gcode', 'text/plain');
});

function download(text, filename, mime) {
  const blob = new Blob([text], { type: mime });
  const a = Object.assign(document.createElement('a'), {
    href:     URL.createObjectURL(blob),
    download: filename,
  });
  a.click();
  URL.revokeObjectURL(a.href);
}

// ── init ──────────────────────────────────────────────────────────────────────
regenerate();
