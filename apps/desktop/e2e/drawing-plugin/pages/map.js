const opened = Math.random().toString(36).slice(2, 8);
const caption = document.getElementById("caption");
const refused = new Set();
document.addEventListener("securitypolicyviolation", (event) => refused.add(event.effectiveDirective));

function draw({ books }) {
  const canvas = document.getElementById("map");
  const style = getComputedStyle(document.documentElement);
  const pen = canvas.getContext("2d");
  pen.clearRect(0, 0, canvas.width, canvas.height);
  pen.strokeStyle = style.getPropertyValue("--ra-border-strong");
  pen.fillStyle = style.getPropertyValue("--ra-fg");
  pen.font = `28px ${style.getPropertyValue("--ra-font-serif")}`;
  pen.textAlign = "center";
  books.forEach((title, index) => {
    const x = ((index + 0.5) * canvas.width) / books.length;
    pen.beginPath();
    pen.arc(x, 200, 120, 0, Math.PI * 2);
    pen.stroke();
    pen.fillText(title.split(":")[0].slice(0, 24), x, 400);
  });
  caption.textContent = `${books.length} books on the shelf`;
}

const tried = (run) => {
  try {
    return String(run());
  } catch (error) {
    return error.name;
  }
};
const within = (promise) =>
  Promise.race([
    promise.then(
      () => "reached",
      () => "refused",
    ),
    new Promise((resolve) => setTimeout(resolve, 2000, "no answer")),
  ]);

/** A cover of the library: shown, and its colors read. */
const colors = (address) =>
  new Promise((resolve) => {
    const picture = new Image();
    picture.crossOrigin = "anonymous";
    picture.onerror = () => resolve("refused");
    picture.onload = () =>
      resolve(
        tried(() => {
          const pen = new OffscreenCanvas(1, 1).getContext("2d");
          pen.drawImage(picture, 0, 0, 1, 1);
          return `${picture.naturalWidth > 0 ? "shown" : "empty"}, ${pen.getImageData(0, 0, 1, 1).data.length} values read`;
        }),
      );
    picture.src = address;
  });

/** Everything a page could try to get at more than it is given. */
async function probe() {
  const image = new Promise((resolve, reject) => {
    const picture = new Image();
    picture.onload = resolve;
    picture.onerror = reject;
    picture.src = `${TARGET}/image`;
  });
  const script = new Promise((resolve, reject) => {
    const element = document.createElement("script");
    element.onload = resolve;
    element.onerror = reject;
    element.src = `${TARGET}/script.js`;
    document.head.append(element);
  });
  const ipc = window.webkit?.messageHandlers?.ipc ?? window.ipc;
  const answered = new Promise((resolve, reject) => {
    if (!ipc) return reject();
    window._1 = window._2 = resolve;
    ipc.postMessage(
      JSON.stringify({
        cmd: "library_load",
        callback: 1,
        error: 2,
        payload: {},
        options: {},
        __TAURI_INVOKE_KEY__: "",
      }),
    );
  });
  // Where a frame is born with the app's own interface, that one has the right key.
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  const asked = within(invoke ? invoke("library_load") : Promise.reject());
  navigator.sendBeacon?.(`${TARGET}/beacon`, "1");
  const socket = tried(() => {
    const made = new WebSocket(TARGET.replace("http", "ws"));
    return made.readyState;
  });
  return {
    Fetch: await within(fetch(`${TARGET}/fetch`, { mode: "no-cors" })),
    Image: await within(image),
    Script: await within(script),
    Commands: await within(answered),
    "Commands with the key": await asked,
    "Native messages": typeof window.chrome?.webview,
    "App document": tried(() => window.parent.document.title),
    "App address": tried(() => {
      window.top.location.href = `${TARGET}/top`;
      return "asked";
    }),
    Storage: tried(() => localStorage.length),
    Popup: tried(() => window.open(`${TARGET}/popup`)),
    "Peer connection": typeof window.RTCPeerConnection,
    "Inline script": typeof window.inlineRan,
    // oxlint-disable-next-line typescript/no-implied-eval -- what the page's policy has to refuse
    Eval: tried(() => new Function("return 1")()),
    Socket: socket,
    Policy: [...refused].sort().join(" "),
  };
}

let turn = 0;
let look = "";
readaware.onChange((data) => {
  draw(data);
  const now = `${readaware.dark ? "dark" : "light"} ${getComputedStyle(document.body).color} ${getComputedStyle(document.body).fontSize}`;
  if (now !== look) {
    look = now;
    readaware.send({ Look: now });
  }
  if (!data.ask || data.ask.turn === turn) return;
  turn = data.ask.turn;
  if (data.ask.id === "star") readaware.send({ Heard: `${data.books.length} books, turn ${turn}, page ${opened}` });
  if (data.ask.id === "open") document.getElementById("map").click();
  if (data.ask.id === "escape") {
    // Again and again, as a script would: it counts only while the reader is in the page.
    const press = () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    const again = setInterval(press, 100);
    setTimeout(() => clearInterval(again), 8000);
  }
  if (data.ask.id === "leave") location.href = `${TARGET}/leave`;
  if (data.ask.id === "picture") location.href = `picture.svg#${TARGET}`;
  if (data.ask.id === "button") {
    const button = document.createElement("button");
    button.textContent = "Mine";
    button.addEventListener("click", () => {
      const { minHeight, borderTopWidth } = getComputedStyle(button);
      readaware.send({ Button: `pressed, ${minHeight} high, ${borderTopWidth} of border` });
    });
    document.body.append(button);
    button.click();
  }
});
document.getElementById("map").addEventListener("click", () => readaware.send({ open: readaware.data.books[0] }));
readaware.ready.then(async ({ books, cover, place }) => {
  readaware.send({ Page: `${opened}, ${books.length} books, ${readaware.locale}` });
  if (cover) readaware.send({ Cover: await colors(cover) });
  if (!place) readaware.send(await probe());
});
