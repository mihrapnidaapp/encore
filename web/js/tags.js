// Reads song tags (title, artist, album, genre, year, track number, lyrics, cover) from
// MP3 (ID3v2) and M4A/MP4 (iTunes "ilst") files. Only the needed bytes are read.

const latin1 = new TextDecoder("latin1");
const utf8 = new TextDecoder("utf-8");
const utf16le = new TextDecoder("utf-16le");
const utf16be = new TextDecoder("utf-16be");

const readBytes = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());
const str4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];

export async function readTags(file) {
  try {
    const head = await readBytes(file, 0, 12);
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return await readID3(file, head);
    if (str4(head, 4) === "ftyp") return await readMP4(file);
  } catch (e) {
    console.warn("Tags could not be read", file.name, e);
  }
  return {};
}

// ---------------------------------------------------------------- ID3v2

function decodeText(b, enc) {
  if (!b.length) return "";
  let s;
  if (enc === 0) s = latin1.decode(b);
  else if (enc === 3) s = utf8.decode(b);
  else if (enc === 1) {
    if (b[0] === 0xfe && b[1] === 0xff) s = utf16be.decode(b.subarray(2));
    else if (b[0] === 0xff && b[1] === 0xfe) s = utf16le.decode(b.subarray(2));
    else s = utf16le.decode(b);
  } else s = utf16be.decode(b);
  return s.replace(/\u0000+$/, "").replace(/\u0000/g, " / ").trim();
}

/** Finds the end of a null-terminated string in the given encoding. */
function termEnd(b, start, enc) {
  if (enc === 1 || enc === 2) {
    for (let i = start; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i;
    return b.length;
  }
  const i = b.indexOf(0, start);
  return i < 0 ? b.length : i;
}

async function readID3(file, head) {
  const major = head[3];
  const flags = head[5];
  const size = syncsafe(head, 6);
  const b = await readBytes(file, 10, 10 + size);
  const tags = {};
  let o = 0;
  if (flags & 0x40) o += major === 4 ? syncsafe(b, 0) : u32(b, 0) + 4; // extended header
  const v22 = major === 2;
  while (o + (v22 ? 6 : 10) <= b.length) {
    const id = v22 ? String.fromCharCode(b[o], b[o + 1], b[o + 2]) : str4(b, o);
    if (!/^[A-Z0-9]{3,4}$/.test(id)) break;
    const fsize = v22 ? (b[o + 3] << 16) | (b[o + 4] << 8) | b[o + 5]
      : major === 4 ? syncsafe(b, o + 4) : u32(b, o + 4);
    const start = o + (v22 ? 6 : 10);
    const data = b.subarray(start, start + fsize);
    o = start + fsize;
    if (!fsize || !data.length) continue;
    const enc = data[0];
    const text = () => decodeText(data.subarray(1), enc);
    switch (id) {
      case "TIT2": case "TT2": tags.title = text(); break;
      case "TPE1": case "TP1": tags.artist = text(); break;
      case "TALB": case "TAL": tags.album = text(); break;
      case "TCON": case "TCO": tags.genre = text().replace(/^\((\d+)\)$/, "").replace(/^\(\d+\)/, ""); break;
      case "TYER": case "TYE": case "TDRC": tags.year = text().slice(0, 4); break;
      case "TRCK": case "TRK": { const n = parseInt(text(), 10); if (n > 0) tags.trackNumber = n; break; }
      case "USLT": case "ULT": {
        const descEnd = termEnd(data, 4, enc);
        const textStart = descEnd + (enc === 1 || enc === 2 ? 2 : 1);
        tags.lyrics = decodeText(data.subarray(textStart), enc);
        break;
      }
      case "APIC": case "PIC": {
        if (tags.cover) break;
        let p = 1, mime;
        if (id === "PIC") { mime = "image/" + latin1.decode(data.subarray(1, 4)).toLowerCase().replace("jpg", "jpeg"); p = 4; }
        else { const e = data.indexOf(0, 1); mime = latin1.decode(data.subarray(1, e)) || "image/jpeg"; p = e + 1; }
        p += 1; // picture type
        p = termEnd(data, p, enc) + (enc === 1 || enc === 2 ? 2 : 1);
        if (!mime.includes("/")) mime = "image/" + mime;
        tags.cover = new Blob([data.slice(p)], { type: mime });
        break;
      }
    }
  }
  return tags;
}

// ---------------------------------------------------------------- MP4 / M4A

async function readMP4(file) {
  // Walk the top-level boxes to find "moov" (it may be at the end of the file).
  let pos = 0, moov = null;
  for (let guard = 0; pos < file.size && guard < 200; guard++) {
    const h = await readBytes(file, pos, pos + 16);
    if (h.length < 8) break;
    let size = u32(h, 0);
    const type = str4(h, 4);
    if (size === 1) size = Number((BigInt(u32(h, 8)) << 32n) + BigInt(u32(h, 12)));
    else if (size === 0) size = file.size - pos;
    if (size < 8) break;
    if (type === "moov") { moov = await readBytes(file, pos, pos + size); break; }
    pos += size;
  }
  if (!moov) return {};
  const ilst = findPath(moov, 8, moov.length, ["udta", "meta", "ilst"]);
  if (!ilst) return {};
  const tags = {};
  for (const [type, s, e] of boxes(moov, ilst[0], ilst[1])) {
    const d = boxes(moov, s, e).find((x) => x[0] === "data");
    if (!d) continue;
    const kind = u32(moov, d[1]) & 0xffffff;
    const payload = moov.subarray(d[1] + 8, d[2]);
    const text = () => utf8.decode(payload).trim();
    switch (type) {
      case "©nam": tags.title = text(); break;
      case "©ART": tags.artist = text(); break;
      case "aART": if (!tags.artist) tags.artist = text(); break;
      case "©alb": tags.album = text(); break;
      case "©gen": tags.genre = text(); break;
      case "©day": tags.year = text().slice(0, 4); break;
      case "©lyr": tags.lyrics = text(); break;
      case "trkn": { const n = (payload[2] << 8) | payload[3]; if (n > 0) tags.trackNumber = n; break; }
      case "covr": if (!tags.cover) tags.cover = new Blob([payload.slice()], { type: kind === 14 ? "image/png" : "image/jpeg" }); break;
    }
  }
  return tags;
}

/** Lists child boxes as [type, contentStart, end]. */
function boxes(b, start, end) {
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    const size = u32(b, o);
    if (size < 8 || o + size > end) break;
    out.push([latin1.decode(b.subarray(o + 4, o + 8)), o + 8, o + size]);
    o += size;
  }
  return out;
}

function findPath(b, start, end, path) {
  let s = start, e = end;
  for (const name of path) {
    const hit = boxes(b, s, e).find((x) => x[0] === name);
    if (!hit) return null;
    [, s, e] = hit;
    // "meta" is usually a full box with 4 bytes of version/flags before its children.
    if (name === "meta" && str4(b, s + 4) !== "hdlr") s += 4;
  }
  return [s, e];
}
