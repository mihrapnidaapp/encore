// Small shared helpers: DOM, formatting, events, toasts and dialogs.
import { icon } from "./icons.js";

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  }));

export const trimmed = (s) => String(s ?? "").trim();
export const nonEmpty = (s) => { const t = trimmed(s); return t ? t : null; };
export const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function formatTime(seconds) {
  if (!isFinite(seconds) || seconds <= 0) return "0:00";
  const t = Math.floor(seconds);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatBytes(b) {
  if (!b) return "0 MB";
  if (b >= 1073741824) return (b / 1073741824).toFixed(2) + " GB";
  return (b / 1048576).toFixed(1) + " MB";
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const compare = (a, b) => collator.compare(a, b);

/** Case and accent insensitive "contains". */
export function fold(s) {
  return String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

// ---------- events ----------
export class Emitter {
  constructor() { this.handlers = {}; }
  on(name, fn) { (this.handlers[name] ||= new Set()).add(fn); return () => this.handlers[name].delete(fn); }
  emit(name, data) { for (const fn of this.handlers[name] || []) fn(data); }
}
export const bus = new Emitter();

// ---------- toast ----------
let toastTimer;
export function toast(text, ms = 2400) {
  const el = $("#toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}

// ---------- haptics (Android only; iPhone ignores it) ----------
export const haptic = () => { try { navigator.vibrate?.(8); } catch { /* not supported */ } };

// ---------- dialogs ----------
/** Bottom action sheet. items: [{label, icon, danger, action}] or "-" for a divider. */
export function actionSheet(title, items) {
  return new Promise((resolve) => {
    const layer = document.createElement("div");
    layer.className = "layer";
    layer.innerHTML = `<div class="scrim"></div><div class="actions" role="menu">
      ${title ? `<div class="actions-title">${esc(title)}</div>` : ""}
      <div class="actions-list">${items.map((it, i) => it === "-" ? '<div class="actions-div"></div>'
        : `<button data-i="${i}" class="${it.danger ? "danger" : ""}${it.checked ? " checked" : ""}">
            ${it.icon ? icon(it.icon) : ""}<span>${esc(it.label)}</span>${it.checked ? icon("check", "right") : ""}</button>`).join("")}
      </div><button class="actions-cancel">Cancel</button></div>`;
    document.body.appendChild(layer);
    requestAnimationFrame(() => layer.classList.add("open"));
    const close = (v) => {
      layer.classList.remove("open");
      setTimeout(() => layer.remove(), 250);
      resolve(v);
    };
    layer.querySelector(".scrim").onclick = () => close(null);
    layer.querySelector(".actions-cancel").onclick = () => close(null);
    layer.querySelectorAll("[data-i]").forEach((b) => b.onclick = () => {
      const it = items[+b.dataset.i];
      close(it);
      setTimeout(() => it.action?.(), 10);
    });
  });
}

/** Small centred dialog with optional text field. Resolves to the text, true, or null. */
export function dialog({ title, message = "", input = null, ok = "OK", cancel = "Cancel", danger = false }) {
  return new Promise((resolve) => {
    const layer = document.createElement("div");
    layer.className = "layer";
    layer.innerHTML = `<div class="scrim"></div><div class="dialog">
      <div class="dialog-title">${esc(title)}</div>
      ${message ? `<div class="dialog-msg">${esc(message)}</div>` : ""}
      ${input !== null ? `<input class="field" value="${esc(input)}" autocomplete="off">` : ""}
      <div class="dialog-buttons">${cancel ? `<button class="c">${esc(cancel)}</button>` : ""}
      <button class="o ${danger ? "danger" : ""}">${esc(ok)}</button></div></div>`;
    document.body.appendChild(layer);
    requestAnimationFrame(() => layer.classList.add("open"));
    const field = layer.querySelector("input");
    if (field) setTimeout(() => { field.focus(); field.select(); }, 50);
    const close = (v) => {
      layer.classList.remove("open");
      setTimeout(() => layer.remove(), 200);
      resolve(v);
    };
    layer.querySelector(".scrim").onclick = () => close(null);
    layer.querySelector(".c")?.addEventListener("click", () => close(null));
    layer.querySelector(".o").onclick = () => close(field ? field.value : true);
    field?.addEventListener("keydown", (e) => { if (e.key === "Enter") close(field.value); });
  });
}

/** Full-height sheet with a header. Returns {el, body, close}. */
export function sheet(title, { left = null, right = null, cls = "" } = {}) {
  const layer = document.createElement("div");
  layer.className = "layer";
  layer.innerHTML = `<div class="scrim"></div><div class="sheet ${cls}">
    <div class="sheet-head"><div class="sl"></div><div class="st">${esc(title)}</div><div class="sr"></div></div>
    <div class="sheet-body"></div></div>`;
  document.body.appendChild(layer);
  const s = {
    el: layer,
    body: layer.querySelector(".sheet-body"),
    closed: false,
    onClose: null,
    close() {
      if (s.closed) return;
      s.closed = true;
      layer.classList.remove("open");
      setTimeout(() => layer.remove(), 300);
      s.onClose?.();
    },
    setTitle(t) { layer.querySelector(".st").textContent = t; },
  };
  const addButton = (slot, spec) => {
    if (!spec) return;
    const b = document.createElement("button");
    b.className = "link" + (spec.bold ? " bold" : "");
    b.textContent = spec.label;
    b.onclick = () => spec.action(s);
    layer.querySelector(slot).appendChild(b);
  };
  addButton(".sl", left);
  addButton(".sr", right || { label: "Done", bold: true, action: () => s.close() });
  layer.querySelector(".scrim").onclick = () => s.close();
  requestAnimationFrame(() => layer.classList.add("open"));
  return s;
}

/** Opens a file picker and resolves to the chosen files (empty array if cancelled). */
export function pickFiles(accept, multiple = true) {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = "none";
    document.body.appendChild(input);
    input.onchange = () => { resolve([...input.files]); input.remove(); };
    // iOS gives no event on cancel; the element is removed on the next pick.
    input.click();
  });
}

/** Loads an image file / blob into an <img>. */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("The image could not be read."));
    img.src = typeof src === "string" ? src : URL.createObjectURL(src);
  });
}

/** Resizes an image to at most `max` px (square crop when asked) and returns a JPEG blob. */
export async function prepareImage(src, { square = false, max = 1200, trimBars = true } = {}) {
  const img = src instanceof HTMLImageElement || src instanceof HTMLCanvasElement || src instanceof HTMLVideoElement
    ? src : await loadImage(src);
  let w = img.naturalWidth || img.videoWidth || img.width, h = img.naturalHeight || img.videoHeight || img.height;
  let sx = 0, sy = 0, sw = w, sh = h;
  // YouTube thumbnails are often 4:3 with black bars above and below a 16:9 picture.
  if (trimBars && Math.abs(w / h - 4 / 3) < 0.02) {
    const bar = Math.round((h - w * 9 / 16) / 2);
    if (bar > 4 && isBlackBand(img, w, h, bar)) { sy = bar; sh = h - bar * 2; }
  }
  if (square) {
    const side = Math.min(sw, sh);
    sx += (sw - side) / 2; sy += (sh - side) / 2; sw = sh = side;
  }
  const scale = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement("canvas");
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/jpeg", 0.86));
}

function isBlackBand(img, w, h, bar) {
  try {
    const c = document.createElement("canvas");
    c.width = 32; c.height = 32;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, w, Math.max(bar - 2, 1), 0, 0, 32, 32);
    const d = ctx.getImageData(0, 0, 32, 32).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
    return sum / (d.length / 4) / 3 < 18;
  } catch { return false; }
}

/** Simple drag-to-reorder for a list. Rows need a [data-grip] handle. onMove(from, to). */
export function makeReorderable(list, onMove) {
  list.addEventListener("pointerdown", (e) => {
    const grip = e.target.closest("[data-grip]");
    if (!grip) return;
    const row = grip.closest("[data-index]");
    if (!row) return;
    e.preventDefault();
    const rows = [...list.querySelectorAll("[data-index]")];
    const from = rows.indexOf(row);
    const h = row.getBoundingClientRect().height;
    const startY = e.clientY;
    let to = from;
    row.classList.add("dragging");
    grip.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dy = ev.clientY - startY;
      row.style.transform = `translateY(${dy}px)`;
      to = clamp(from + Math.round(dy / h), 0, rows.length - 1);
      rows.forEach((r, i) => {
        if (r === row) return;
        let shift = 0;
        if (from < to && i > from && i <= to) shift = -h;
        if (from > to && i < from && i >= to) shift = h;
        r.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      rows.forEach((r) => { r.style.transform = ""; });
      row.classList.remove("dragging");
      if (to !== from) onMove(from, to);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });
}
