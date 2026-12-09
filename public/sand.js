/* The picture. About thirteen thousand black grains spell "Tune in", pulsing and drifting a little.
   Click it and the grains change colour one by one to the song's colours and fall straight down onto the baseline
   of the word, as if it had come apart. A bed of sand then bounces to the song's tempo. Click again and they
   return to the word. The mouse gently disturbs the grains.

   Tempo and energy are estimates (the audio itself can't be analysed from a YouTube player), so the beat is a
   simulated pattern. It is counted from the server's clock, so everyone's sand bounces on the same beat.

   Exposes window.Sand: setTuned(bool), setFeel({c1, c2, bpm, energy}), setClock(() => seconds into the current track). */
window.Sand = (() => {
  const cv = document.getElementById("c"),
    ctx = cv.getContext("2d"),
    stage = document.getElementById("stage");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const FONT = '800 100px "Rethink Sans"';
  const MAX_GRAINS = 13000;
  const R = 50, // how far the mouse reaches
    RR = R * R,
    PUSH = 650; // and how hard it pushes (gentle)
  const BLACK = [17, 17, 17];

  /* one groove per tempo range; each number is how hard that sixteenth-note step kicks (scaled by energy) */
  const PATTERNS = {
    slow: [0.9, 0, 0, 0.4, 0.5, 0, 0.2, 0, 0.8, 0, 0.2, 0.3, 0.5, 0, 0, 0.2],
    groove: [1, 0, 0, 0.3, 0.6, 0, 0.3, 0, 0.9, 0, 0, 0.3, 0.6, 0, 0.3, 0.2],
    four: [1, 0, 0.3, 0.4, 1, 0, 0.3, 0.4, 1, 0, 0.3, 0.4, 1, 0, 0.3, 0.6],
    drive: [1, 0, 0.4, 0, 0.8, 0, 0.4, 0.3, 1, 0, 0.4, 0, 0.8, 0, 0.6, 0.4],
  };
  const patternFor = (bpm) => (bpm < 92 ? PATTERNS.slow : bpm < 118 ? PATTERNS.groove : bpm < 135 ? PATTERNS.four : PATTERNS.drive);

  const hexRgb = (h) => {
    const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lum = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
    return lum > 0.62 ? c.map((v) => v * 0.6) : c; // keep pale colours readable on white
  };
  let feel = { c1: [60, 60, 60], c2: [120, 120, 120], bpm: 108, energy: 0.5 };
  let clock = () => 0;

  let W = 0, H = 0, dpr = 1, CY = 0, baseY = 0, sz = 1;
  let P = [], img, buf;
  let builtW = 0;
  let state = "text", tuned = false, T = 0, lastT = performance.now(), lastStep = -1;
  let mx = -999, my = -999;

  function textPoints() {
    const o = document.createElement("canvas");
    o.width = W;
    o.height = H;
    const c = o.getContext("2d", { willReadFrequently: true });
    c.font = FONT;
    const mw0 = c.measureText("Tune in").width;
    const fs = Math.min(190, ((W * 0.78) / mw0) * 100, H * 0.5);
    c.font = FONT.replace("100px", fs + "px");
    c.textAlign = "center";
    const t = c.measureText("Tune in");
    c.fillText("Tune in", W / 2, CY + (t.actualBoundingBoxAscent - t.actualBoundingBoxDescent) / 2);
    const d = c.getImageData(0, 0, W, H).data,
      pts = [],
      gap = Math.max(1.4, fs / 100);
    for (let y = 0; y < H; y += gap)
      for (let x = 0; x < W; x += gap) {
        const xi = x | 0, yi = y | 0;
        if (d[(yi * W + xi) * 4 + 3] > 128) pts.push([x + rnd(-gap / 2, gap / 2), y + rnd(-gap / 2, gap / 2)]);
      }
    return pts;
  }

  function build() {
    const pts = textPoints();
    for (let i = pts.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      [pts[i], pts[j]] = [pts[j], pts[i]];
    }
    baseY = pts.reduce((m, q) => Math.max(m, q[1]), 0) + 1;
    const N = Math.min(MAX_GRAINS, pts.length), old = P;
    // while tuned in (wave) the grains must not spring back to the letters, or a resize spells "Tune in" over the music
    const free = state === "wave" && !reduce;
    if (free) lastStep = -1;
    const sx = builtW ? W / builtW : 1; // the bed keeps its shape across a resize: stretch it to the new width
    builtW = W;
    P = [];
    for (let i = 0; i < N; i++) {
      const q = pts[i], o = old[i];
      P.push({
        tx: q[0], ty: q[1],
        x: o ? o.x * sx : rnd(0, W), y: o ? o.y : rnd(CY - 120, CY + 120),
        vx: 0, vy: 0,
        u: Math.random(), u2: Math.random(),
        off: Math.pow(Math.random(), 1.6) * 26, // how deep into the bed this grain lies
        kt: 0, kv: 0,
        ph: rnd(0, 6.28), ph2: rnd(0, 6.28),
        sp: free ? 0 : 1, wake: 0,
        r: o ? o.r : BLACK[0], g: o ? o.g : BLACK[1], b: o ? o.b : BLACK[2],
        tr: 0, tg: 0, tb: 0, cw: 0,
        cr: rnd(2, 5), // how quickly this grain changes colour
        ct: Math.random(),
      });
    }
    recolour(false);
  }

  const coloured = () => state === "wave" || (reduce && tuned);
  function recolour(spread) {
    for (const p of P) {
      let t = BLACK;
      if (coloured()) {
        const f = Math.min(1, Math.max(0, (p.tx - W * 0.15) / (W * 0.7)));
        const k = 0.55 * p.ct + 0.45 * f;
        t = feel.c1.map((a, i) => a + (feel.c2[i] - a) * k);
      }
      p.tr = t[0]; p.tg = t[1]; p.tb = t[2];
      p.cw = T + (spread ? rnd(0, 0.9) : rnd(0, 0.3)); // each grain starts its change at its own moment
    }
  }

  function resize() {
    dpr = Math.min(2, devicePixelRatio || 1);
    W = innerWidth;
    H = innerHeight;
    const r = stage.getBoundingClientRect();
    CY = r.top + r.height / 2;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    img = ctx.createImageData(cv.width, cv.height);
    buf = new Uint32Array(img.data.buffer);
    sz = Math.max(2, Math.round(dpr * 1.2));
    build();
  }

  function setState(s) {
    state = s;
    if (reduce) {
      recolour(true);
      return;
    }
    if (s === "wave") {
      P.forEach((p) => { p.sp = 0; p.vx = 0; p.vy = 0; });
      lastStep = -1;
    } else P.forEach((p) => { p.sp = 0; p.wake = T + rnd(0, 0.25); });
    recolour(true);
  }

  function frame(now) {
    const dt = Math.min(0.033, (now - lastT) / 1000);
    lastT = now;
    T += dt;
    const G = 1500, fl0 = baseY;
    const energy = feel.energy;
    let sv = 0;
    if (state === "wave") {
      const step = Math.floor(Math.max(0, clock()) * (feel.bpm / 60) * 4);
      if (step !== lastStep) {
        lastStep = step;
        sv = patternFor(feel.bpm)[((step % 16) + 16) % 16];
      }
    }
    const V = 380 + 420 * energy,
      breath = reduce ? 1 : 1 + 0.012 * Math.sin(T * 1.3),
      k = 48,
      c = 2 * Math.sqrt(k) * 0.7,
      damp = Math.exp(-7 * dt);
    buf.fill(0);
    for (const p of P) {
      if (state === "text" && p.sp === 0 && T >= p.wake) p.sp = 1;
      /* a kick lifts only the grains resting on the bed, so the sand never climbs */
      if (sv > 0.05 && state === "wave" && p.y > fl0 - p.off - 10 && p.u < Math.min(1, sv * 1.2 + 0.08)) {
        p.kv = V * sv * (0.35 + 0.65 * p.u2);
        p.kt = T + (Math.abs(p.x - W / 2) / W) * 0.12;
      }
      if (p.kt && T >= p.kt) {
        p.vy -= p.kv;
        p.vx += (Math.random() * 2 - 1) * 14 * (0.3 + p.kv / V);
        p.kt = 0;
      }
      if (p.sp) {
        const a = reduce ? 0 : 1.2 + 0.8 * Math.max(0, Math.sin(T * 0.8 + p.tx * 0.012));
        const tx = W / 2 + (p.tx - W / 2) * breath + Math.sin(T * 1.1 + p.ph) * a,
          ty = CY + (p.ty - CY) * breath + Math.cos(T * 1.4 + p.ph2) * a;
        p.vx += ((tx - p.x) * k - p.vx * c) * dt;
        p.vy += ((ty - p.y) * k - p.vy * c) * dt;
      } else if (state === "wave") {
        p.vy += G * dt;
        p.vx *= Math.exp(-5 * dt);
      } else {
        p.vx *= damp;
        p.vy *= damp;
      }
      if (!reduce) {
        const dx = p.x - mx, dy = p.y - my, d2 = dx * dx + dy * dy;
        if (d2 < RR) {
          const d = Math.sqrt(d2) + 0.001, q = 1 - d / R;
          p.vx += (dx / d) * q * q * PUSH * dt;
          p.vy += (dy / d) * q * q * PUSH * dt;
        }
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (state === "wave" && !p.sp) {
        const fl = fl0 - p.off;
        if (p.y > fl) {
          p.y = fl;
          if (p.vy > 70) { p.vy = -p.vy * 0.28; p.vx *= 0.6; } else { p.vy = 0; p.vx *= 0.8; }
        }
        if (p.x < 0) { p.x = 0; p.vx = Math.abs(p.vx) * 0.5; } else if (p.x > W) { p.x = W; p.vx = -Math.abs(p.vx) * 0.5; }
      }
      if (T >= p.cw) {
        const r = Math.min(1, dt * p.cr);
        p.r += (p.tr - p.r) * r; p.g += (p.tg - p.g) * r; p.b += (p.tb - p.b) * r;
      }
      const px = (p.x * dpr) | 0, py = (p.y * dpr) | 0;
      if (px < 0 || py < 0 || px >= cv.width - sz || py >= cv.height - sz) continue;
      const col = (255 << 24) | ((p.b | 0) << 16) | ((p.g | 0) << 8) | (p.r | 0);
      for (let yy = 0; yy < sz; yy++) {
        const o = (py + yy) * cv.width + px;
        for (let xx = 0; xx < sz; xx++) buf[o + xx] = col;
      }
    }
    ctx.putImageData(img, 0, 0);
    requestAnimationFrame(frame);
  }

  const track = (e) => { mx = e.clientX; my = e.clientY; };
  addEventListener("pointermove", track);
  addEventListener("pointerdown", track);
  document.addEventListener("pointerleave", () => { mx = my = -999; });

  /* rebuild when the window or the stage moves (e.g. a notice appears above it) */
  let rT, lastCY = 0, lastW = 0, lastH = 0;
  const maybeResize = () => {
    clearTimeout(rT);
    rT = setTimeout(() => {
      const r = stage.getBoundingClientRect(), cy = r.top + r.height / 2;
      if (Math.abs(cy - lastCY) > 2 || innerWidth !== lastW || innerHeight !== lastH) {
        lastCY = cy; lastW = innerWidth; lastH = innerHeight;
        resize();
      }
    }, 150);
  };
  addEventListener("resize", maybeResize);
  new ResizeObserver(maybeResize).observe(stage);

  document.fonts.load(FONT).then(() => document.fonts.ready).then(() => {
    const r = stage.getBoundingClientRect();
    lastCY = r.top + r.height / 2; lastW = innerWidth; lastH = innerHeight;
    resize();
    requestAnimationFrame(frame);
  });

  return {
    setTuned(on) {
      tuned = !!on;
      setState(on ? "wave" : "text");
    },
    setFeel(f) {
      if (!f) return;
      feel = { c1: hexRgb(f.c1), c2: hexRgb(f.c2), bpm: f.bpm, energy: f.energy };
      if (coloured()) recolour(true); // a new song: the grains change to its colours
    },
    setClock(fn) {
      clock = fn;
    },
  };
})();
