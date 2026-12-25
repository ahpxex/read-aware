// The pen the marketing pictures are drawn with, in the manner of Hugh Thomson's
// plates: devices standing like folding screens, the floor, and the shade under
// what stands on it. `illustrations/picture.html` and `app-store/picture.html`
// load it as a plain script, so that both open from disk.

/** How heavy a device's lines are, for the size it is drawn at. */
globalThis.LINES = {
  fine: {
    ...{ drop: 3, side: 2.4, screenLine: [1.6, 0.5], frame: 4.2 },
    tick: { gap: 5.2, gapDrift: 1.1, slant: 2.5, slantDrift: 1, weight: 1.9 },
  },
  bold: {
    ...{ drop: 4, side: 4, screenLine: [2.6, 0.6], frame: 7 },
    tick: { gap: 9, gapDrift: 1.8, slant: 4, slantDrift: 1.6, weight: 3.1 },
  },
};

/** A pen for one picture: `parts` collects its SVG. `standOn` sets the height its floor is at, before anything is drawn. */
globalThis.createPen = function createPen({ dark, lines }) {
  let ground = 0;
  const standOn = (height) => {
    ground = height;
  };
  const INK = dark ? "#cfc9c0" : "#1b1917";
  const PAPER = dark ? "#161311" : "#fff";

  // The same drawing every time.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const jitter = (reach) => (random() - 0.5) * 2 * reach;
  const n2 = (value) => value.toFixed(2);
  const parts = [];
  const ink = (d, opacity = 1) => parts.push(`<path d="${d}" fill="${INK}" opacity="${opacity}"/>`);

  // One pen stroke: it swells in the middle and lifts off at both ends.
  function stroke(x1, y1, x2, y2, weight) {
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const steps = Math.max(4, Math.floor(length / 45));
    const [nx, ny] = [-(y2 - y1) / length, (x2 - x1) / length];
    const phase = random() * 6;
    const there = [];
    const back = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const half = (weight / 2) * (0.45 + 0.55 * Math.sin(Math.PI * Math.max(0.02, t))) * (1 + jitter(0.18));
      const drift = Math.sin(t * 5 + phase) * 0.7 + jitter(0.25);
      const x = x1 + (x2 - x1) * t + nx * drift;
      const y = y1 + (y2 - y1) * t + ny * drift;
      there.push(`${n2(x + nx * half)} ${n2(y + ny * half)}`);
      back.unshift(`${n2(x - nx * half)} ${n2(y - ny * half)}`);
    }
    return `M${there.concat(back).join("L")}Z`;
  }

  // A line round a panel whose path and weight drift slowly, as a pen held along a ruler does.
  function outline(x, y, w, h, r, weight, drift = 1.3) {
    const points = [];
    const corner = (cx, cy, from) => {
      for (let i = 0; i <= 8; i++) {
        const a = from + ((i / 8) * Math.PI) / 2;
        points.push([cx + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a)]);
      }
    };
    const side = (x1, y1, x2, y2, nx, ny) => {
      const steps = Math.max(2, Math.floor(Math.hypot(x2 - x1, y2 - y1) / 22));
      for (let i = 1; i < steps; i++) points.push([x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps, nx, ny]);
    };
    corner(x + w - r, y + r, -Math.PI / 2);
    side(x + w, y + r, x + w, y + h - r, 1, 0);
    corner(x + w - r, y + h - r, 0);
    side(x + w - r, y + h, x + r, y + h, 0, 1);
    corner(x + r, y + h - r, Math.PI / 2);
    side(x, y + h - r, x, y + r, -1, 0);
    corner(x + r, y + r, Math.PI);
    side(x + r, y, x + w - r, y, 0, -1);

    // Whole waves only, so the line meets itself where it started.
    const waves = [1, 2, 3, 5, 8, 13, 21].map((k) => [k, random() * 6.3, random() * 6.3, 1 / Math.sqrt(k)]);
    const outer = [];
    const inner = [];
    points.forEach(([px, py, nx, ny], i) => {
      const t = (i / points.length) * Math.PI * 2;
      let offset = 0;
      let swell = 0;
      for (const [k, a, b, size] of waves) {
        offset += Math.sin(k * t + a) * size;
        swell += Math.sin((k + 4) * t + b) * size;
      }
      offset *= drift * 0.55;
      const half = (weight / 2) * (1 + swell * 0.16);
      outer.push([px + nx * (offset + half), py + ny * (offset + half)]);
      inner.push([px + nx * (offset - half), py + ny * (offset - half)]);
    });
    const smooth = (loop) => {
      const middle = (a, b) => `${n2((a[0] + b[0]) / 2)} ${n2((a[1] + b[1]) / 2)}`;
      const curves = loop.map((c, i) => `Q${n2(c[0])} ${n2(c[1])} ${middle(c, loop[(i + 1) % loop.length])}`);
      return `M${middle(loop.at(-1), loop[0])}${curves.join("")}Z`;
    };
    return `<path fill-rule="evenodd" fill="${INK}" d="${smooth(outer)}${smooth(inner)}"/>`;
  }

  // A device stands on the ground like the panel of a folding screen. `edge` is
  // how much of its side shows, on the right, or on the left when negative; the
  // side is ruled with short ticks, as Thomson ruled his screen's.
  function device({ id, x, width, height, radius, bezel, edge, image }) {
    const w = width + bezel * 2;
    const h = height + bezel * 2;
    const y = ground - h;
    const { drop, side, tick, screenLine, frame } = lines;
    parts.push(
      `<rect x="${x + edge}" y="${y + drop}" width="${w}" height="${h - drop}" rx="${radius}" fill="${PAPER}"/>`,
      outline(x + edge, y + drop, w, h - drop, radius, side),
    );
    let ticks = "";
    for (let at = y + radius * 0.8; at < ground - radius * 0.6; at += tick.gap + jitter(tick.gapDrift)) {
      const from = edge > 0 ? x + w - 1 : x + 1;
      ticks += stroke(
        from,
        at,
        from + edge * (0.86 + jitter(0.1)),
        at + tick.slant + jitter(tick.slantDrift),
        tick.weight,
      );
    }
    ink(ticks);
    const screen = `x="${x + bezel}" y="${y + bezel}" width="${width}" height="${height}"`;
    parts.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${PAPER}"/>`,
      `<clipPath id="${id}"><rect ${screen} rx="${radius - bezel}"/></clipPath>`,
      `<image href="${image}" ${screen} preserveAspectRatio="none" clip-path="url(#${id})"/>`,
      outline(x + bezel - 1, y + bezel - 1, width + 2, height + 2, radius - bezel + 1, ...screenLine),
      outline(x, y, w, h, radius, frame),
    );
    return { x, y, right: x + w, middle: x + w / 2 };
  }

  // `foot` is the height in the cut-out, in its own pixels, that stands on the ground.
  function figure(name, { x, scale, foot, width, height }) {
    const box = `x="${x}" y="${ground + 8 - foot * scale}" width="${width * scale}" height="${height * scale}"`;
    parts.push(`<image href="${name}" ${box}/>`);
  }

  function floor(from, to, depth) {
    let d = "";
    for (let i = 0; i < (to - from) / 9; i++) {
      const t = random();
      const x = from + (to - from) * random();
      const y = ground - 2 + depth * t * t;
      const length = (60 + random() * 120) * (1 - t * 0.4);
      d += stroke(x, y, x + length, y - length * 0.056 + jitter(1.5), 1.2 + random() * 1.1);
    }
    ink(d, 0.8);
  }

  // The dark right under what stands there.
  function shade(from, to, weight = 2.2) {
    let d = "";
    for (let x = from; x < to; x += 4.2 + jitter(1.2)) {
      const length = 20 + random() * 18;
      d += stroke(x, ground + 1 + jitter(2), x + length * 1.5, ground + 7 + jitter(4) + length * 0.12, weight);
    }
    ink(d);
  }

  return { parts, INK, PAPER, standOn, device, figure, floor, shade };
};
