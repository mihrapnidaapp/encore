// Settings saved in localStorage. Key names follow the iOS app (Prefs, eq.*, pe.*).
const DEFAULTS = {
  autoCovers: true,
  autoLyrics: true,
  cleanTitles: true,
  videoHeight: 1080,
  resumeLong: true,
  crossfade: 0,
  serverURL: "",
  serverKey: "",
};

export const Prefs = {
  get(key) {
    const raw = localStorage.getItem(key);
    if (raw === null) return DEFAULTS[key];
    try { return JSON.parse(raw); } catch { return raw; }
  },
  set(key, value) { localStorage.setItem(key, JSON.stringify(value)); },
};

export const serverBase = () => String(Prefs.get("serverURL") || "").trim().replace(/\/+$/, "");
export const hasServer = () => !!serverBase() && !!String(Prefs.get("serverKey") || "").trim();
