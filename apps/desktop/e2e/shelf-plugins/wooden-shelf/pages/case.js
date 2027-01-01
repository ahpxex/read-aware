const room = document.getElementById("case");
const label = document.getElementById("label");

/** The same book has the same spine every time. */
const number = (text) => [...text].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)) >>> 0, 7);
/** What a publisher put on a spine: no subtitle, no praise. */
const short = (title) =>
  title
    .replace(/^.{2,8}：(?=\S)/u, "")
    .split(/[（(【[:：;/]| — /u)[0]
    .trim() || title;
const wide = (text) => /[\u3000-\u9fff\uff00-\uffef]/u.test(text);

/** Cloth for a book without a cover. */
const CLOTH = [
  [110, 44, 40],
  [43, 72, 66],
  [52, 60, 96],
  [122, 92, 46],
  [74, 56, 82],
  [134, 74, 46],
  [64, 78, 52],
  [214, 200, 172],
];

const light = ([r, g, b]) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;
const css = ([r, g, b]) => `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
/** A dye as cloth takes it: nothing glares and nothing is pure white. */
function dye(color) {
  const grey = light(color) * 255;
  const calm = color.map((value) => grey + (value - grey) * 0.82);
  const most = Math.max(...calm);
  return calm.map((value) => (most > 222 ? (value / most) * 222 : value) * 0.95 + 4);
}

const known = new Map();
/** The color of a cover along its left edge, where it goes round to the spine. */
function clothOf(book) {
  if (!book.coverUrl) return Promise.resolve(CLOTH[number(book.title) % CLOTH.length]);
  if (!known.has(book.coverUrl))
    known.set(
      book.coverUrl,
      new Promise((resolve) => {
        const image = new Image();
        image.crossOrigin = "anonymous";
        const read = () => {
          const small = new OffscreenCanvas(20, 30).getContext("2d", { willReadFrequently: true });
          small.drawImage(image, 0, 0, 20, 30);
          const { data } = small.getImageData(0, 4, 3, 22);
          const sum = [0, 0, 0];
          for (let at = 0; at < data.length; at += 4) for (const part of [0, 1, 2]) sum[part] += data[at + part];
          resolve(dye(sum.map((value) => value / (data.length / 4))));
        };
        image.src = book.coverUrl;
        // Decoded beside the page and not in its way.
        image.decode().then(read, () => resolve(CLOTH[number(book.title) % CLOTH.length]));
      }),
    );
  return known.get(book.coverUrl);
}

const element = (name, className, ...children) => {
  const made = document.createElement(name);
  made.className = className;
  made.append(...children);
  return made;
};

function show(thing, book) {
  const title = element("b", "");
  title.textContent = short(book.title);
  label.replaceChildren(title, book.author ?? "");
  const at = thing.getBoundingClientRect();
  const { width, height } = label.getBoundingClientRect();
  const left = Math.min(innerWidth - width - 12, Math.max(12, at.left + at.width / 2 - width / 2));
  const above = at.top - height - 20;
  label.style.left = `${left}px`;
  label.style.top = `${above > 8 ? above : at.bottom - height - 24}px`;
  label.classList.add("shown");
}
const hide = () => label.classList.remove("shown");

const pen = document.createElement("canvas").getContext("2d");
/** Measured about as large as it is shown: small type is wider for its size than large. */
const MEASURED = 13;
const widths = new Map();
function em(letter) {
  // Chinese and Japanese stand upright, one under the other, with room between them.
  if (wide(letter)) return 1.12;
  // Letter by letter, and each letter once: thousands of titles are made of the same few.
  if (!widths.has(letter)) widths.set(letter, pen.measureText(letter).width / MEASURED + 0.02);
  return widths.get(letter);
}
/** How long a line is, in ems of its type. */
const ems = (text) => [...text].reduce((sum, letter) => sum + em(letter), 0);
/** As many whole words as two lines hold. */
function cut(name, line) {
  const words = name.split(" ");
  const fits = (many) => {
    let [lines, left] = [1, line];
    for (const word of words.slice(0, many)) {
      const long = ems(`${word} `);
      if (long > left) [lines, left] = [lines + 1, line];
      left -= long;
    }
    return lines < 3;
  };
  let many = words.length;
  while (many > 1 && !fits(many)) many -= 1;
  return many === words.length
    ? name
    : `${words
        .slice(0, many)
        .join(" ")
        .replace(/[,.;]$/, "")}…`;
}

/** A book as it stands: how wide, how tall, and its element, made when its shelf is. */
function stand(book, tallest) {
  const look = number(book.id + book.title);
  const scale = tallest / 250;
  const face = book.starred && book.coverUrl;
  const tall = Math.round((face ? 206 : 178 + (look % 46)) * scale);
  const pages = Math.log2(Math.max(1, (book.fileSize ?? 400_000) / 150_000));
  const name = short(book.title);
  // The family name, where a third of the spine holds it at a size one can read.
  const author = short(book.author ?? "")
    .split(/[·•\s]/u)
    .at(-1);
  const authorSize = author ? Math.min(10.5, (tall * 0.34) / ems(author)) : 0;
  const twoSize = Math.max(11, Math.round(13 * scale));
  const space = (signed) => tall - 54 - (signed ? authorSize * ems(author) + 10 : 0);
  /** Whether the whole title stands there, at a size one can read. */
  const holds = (length) => length / ems(name) >= 11 || (name.includes(" ") && cut(name, length / twoSize) === name);
  // The name of the book comes first: where both do not fit, its author's is left out.
  const signed = authorSize >= 8 && (holds(space(true)) || !holds(space(false)));
  const length = space(signed);
  const longest = Math.max(...name.split(" ").map(ems));
  /** The largest type its title has room for, at one line. */
  const fits = length / ems(name);
  const two = !face && fits < 12 && name.includes(" ");
  const thick = face
    ? Math.round((tall * 2) / 3)
    : Math.round(Math.min(54, Math.max(two ? 42 : 28, 26 + pages * 4.5 + ((look >> 5) % 9))) * Math.max(scale, 0.85));
  const build = () => {
    const body = element("div", "");
    const thing = element("div", `thing ${face ? "face" : "spine"}`, body);
    if (!face) thing.classList.add(["banded", "lined", "plain"][(look >> 3) % 3]);
    thing.style.height = `${tall}px`;
    thing.style.width = `${thick}px`;
    thing.style.setProperty("--tall", `${tall}px`);
    thing.setAttribute("role", "button");
    thing.tabIndex = 0;
    thing.setAttribute("aria-label", book.author ? `${book.title}, ${book.author}` : book.title);
    if (face) body.style.backgroundImage = `url("${book.coverUrl}")`;
    else {
      const line = (role, text, size) => {
        const made = element("span", role, text);
        made.lang = wide(text) ? "zh" : "en";
        made.style.setProperty("--size", `${size}px`);
        return made;
      };
      body.append(
        two
          ? line("title two", cut(name, length / twoSize), Math.min(twoSize, length / longest))
          : line("title", name, Math.min(thick * 0.5, 19, fits)),
      );
      if (signed) body.append(line("author", author, authorSize));
    }
    void clothOf(book).then((color) => {
      body.style.setProperty("--cloth", css(color));
      body.style.setProperty("--ink", light(color) > 0.56 ? "#2b1a0e" : "#f8ecd2");
    });
    const open = () => {
      thing.classList.add("taken");
      hide();
      readaware.send({ open: book.id });
      setTimeout(() => thing.classList.remove("taken"), 900);
    };
    thing.addEventListener("click", open);
    thing.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        open();
      }
    });
    thing.addEventListener("pointerenter", ({ pointerType }) => pointerType === "mouse" && show(thing, book));
    thing.addEventListener("pointerleave", hide);
    thing.addEventListener("focus", () => thing.matches(":focus-visible") && show(thing, book));
    thing.addEventListener("blur", hide);
    return thing;
  };
  return { book, face, tall, room: thick + (face ? 28 : 0), build };
}

const PLANT = `<svg viewBox="0 0 90 130" width="90" height="130" aria-hidden="true"><defs><linearGradient id="pot"><stop offset="0" stop-color="#9c9184"/><stop offset=".3" stop-color="#ece3d3"/><stop offset="1" stop-color="#857a6c"/></linearGradient></defs><g fill="none" stroke="#4c6b43" stroke-width="2"><path d="M45 88C42 62 30 44 16 34M45 88c-1-30 2-50 10-70M45 88c4-22 14-36 30-42M45 88C38 72 24 64 8 64M45 88c8-12 20-16 36-14"/></g><g fill="#5f8453"><path d="M16 34C4 30 0 18 4 10c12 2 18 12 12 24z"/><path d="M55 18C48 8 52-2 60-2c6 8 4 18-5 20z" transform="translate(0 4)"/><path d="M75 46c2-12 10-18 15-16 0 10-5 17-15 16z"/><path d="M8 64C0 60-2 50 2 46c8 4 11 11 6 18z" transform="translate(2 2)"/></g><g fill="#7a9c68"><path d="M34 52c-12-2-16-12-14-20 10 2 17 10 14 20z"/><path d="M48 46c-8-8-8-18-2-24 8 6 9 16 2 24z"/><path d="M62 60c0-12 8-18 16-18 0 10-6 18-16 18z"/><path d="M26 68C16 72 8 68 6 62c8-4 17-2 20 6z"/><path d="M66 76c6-8 16-8 22-4-4 8-14 10-22 4z"/></g><path d="M22 86h46l-5 38c0 4-4 6-8 6H35c-4 0-8-2-8-6z" fill="url(#pot)"/><path d="M20 84h50v7H20z" fill="url(#pot)"/></svg>`;

/** The books shelf by shelf: as many as fit, and no more than it takes for the wall in sight to look lived in. */
function arrange(things, width, visible) {
  const all = things.reduce((sum, { room }) => sum + room, 0);
  const full = Math.min(width, Math.max(width * 0.42, (all / visible) * 1.04));
  const rows = [[]];
  let left = full;
  for (const thing of things) {
    if (thing.room > left && rows.at(-1).length) {
      rows.push([]);
      left = full;
    }
    rows.at(-1).push(thing);
    left -= thing.room;
  }
  return rows;
}

/**
 * A shelf's books are made when it comes near: a library of thousands is not hung up all at once.
 * What is in sight at once, and the shelves around it one to a frame.
 */
const waiting = new Set();
function fillNext() {
  const [shelf] = waiting;
  if (!shelf) return;
  waiting.delete(shelf);
  shelf.fill();
  requestAnimationFrame(fillNext);
}
const near = new IntersectionObserver(
  (seen) => {
    const idle = waiting.size === 0;
    for (const { target, isIntersecting, boundingClientRect } of seen) {
      if (!isIntersecting) continue;
      near.unobserve(target);
      if (boundingClientRect.top < innerHeight && boundingClientRect.bottom > 0) target.fill();
      else waiting.add(target);
    }
    if (idle && waiting.size) requestAnimationFrame(fillNext);
  },
  { root: document.body, rootMargin: "100%" },
);

/** Puts the books on shelves as wide as the room, and fills the rest of the wall with empty ones. */
function build({ books }) {
  const styles = getComputedStyle(document.documentElement);
  const size = (name) => Number.parseFloat(styles.getPropertyValue(name));
  const tallest = size("--shelf");
  const width = room.clientWidth - 2 * Math.max(28, innerWidth * 0.03);
  const visible = Math.max(1, Math.floor(innerHeight / (tallest + size("--board"))));
  const rows = arrange(
    books.map((book) => stand(book, tallest)),
    width,
    visible,
  );
  const count = Math.max(rows.length, Math.ceil(innerHeight / (tallest + size("--board"))));
  let planted = false;
  const fill = (shelf, row, index) => {
    shelf.append(...row.map((standing) => standing.build()));
    const free = width - row.reduce((sum, { room }) => sum + room, 0);
    const last = row.at(-1);
    if (!last || free < 120) return;
    // Where there is room, some books stand at the other end, and the last of the others leans.
    const split =
      free > width * 0.25 && row.length > 7 ? Math.round(row.length * [0.68, 0.4, 0.8][index % 3]) : row.length;
    const before = shelf.children[split - 1];
    before.classList.add("last");
    if (!row[split - 1].face && split > 2) before.classList.add("leans");
    if (free > 330 && !planted && tallest > 200) {
      planted = true;
      before.insertAdjacentHTML("afterend", `<div class="plant">${PLANT}</div>`);
    }
  };
  near.disconnect();
  waiting.clear();
  room.replaceChildren(
    ...Array.from({ length: count }, (_, index) => {
      const shelf = element("div", "shelf");
      const row = rows[index];
      if (row) {
        shelf.fill = () => fill(shelf, row, index);
        near.observe(shelf);
      }
      return shelf;
    }),
  );
}

let drawnAt = 0;
/** Draws what there is now, once the type it is measured in is here. */
async function draw() {
  const font = `${MEASURED}px ${getComputedStyle(document.documentElement).getPropertyValue("--ra-font-serif") || "serif"}`;
  // A font that does not come leaves the next of the family, which is there.
  await document.fonts.load(font, "Aa Яя").catch(() => {});
  pen.font = font;
  widths.clear();
  drawnAt = innerWidth;
  document.documentElement.toggleAttribute("data-still", readaware.reducedMotion);
  hide();
  build(readaware.data);
}
readaware.onChange(draw);
addEventListener("resize", () => readaware.data && innerWidth !== drawnAt && draw());
addEventListener("scroll", hide, { passive: true, capture: true });
