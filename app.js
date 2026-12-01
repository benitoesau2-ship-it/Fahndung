"use strict";
/* =========================================================================
   Fahndung – Verfolgungsjagd: Gejagte zu Fuß, Jäger mit Auto, Fahrrad oder zu Fuß; GPS-Standortmeldungen
   Daten: Firebase Firestore (Compat-SDK), Karte: Leaflet + OpenStreetMap
   ========================================================================= */

/* ---------- Helfer ---------- */
const $ = (s, r = document) => r.querySelector(s);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const rid = (n = 16) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
const CODE_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), b => CODE_ABC[b % CODE_ABC.length]).join("");
const newJoinCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => CODE_ABC[b % CODE_ABC.length]).join("");
const sha256 = async t => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t))), b => b.toString(16).padStart(2, "0")).join("");
const pad = n => String(n).padStart(2, "0");
function dur(ms) { ms = Math.max(0, ms); const s = Math.floor(ms / 1000); const hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60; return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`; }
const clock = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function ago(t) { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "gerade eben" : m < 60 ? `vor ${m} Min.` : `vor ${Math.floor(m / 60)} Std. ${m % 60} Min.`; }
function flaps(str, size) { return h("div", { class: "flaps " + size, "aria-label": str }, [...str].map(c => h("span", { class: /[:.\s,]/.test(c) ? "sep" : null, "aria-hidden": "true" }, c === " " ? " " : c))); }
function km(a, b) { const R = 6371, r = x => x * Math.PI / 180; const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); }
const fmtKm = d => d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(d < 10 ? 1 : 0).replace(".", ",")} km`;
const fmtCoord = p => `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
const buzz = p => { try { navigator.vibrate?.(p); } catch {} };
/* Ton: Browser erlauben Töne erst nach einer Berührung der Seite. Deshalb wird der Ton beim ersten Tippen
   „freigeschaltet“ und kann danach jederzeit abgespielt werden, solange die App offen ist. */
let audioCtx = null;
function unlockAudio() { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === "suspended") audioCtx.resume(); } catch {} }
document.addEventListener("pointerdown", unlockAudio, { passive: true });
document.addEventListener("keydown", unlockAudio);
function chime() { // kurzes „Bimmeln“: drei helle Töne
  window.__chimes = (window.__chimes || 0) + 1;
  try {
    unlockAudio(); const c = audioCtx; if (!c) return; const t = c.currentTime;
    [988, 1319, 1976].forEach((f, i) => {
      const o = c.createOscillator(), g = c.createGain(), s0 = t + i * 0.16;
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, s0); g.gain.exponentialRampToValueAtTime(0.4, s0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s0 + 0.6);
      o.connect(g).connect(c.destination); o.start(s0); o.stop(s0 + 0.65);
    });
  } catch {}
}
const MODES = ["Geht", "Rennt", "Steht / wartet", "Versteckt sich", "Fahrrad (nur mit Joker)"]; // Gejagte sind zu Fuß unterwegs

/* ---------- Datenbank: Firebase oder lokaler Demo-Speicher ---------- */
function memDB() {
  const docs = new Map(), dl = new Map(), cl = new Map();
  const parent = p => p.split("/").slice(0, -1).join("/");
  const sDoc = p => { const d = docs.get(p); return { id: p.split("/").pop(), exists: !!d, data: () => d && structuredClone(d) }; };
  const sCol = c => { const out = []; for (const p of docs.keys()) if (parent(p) === c) out.push(sDoc(p)); return { docs: out, size: out.length, empty: !out.length }; };
  const notify = p => { (dl.get(p) || []).forEach(f => f(sDoc(p))); const c = parent(p); (cl.get(c) || []).forEach(f => f(sCol(c))); };
  const sub = (m, k, f, snap) => { m.set(k, [...(m.get(k) || []), f]); setTimeout(() => f(snap())); return () => m.set(k, (m.get(k) || []).filter(x => x !== f)); };
  const doc = p => ({ id: p.split("/").pop(), path: p,
    get: async () => sDoc(p),
    set: async d => { docs.set(p, structuredClone(d)); notify(p); },
    update: async d => { if (!docs.has(p)) throw { code: "not-found" }; docs.set(p, { ...docs.get(p), ...structuredClone(d) }); notify(p); },
    delete: async () => { docs.delete(p); notify(p); },
    onSnapshot: (f) => sub(dl, p, f, () => sDoc(p)) });
  const col = c => { const q = { path: c, get: async () => sCol(c), onSnapshot: (f) => sub(cl, c, f, () => sCol(c)),
    doc: id => doc(c + "/" + (id || rid())), add: async d => { const r = doc(c + "/" + rid()); await r.set(d); return r; } }; return q; };
  return { doc, collection: col };
}
const cfg = window.FAHNDUNG_FIREBASE || {};
const live = !!(cfg.apiKey && cfg.projectId && window.firebase);
let db;
if (live) {
  try { firebase.initializeApp(cfg); db = firebase.firestore();
    db.enablePersistence?.({ synchronizeTabs: true }).catch(() => {}); }
  catch (e) { console.error(e); }
}
const isLive = !!db;
if (!db) db = memDB();
const exists = s => typeof s.exists === "function" ? s.exists() : s.exists;

let myId = LS.get("fahndung.pid", null);
if (!myId) { myId = rid(); LS.set("fahndung.pid", myId); }

/* ---------- Native App (Capacitor) ----------
   In der installierten Android-/iOS-App läuft GPS über ein Plugin auch im Hintergrund und bei
   gesperrtem Bildschirm. Wichtige Schreibvorgänge (Meldungen, Live-Ping, Radar, Jägerpositionen)
   gehen dort über die Firestore-REST-API mit nativem HTTP, weil Android Netzwerkanfragen aus der
   WebView nach einigen Minuten im Hintergrund drosselt. */
const CAP = window.Capacitor;
const NATIVE = !!CAP?.isNativePlatform?.();
const BG = NATIVE ? CAP.registerPlugin("BackgroundGeolocation") : null;
const NHTTP = NATIVE ? CAP.Plugins?.CapacitorHttp : null;
const restOK = () => !!(NHTTP && isLive && cfg.apiKey && cfg.projectId);
function fsVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fsVal) } };
  return { mapValue: { fields: fsFields(v) } };
}
function fsFields(o) { const f = {}; for (const [k, v] of Object.entries(o)) if (v !== undefined) f[k] = fsVal(v); return f; }
async function restWrite(path, data, mask) { // mask = Feldnamen → nur diese Felder ändern (wie update), sonst ganz ersetzen (wie set)
  const q = [`key=${encodeURIComponent(cfg.apiKey)}`, ...(mask ? mask.map(m => `updateMask.fieldPaths=${encodeURIComponent(m)}`).concat("currentDocument.exists=true") : [])];
  const url = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents/${path}?${q.join("&")}`;
  const r = await NHTTP.request({ url, method: "PATCH", headers: { "Content-Type": "application/json" }, data: { fields: fsFields(data) } });
  if (r.status < 200 || r.status >= 300) throw new Error(`Firestore REST ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`);
}
// Schreibt ein Ereignis; in der App nativ + sofort lokal sichtbar (auch wenn der Listener im Hintergrund schläft).
async function writeEvent(id, e) {
  if (!restOK()) return id ? db.collection(`games/${G.code}/events`).doc(id).set(e) : db.collection(`games/${G.code}/events`).add(e);
  id = id || rid(20);
  await restWrite(`games/${G.code}/events/${id}`, e);
  if (!G.events.some(x => x.id === id)) { G.events = [...G.events, { id, ...e }].sort((a, b) => a.at - b.at); }
  else G.events = G.events.map(x => x.id === id ? { id, ...e } : x);
}
// Ändert Felder im eigenen Spielerdokument (pos, live).
async function updateMe(fields) {
  if (restOK()) { await restWrite(`games/${G.code}/players/${myId}`, fields, Object.keys(fields)); G.players = G.players.map(p => p.id === myId ? { ...p, ...fields } : p); }
  else await db.doc(`games/${G.code}/players/${myId}`).update(fields);
}

/* ---------- GPS ---------- */
const GPS = {
  watch: null, fix: null, err: null, lastShare: 0,
  supported: "geolocation" in navigator,
  start() {
    if (!this.supported) { this.err = "Dieser Browser kann keinen Standort liefern."; update(); return; }
    if (this.watch != null) return;
    this.err = null;
    if (BG) return this.startNative();
    this.watch = navigator.geolocation.watchPosition(p => {
      this.fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), speed: p.coords.speed, t: Date.now() };
      this.err = null; LS.set("fahndung.gps", true); onFix();
    }, e => {
      this.err = e.code === 1 ? "Standortzugriff abgelehnt. Erlaube ihn in den Browser- bzw. Handy-Einstellungen für diese Seite."
        : e.code === 3 ? "Noch kein GPS-Signal. Geh ans Fenster oder nach draußen." : "Standort gerade nicht verfügbar.";
      if (e.code === 1) { navigator.geolocation.clearWatch(this.watch); this.watch = null; LS.set("fahndung.gps", false); }
      update();
    }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
    keepAwake();
    update();
  },
  startNative() {
    this.watch = "pending";
    CAP.Plugins?.LocalNotifications?.requestPermissions?.().catch(() => {}); // Android 13+: Hinweis „Standort aktiv“
    BG.addWatcher({
      backgroundTitle: "Fahndung läuft",
      backgroundMessage: "Dein Standort wird im Spiel geteilt – auch bei gesperrtem Bildschirm.",
      requestPermissions: true, stale: false, distanceFilter: 0
    }, (loc, e) => {
      if (e) {
        this.err = e.code === "NOT_AUTHORIZED" ? "Standortzugriff abgelehnt. Tipp hier, um die Einstellungen zu öffnen, und erlaube „Standort“ (iPhone: „Immer“)." : "Standort gerade nicht verfügbar.";
        if (e.code === "NOT_AUTHORIZED") { this.denied = true; this.stop(); }
        update(); return;
      }
      if (!loc) return;
      this.fix = { lat: loc.latitude, lng: loc.longitude, acc: Math.round(loc.accuracy), speed: loc.speed, t: Date.now() };
      this.err = null; this.denied = false; LS.set("fahndung.gps", true); onFix();
    }).then(id => { if (this.watch === "pending") this.watch = id; else BG.removeWatcher({ id }); })
      .catch(x => { console.error(x); this.watch = null; this.err = "GPS konnte nicht gestartet werden."; update(); });
    keepAwake(); update();
  },
  stop() {
    if (this.watch != null) { if (BG) { if (this.watch !== "pending") BG.removeWatcher({ id: this.watch }).catch(() => {}); } else navigator.geolocation.clearWatch(this.watch); }
    this.watch = null; if (!this.denied) LS.set("fahndung.gps", false); update();
  },
  fresh(maxAge = 120000) { return !!this.fix && Date.now() - this.fix.t < maxAge; }
};
let wake = null;
async function keepAwake() { try { if (!wake && document.visibilityState === "visible") { wake = await navigator.wakeLock?.request("screen"); wake?.addEventListener("release", () => wake = null); } } catch {} }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { if (GPS.watch != null) keepAwake(); update(); } });

const geoCache = new Map();
async function placeName(p, townOnly = false) {
  const key = p.lat.toFixed(3) + "," + p.lng.toFixed(3) + (townOnly ? "t" : "");
  if (geoCache.has(key)) return geoCache.get(key);
  let name = null;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=de&lat=${p.lat}&lon=${p.lng}`, { signal: ctl.signal });
    clearTimeout(t);
    if (r.ok) { const j = await r.json(); const a = j.address || {};
      const spot = townOnly ? "" : a.amenity || a.road || a.neighbourhood || a.suburb || "";
      const town = a.city || a.town || a.village || a.hamlet || a.municipality || a.county || "";
      name = [spot, town].filter(Boolean).join(", ") || (townOnly ? null : j.name) || null; }
  } catch {}
  name = name || (townOnly ? "irgendwo im Spielfeld" : fmtCoord(p));
  geoCache.set(key, name); return name;
}

/* ---------- Spielzustand ---------- */
const G = { code: null, game: null, players: [], events: [], unsubs: [], built: null, map: null, layers: null, fitFor: null, lead: false };
/* Spielleitung: Wer den geheimen Link hat, ist Spielleitung. Im Spiel steht nur der SHA-256-Hash des Geheimnisses. */
const isLead = () => G.lead === true;
const leadKey = game => "fahndung.lead." + game;
async function checkLead() {
  const secret = LS.get(leadKey(G.code), null), code = G.code;
  const ok = !!(secret && G.game?.leadHash && await sha256(secret) === G.game.leadHash);
  if (G.code !== code) return;
  if (!ok && secret) LS.set(leadKey(code), null);
  if (ok !== G.lead) { G.lead = ok; render(); }
}
// Spielcodes für Jäger und Gejagte: codes/{CODE} → { game, role }. Gültig ist nur der Code, der gerade im Spiel steht.
async function createJoinCode(game, role) {
  for (let i = 0; i < 6; i++) {
    const c = newJoinCode(), ref = db.doc("codes/" + c);
    if (exists(await ref.get())) continue;
    await ref.set({ game, role }); return c;
  }
  throw new Error("Kein freier Code gefunden");
}
async function resolveJoinCode(code) {
  const cs = await db.doc("codes/" + code).get();
  if (!exists(cs)) return { err: "Diesen Code gibt es nicht. Tippfehler?" };
  const { game, role } = cs.data();
  const gs = await db.doc("games/" + game).get();
  if (!exists(gs)) return { err: "Das Spiel zu diesem Code gibt es nicht mehr." };
  const g = gs.data();
  if (g.codes?.[role] !== code) return { err: "Dieser Code ist nicht mehr gültig. Frag die Spielleitung nach dem neuen." };
  return { game, role, g };
}
async function joinWithCode(code, nick) {
  const r = await resolveJoinCode(code); if (r.err) return r.err;
  LS.set("fahndung.nick", nick);
  await db.doc(`games/${r.game}/players/${myId}`).set({ nick, role: r.role, joinedAt: Date.now() });
  remember(r.game, r.g.name); location.hash = r.game; return null;
}
const roleName = r => r === "runner" ? "Gejagte" : r === "hunter" ? "Jäger" : "Alle";
const autoTried = new Set();

function boot() {
  const c = $("#conn"); c.className = "pill " + (isLive ? "on" : "off");
  $("#conn-t").textContent = isLive ? "Online" : "Demo – nur dieses Gerät";
  if ("serviceWorker" in navigator && location.protocol === "https:") setupUpdates();
  if (LS.get("fahndung.gps", false)) GPS.start();
  window.addEventListener("hashchange", route);
  route();
}
/* Updates: Der Service Worker holt Dateien immer frisch vom Server (Cache nur ohne Netz).
   Beim Öffnen und beim Zurückkehren in die App wird nach einer neuen Version gesucht;
   ist eine da, lädt die Seite einmal neu – aber nie mitten in einer Eingabe. */
function setupUpdates() {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return; // erste Installation: nichts neu laden
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) && document.activeElement.value;
    if (typing) { document.addEventListener("focusout", () => location.reload(), { once: true }); return; }
    reloading = true; location.reload();
  });
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => {
    reg.update().catch(() => {});
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => {});
}
function route() {
  const raw = (location.hash || "").slice(1), code = raw.toUpperCase();
  let m;
  if ((m = raw.match(/^\/lead\/([A-Za-z0-9]{5})\/([a-z0-9]{16,64})$/))) { LS.set(leadKey(m[1].toUpperCase()), m[2]); location.replace("#" + m[1].toUpperCase()); return; }
  if ((m = code.match(/^\/JOIN\/([A-Z0-9]{6})$/))) { closeGame(); renderJoinCode(m[1]); return; }
  if (/^[A-Z0-9]{5}$/.test(code)) openGame(code); else { closeGame(); renderHome(); }
}
function renderJoinCode(code) {
  const app = $("#app"); app.replaceChildren(h("p", { class: "muted" }, "Prüfe Code ", h("span", { class: "code" }, code), " …"));
  resolveJoinCode(code).then(r => {
    if (r.err) { app.replaceChildren(notFound(code, r.err)); return; }
    const err = h("p", { class: "err", role: "alert" });
    app.replaceChildren(h("div", { class: "panel", style: "max-width:560px" },
      h("p", { class: "label" }, "Einladung · Code ", h("span", { class: "code" }, code)),
      h("h2", null, r.g.name),
      h("p", null, "Du spielst als ", h("span", { class: "tag " + r.role }, r.role === "runner" ? "Gejagt" : "Jäger"), r.g.status === "running" ? " · das Spiel läuft bereits" : r.g.status !== "lobby" ? " · das Spiel ist schon vorbei" : ""),
      h("form", { onsubmit: async e => {
        e.preventDefault(); const nick = String(new FormData(e.target).get("nick")).trim();
        if (!nick) { err.textContent = "Gib dir einen Spitznamen."; return; }
        try { const x = await joinWithCode(code, nick); if (x) err.textContent = x; } catch (x) { console.error(x); err.textContent = "Beitreten hat nicht geklappt. Versuch es noch einmal."; }
      } },
        h("label", { class: "f" }, "Dein Spitzname", h("input", { id: "jc-nick", name: "nick", maxlength: "24", value: LS.get("fahndung.nick", ""), required: true })),
        h("div", { class: "btns" }, h("button", { type: "submit", class: "big" }, "Beitreten"), h("a", { href: "#", class: "pill" }, "Abbrechen"))),
      err));
  }).catch(x => { console.error(x); app.replaceChildren(notFound(code, "Der Code konnte nicht geprüft werden. Prüf deine Verbindung.")); });
}

/* ---------- Startseite ---------- */
function roleSeg(id, def) {
  return h("div", { class: "f" }, h("span", { class: "label" }, "Deine Rolle"),
    h("div", { class: "seg", role: "radiogroup" },
      h("label", null, h("input", { type: "radio", name: "role", id: id + "-r", value: "runner", checked: def === "runner" }), "Gejagt"),
      h("label", null, h("input", { type: "radio", name: "role", id: id + "-h", value: "hunter", checked: def === "hunter" }), "Jäger")));
}
function remember(code, name) { const r = LS.get("fahndung.recent", []).filter(x => x.code !== code); r.unshift({ code, name }); LS.set("fahndung.recent", r.slice(0, 6)); }

function renderHome() {
  const app = $("#app"); app.replaceChildren();
  const err = h("p", { class: "err", role: "alert" });
  const recent = LS.get("fahndung.recent", []);

  const create = h("form", { onsubmit: async e => {
    e.preventDefault(); err.textContent = "";
    const f = new FormData(e.target), btn = e.submitter; if (btn) btn.disabled = true;
    const code = newCode(), secret = rid(24);
    const game = { name: String(f.get("name")).trim() || "Fahndung", status: "lobby", host: myId, createdAt: Date.now(),
      durationMin: Math.round(+f.get("dur") * 60), headstartMin: +f.get("head"), intervalMin: +f.get("iv"), jokers: +f.get("jok"),
      graceMin: 5, claim: null };
    try {
      game.codes = { hunter: await createJoinCode(code, "hunter"), runner: await createJoinCode(code, "runner") };
      game.leadHash = await sha256(secret);
      await db.doc("games/" + code).set(game);
      await db.doc(`games/${code}/events/field`).set({ type: "field", fieldId: f.get("field") || FIELDS[0].id, goalWins: f.get("goalWins") === "on", by: myId, at: Date.now() });
      LS.set(leadKey(code), secret); LS.set("fahndung.newLead", code);
      remember(code, game.name); location.hash = code;
    } catch (x) { console.error(x); if (btn) btn.disabled = false;
      err.textContent = "Spiel konnte nicht angelegt werden. Prüf deine Verbindung. (Falls das Spiel online läuft: Sind die neuen firestore.rules in der Firebase-Konsole veröffentlicht?)"; }
  } },
    h("h2", null, "Neue Jagd anlegen"),
    h("p", { class: "note" }, "Du bist Spielleitung und spielst nicht mit. Danach bekommst du einen Code für die Jäger und einen für die Gejagten."),
    h("div", { class: "fields" },
      h("label", { class: "f" }, "Spielname", h("input", { id: "c-name", name: "name", value: "Fahndung", maxlength: "60" })),
      h("label", { class: "f" }, "Spielfeld", fieldSelect("c-field"))),
    h("label", { class: "check" }, h("input", { type: "checkbox", id: "c-goal", name: "goalWins", checked: true }), "Ziel-Linie erreicht = Gejagte gewinnen sofort"),
    h("div", { class: "fields" },
      h("label", { class: "f" }, "Spieldauer (Std.)", h("input", { id: "c-dur", name: "dur", type: "number", min: "0.5", max: "24", step: "0.5", value: "4" })),
      h("label", { class: "f" }, "Vorsprung (Min.)", h("input", { id: "c-head", name: "head", type: "number", min: "0", max: "180", value: "20" })),
      h("label", { class: "f" }, "Erste Meldungen alle (Min.)", h("input", { id: "c-iv", name: "iv", type: "number", min: "1", max: "180", value: "20" })),
      h("label", { class: "f" }, "Funkstille-Joker", h("input", { id: "c-jok", name: "jok", type: "number", min: "0", max: "5", value: "1" }))),
    h("div", { class: "btns" }, h("button", { class: "big", type: "submit", id: "c-submit" }, "Spiel anlegen")));

  const join = h("form", { onsubmit: async e => {
    e.preventDefault(); err.textContent = "";
    const f = new FormData(e.target), code = String(f.get("code")).trim().toUpperCase(), nick = String(f.get("nick")).trim();
    if (/^[A-Z0-9]{5}$/.test(code)) { location.hash = code; return; } // ältere Spiele ohne Team-Codes
    if (!/^[A-Z0-9]{6}$/.test(code)) { err.textContent = "Ein Code hat 6 Zeichen, z. B. K7QMRT. Du bekommst ihn von der Spielleitung."; return; }
    if (!nick) { err.textContent = "Gib dir einen Spitznamen."; return; }
    try { const x = await joinWithCode(code, nick); if (x) err.textContent = x; } catch (x) { console.error(x); err.textContent = "Beitreten hat nicht geklappt. Prüf deine Verbindung."; }
  } },
    h("h2", null, "Mitspielen"),
    h("div", { class: "fields" },
      h("label", { class: "f" }, "Dein Code (von der Spielleitung)", h("input", { id: "j-code", name: "code", class: "code", maxlength: "6", placeholder: "K7QMRT", autocomplete: "off", autocapitalize: "characters", style: "text-transform:uppercase" })),
      h("label", { class: "f" }, "Dein Spitzname", h("input", { id: "j-nick", name: "nick", maxlength: "24", value: LS.get("fahndung.nick", ""), placeholder: "z. B. Lena" }))),
    h("p", { class: "note" }, "Mit dem Jäger-Code bist du Jäger, mit dem Gejagten-Code gejagt."),
    h("div", { class: "btns" }, h("button", { type: "submit", class: "ghost" }, "Beitreten")),
    recent.length ? h("div", null, h("p", { class: "label" }, "Deine letzten Spiele"),
      h("div", { class: "recent" }, recent.map(r => h("a", { href: "#" + r.code, class: "pill" }, h("span", { class: "code" }, r.code), r.name)))) : null);

  app.append(h("div", { class: "wrap", style: "gap:24px" },
    h("section", { class: "board" },
      h("div", { class: "cap" }, "Abfahrt · Fahndung läuft"),
      h("div", { class: "where" }, "Ein Team flieht. Alle anderen jagen."),
      h("div", { class: "row" },
        h("div", null, h("div", { class: "cap" }, "Nächste Standortmeldung in"), flaps("20:00", "big")),
        h("div", { class: "meta" }, "Gejagte zu Fuß · Jäger auch mit Auto oder Rad · GPS meldet im Takt"))),
    gpsBar(),
    h("ul", { class: "rules" },
      h("li", null, h("b", null, "Flucht"), "Das gejagte Team startet mit Vorsprung und ist nur zu Fuß unterwegs. Die Jäger dürfen Auto, Fahrrad oder zu Fuß nutzen."),
      h("li", null, h("b", null, "GPS-Meldung"), "Das Handy des gejagten Teams schickt seinen Standort automatisch an alle Jäger: anfangs alle 20 Min., gegen Spielende und nahe am Ziel immer öfter, bis alle 3 Min. Die App muss dafür offen sein."),
      h("li", null, h("b", null, "Spielfeld"), "Verlässt das gejagte Team das Spielfeld, sehen alle Jäger seinen Standort live – so lange, bis es wieder drin ist."),
      h("li", null, h("b", null, "Joker"), "Beide Teams haben geheime Joker. Welche, seht ihr erst im Spiel – und nur eure eigenen."),
      h("li", null, h("b", null, "Sicherheit"), "Verkehrsregeln gehen immer vor. Wer fährt, bedient kein Handy. Bei Jokern, die Jäger stoppen: nie ruckartig bremsen, sondern die nächste sichere Haltemöglichkeit nehmen."),
      h("li", null, h("b", null, "Zugriff"), "Wer das Team berührt, drückt „Gefasst!“. Das gejagte Team bestätigt. Läuft die Zeit ab, gewinnt die Flucht.")),
    h("div", { class: "grid" }, h("div", { class: "panel" }, create), h("div", { class: "panel" }, join)),
    err,
    isLive ? null : h("p", { class: "banner" }, "Demo-Modus: Firebase ist noch nicht eingerichtet. Spiele existieren nur in diesem Tab. Trag die Zugangsdaten in config.js ein (siehe README).")));
  update();
}

function gpsBar() {
  return h("div", { class: "panel gps", id: "gps" });
}
function renderGps() {
  const el = $("#gps"); if (!el) return;
  const on = GPS.watch != null, fresh = GPS.fresh(60000);
  const chip = h("span", { class: "chip " + (GPS.err ? "bad" : on && fresh ? "on" : "") }, h("span", { class: "dot" }),
    GPS.err ? "GPS-Fehler" : !on ? "GPS aus" : fresh ? `GPS ±${GPS.fix.acc} m` : "Suche Signal …");
  const txt = GPS.err ? GPS.err : !on ? "Schalte GPS ein, damit die App deinen Standort kennt." : fresh ? `Letzte Position ${Math.round((Date.now() - GPS.fix.t) / 1000)} s alt.` : "Warte auf die erste Position.";
  el.replaceChildren(chip, h("span", { class: "note", style: "flex:1;min-width:12rem" }, txt),
    on ? h("button", { class: "ghost", id: "gps-off", onclick: () => GPS.stop() }, "GPS aus")
       : GPS.denied && BG ? h("button", { id: "gps-settings", onclick: () => BG.openSettings() }, "Einstellungen öffnen")
       : h("button", { id: "gps-on", onclick: () => GPS.start() }, "GPS einschalten"));
}

/* ---------- Spiel ---------- */
function closeGame() {
  if (G.mapFull) { document.body.classList.remove("map-open"); G.mapFull = null; }
  G.unsubs.forEach(u => { try { u(); } catch {} });
  if (G.map) { G.map.remove(); }
  stopReplay();
  Object.assign(G, { code: null, game: null, players: [], events: [], unsubs: [], built: null, map: null, layers: null, fitFor: null, lead: false, tracks: [], tracksUnsub: null });
}
function openGame(code) {
  if (G.code === code) return;
  closeGame(); G.code = code;
  $("#app").replaceChildren(h("p", { class: "muted" }, "Lade Spiel ", h("span", { class: "code" }, code), " …"));
  const timer = setTimeout(() => { if (!G.game && G.code === code) $("#app").replaceChildren(notFound(code, "Keine Antwort vom Server. Prüf deine Verbindung und lade die Seite neu.")); }, 12000);
  const onErr = e => { console.error(e); clearTimeout(timer); $("#app").replaceChildren(notFound(code, "Das Spiel konnte nicht geladen werden.")); };
  G.unsubs.push(db.doc("games/" + code).onSnapshot(s => {
    clearTimeout(timer);
    if (!exists(s)) { $("#app").replaceChildren(notFound(code, "Unter diesem Code gibt es kein Spiel. Tippfehler?")); G.game = null; G.built = null; return; }
    G.game = s.data(); remember(code, G.game.name); checkLead(); render();
  }, onErr));
  G.unsubs.push(db.collection(`games/${code}/players`).onSnapshot(s => { G.players = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); }, onErr));
  G.unsubs.push(db.collection(`games/${code}/events`).onSnapshot(s => {
    const before = G.events.length, known = new Set(G.events.map(e => e.id));
    G.events = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.at - b.at);
    // Neuer Joker von der Spielleitung fürs eigene Team: bimmeln + vibrieren
    if (before && !isLead() && G.events.some(e => !known.has(e.id) && e.type === "jkgive" && e.delta > 0 && e.team === me()?.role)) { chime(); buzz([200, 100, 200, 100, 400]); }
    if (before && G.events.length > before && me()?.role === "hunter" && G.events.at(-1).type === "reveal") buzz([120, 80, 120]);
    if (before && G.events.length > before && !isLead() && G.events.at(-1).type === "announce" && ["all", me()?.role].includes(G.events.at(-1).to)) buzz([300, 120, 300]);
    render();
  }, onErr));
}
function notFound(code, msg) { return h("div", { class: "panel" }, h("h2", null, "Spiel ", h("span", { class: "code" }, code)), h("p", null, msg), h("div", { class: "btns" }, h("a", { href: "#", class: "pill" }, "Zur Startseite"))); }

const me = () => G.players.find(p => p.id === myId);
const nickOf = id => G.players.find(p => p.id === id)?.nick || "Jemand";
const events = () => db.collection(`games/${G.code}/events`);
const addEvent = e => writeEvent(null, { ...e, by: myId, at: Date.now() });
const setEvent = (id, e) => writeEvent(id, { ...e, by: myId, at: Date.now() });

/* Meldetakt: startet bei intervalMin (z. B. 20) und wird kürzer, bis MIN_IV (3 Min.).
   Es gilt jeweils der kürzere von zwei Takten:
   - Spielzeit: linear von intervalMin am Ende des Vorsprungs bis MIN_IV am Spielende
   - Zielnähe: ab GOAL_FAR km Abstand zur Ziel-Linie intervalMin, bei GOAL_NEAR km MIN_IV
   Der Abstand wird an der Meldung des jeweiligen Takts gemessen (sonst an der letzten davor),
   so berechnen alle Geräte denselben Zeitplan. */
const MIN_IV = 3, GOAL_FAR = 8, GOAL_NEAR = 0.5;
const clamp01 = x => Math.max(0, Math.min(1, x));
function revealPosFor(k, slotStart) {
  const own = G.events.find(e => e.id === "r" + k && e.lat != null);
  if (own) return own;
  for (let i = G.events.length - 1; i >= 0; i--) { const e = G.events[i]; if (e.type === "reveal" && e.lat != null && e.at <= slotStart) return e; }
  return null;
}
function intervalAt(k, slotStart, first, end) {
  const max = G.game.intervalMin, min = Math.min(MIN_IV, max);
  const byTime = max - (max - min) * clamp01((slotStart - first) / Math.max(1, end - first));
  let byGoal = Infinity, dist = null; const gl = goalLine(), pos = revealPosFor(k, slotStart);
  if (gl && pos) { dist = kmToLine(pos, gl.pts); byGoal = min + (max - min) * clamp01((dist - GOAL_NEAR) / (GOAL_FAR - GOAL_NEAR)); }
  const minutes = Math.max(min, Math.min(max, Math.round(Math.min(byTime, byGoal))));
  return { ms: minutes * 60000, minutes, reason: byGoal < byTime && Math.round(byGoal) < Math.round(byTime) ? "goal" : "time", dist };
}
// Takt eines Slots inkl. Joker: Taktbeschleuniger (Jäger) halbiert, Langer Atem (Gejagte) verdoppelt den Takt,
// in dem er gezogen wurde. Alles nur aus gespeicherten Ereignissen → alle Geräte rechnen gleich.
function ivFor(k, start, first, end) {
  const iv = intervalAt(k, start, first, end), min = Math.min(MIN_IV, G.game.intervalMin);
  let minutes = iv.minutes, joker = null;
  if (jkUses("turbo").some(u => u.at <= start && start < u.at + uMs(u))) { minutes = Math.max(min, Math.round(minutes / 2)); joker = "turbo"; }
  if (jkUses("breath").some(u => (u.at >= start || k === 0) && u.at < start + minutes * 60000)) { minutes *= 2; joker = "breath"; }
  return { ...iv, minutes, ms: minutes * 60000, joker };
}
function phase(now = Date.now()) {
  const g = G.game; if (!g?.startedAt) return null;
  const first = g.startedAt + g.headstartMin * 60000, end = g.startedAt + g.durationMin * 60000;
  let slot = -1, slotStart = null, next = first, cur = null;
  if (now >= first) {
    let k = 0, start = first, iv = ivFor(0, first, first, end);
    while (start + iv.ms <= now && k < 2000) { start += iv.ms; k++; iv = ivFor(k, start, first, end); }
    slot = k; slotStart = start; next = start + iv.ms; cur = iv;
  } else cur = ivFor(0, first, first, end);
  const covered = k => G.events.some(e => e.id === "r" + k);
  const grace = Math.min(g.graceMin * 60000, (cur?.ms || 60000) / 2);
  return { first, end, slot, slotStart, next, covered, hunting: now >= first, cur, grace,
    due: slot >= 0 && !covered(slot), late: slot >= 0 && !covered(slot) && now - slotStart > grace };
}
const lastReveal = () => { for (let i = G.events.length - 1; i >= 0; i--) if (G.events[i].type === "reveal") return G.events[i]; return null; };

function render() {
  if (!G.game) return;
  ensureField(); ensureTracks();
  const js = JSON.stringify(jokerSet()); if (G.jsSig !== undefined && js !== G.jsSig) G.built = null; G.jsSig = js;
  const p = me();
  const key = viewKey();
  if (G.built !== key) { G.built = key; build(key); }
  update();
}
// Karte: Gejagte sehen sie immer (auch in der Lobby), Jäger erst nach dem Vorsprung der Gejagten, die Spielleitung immer.
function viewKey() {
  const p = me();
  if (isLead()) return `${G.game.status}|lead`;
  if (!p) return "join";
  return `${G.game.status}|${p.role}` + (G.game.status === "running" ? (p.role === "runner" || phase()?.hunting ? "|map" : "|nomap") : "");
}
function mapPlaceholder() {
  const ph = G.game.status === "running" ? phase() : null;
  return h("div", { class: "map map-wait" }, h("p", null, "🗺️ Die Karte erscheint, sobald der Vorsprung der Gejagten vorbei ist" +
    (ph ? ` – um ${clock(ph.first)} Uhr.` : ".")));
}

function shareRow() {
  const g = G.game, role = me()?.role, tc = g.codes?.[role];
  return h("div", { class: "top" },
    h("div", null, h("p", { class: "label" }, "Spiel"), h("h2", null, g.name)),
    h("div", { class: "btns", style: "align-items:center" },
      h("span", { class: "pill" }, tc ? `${roleName(role)}-Code ` : "Code ", h("strong", { class: "code" }, tc || G.code)),
      h("button", { class: "ghost", id: "copy", onclick: e => share(e.currentTarget) }, "Einladen"),
      h("a", { href: "#", class: "pill" }, "Verlassen")));
}
async function share(btn) {
  const tc = G.game.codes?.[me()?.role];
  await shareLink(btn, tc ? "#/join/" + tc : "#" + G.code, tc ? `Mach mit bei „${G.game.name}“ – Code ${tc}` : `Mach mit bei „${G.game.name}“ – Code ${G.code}`);
}
async function shareLink(btn, hash, text) {
  const url = location.href.split("#")[0] + hash, label = btn.textContent;
  try { if (navigator.share) { await navigator.share({ title: "Fahndung", text, url }); return; } } catch { return; }
  try { await navigator.clipboard.writeText(url); btn.textContent = "Link kopiert"; } catch { btn.textContent = url; }
  setTimeout(() => btn.textContent = label, 2000);
}

function build(key) {
  if (G.mapFull) { document.body.classList.remove("map-open"); G.mapFull = null; }
  if (G.map) { G.map.remove(); G.map = null; G.layers = null; G.fitFor = null; }
  const app = $("#app"), g = G.game;
  if (key === "join" && g.codes) {
    const err = h("p", { class: "err", role: "alert" });
    app.replaceChildren(h("div", { class: "panel", style: "max-width:560px" },
      h("p", { class: "label" }, "Spiel"), h("h2", null, g.name),
      h("p", { class: "muted" }, "Zum Mitspielen brauchst du den Code von der Spielleitung – den Jäger-Code oder den Gejagten-Code."),
      h("form", { onsubmit: async e => {
        e.preventDefault(); const f = new FormData(e.target), code = String(f.get("code")).trim().toUpperCase(), nick = String(f.get("nick")).trim();
        if (!/^[A-Z0-9]{6}$/.test(code)) { err.textContent = "Ein Code hat 6 Zeichen."; return; }
        if (!nick) { err.textContent = "Gib dir einen Spitznamen."; return; }
        try { const x = await joinWithCode(code, nick); if (x) err.textContent = x; } catch (x) { console.error(x); err.textContent = "Beitreten hat nicht geklappt."; }
      } },
        h("div", { class: "fields" },
          h("label", { class: "f" }, "Dein Code", h("input", { id: "jg-code", name: "code", class: "code", maxlength: "6", autocomplete: "off", autocapitalize: "characters", style: "text-transform:uppercase" })),
          h("label", { class: "f" }, "Dein Spitzname", h("input", { id: "jg-nick", name: "nick", maxlength: "24", value: LS.get("fahndung.nick", "") }))),
        h("div", { class: "btns" }, h("button", { type: "submit", class: "big" }, "Beitreten"), h("a", { href: "#", class: "pill" }, "Abbrechen"))),
      err));
    return;
  }
  if (key === "join") {
    const err = h("p", { class: "err", role: "alert" });
    app.replaceChildren(h("div", { class: "panel", style: "max-width:560px" },
      h("p", { class: "label" }, "Einladung · Code ", h("span", { class: "code" }, G.code)),
      h("h2", null, g.name),
      h("p", { class: "muted" }, `${g.durationMin / 60} Std. · ${g.headstartMin} Min. Vorsprung · Meldung alle ${g.intervalMin} → ${Math.min(MIN_IV, g.intervalMin)} Min.` + (g.status !== "lobby" ? " · läuft bereits" : "")),
      h("form", { onsubmit: async e => {
        e.preventDefault(); const f = new FormData(e.target); const nick = String(f.get("nick")).trim();
        if (!nick) { err.textContent = "Gib dir einen Spitznamen."; return; }
        LS.set("fahndung.nick", nick);
        try { await db.doc(`games/${G.code}/players/${myId}`).set({ nick, role: f.get("role"), joinedAt: Date.now() }); }
        catch (x) { console.error(x); err.textContent = "Beitreten hat nicht geklappt. Versuch es noch einmal."; }
      } },
        h("label", { class: "f" }, "Dein Spitzname", h("input", { id: "jn-nick", name: "nick", maxlength: "24", value: LS.get("fahndung.nick", ""), required: true })),
        roleSeg("jn-role", G.players.some(x => x.role === "runner") ? "hunter" : "runner"),
        h("div", { class: "btns" }, h("button", { type: "submit", class: "big" }, "Beitreten"), h("a", { href: "#", class: "pill" }, "Abbrechen"))),
      err));
    return;
  }
  const [status, role, mapMode] = key.split("|");
  const roster = h("div", { class: "panel" }, h("h3", null, "Mitspieler"), h("ul", { class: "roster", id: "roster" }));
  const feedPanel = h("div", { class: "panel" }, h("h3", null, "Protokoll"), h("ul", { class: "feed", id: "feed", "aria-live": "polite" }), role === "lead" ? announceForm() : chatForm(role));
  if (role === "lead" && (status === "lobby" || status === "running")) { buildLead(status, feedPanel); return; }
  const side = (...k) => h("div", { style: "display:flex;flex-direction:column;gap:20px;min-width:0" }, ...k);

  if (status === "lobby") {
    G.tab = null;
    const isHost = g.host === myId && !g.codes;
    app.replaceChildren(h("div", { class: "wrap" }, shareRow(),
      h("section", { class: "board" }, h("div", { class: "cap" }, "Aufstellung"),
        h("div", { class: "where" }, "Warten auf Abfahrt"),
        h("div", { class: "meta" }, `Spielfeld ${fieldName(gameFieldId())} · Spieldauer ${g.durationMin / 60} Std. · Vorsprung ${g.headstartMin} Min. · Meldung alle ${g.intervalMin} → ${Math.min(MIN_IV, g.intervalMin)} Min.`)),
      gpsBar(),
      g.codes && role !== "runner" ? mapPlaceholder() : h("div", { id: "map", class: "map" }),
      h("div", { class: "grid" },
        h("div", { class: "panel" },
          h("h3", null, "Startklar?"),
          h("p", null, "Tippe auf „Einladen“ und schick den Link an alle Mitspieler. Alle sollten jetzt GPS einschalten und den Zugriff erlauben."),
          role === "runner" && NATIVE ? h("p", { class: "note" }, "Die App sendet euren Standort auch im Hintergrund und bei gesperrtem Bildschirm. Schließt sie nicht komplett (nicht aus der App-Übersicht wegwischen) und lasst GPS an.") : role === "runner" ? h("p", { class: "note" }, "Wichtig fürs gejagte Team: Lasst die App während der Jagd offen und das Display an. Im Hintergrund dürfen Browser kein GPS senden.") : null,
          h("p", { class: "note", id: "lobby-hint" }),
          isHost ? h("div", { class: "btns" }, h("button", { class: "big", id: "start", onclick: startGame }, "Jagd starten")) : h("p", { class: "note" }, "Die Spielleitung startet die Jagd.")),
        side(roster, feedPanel)),
      rulesPanel(role, true)));
    if (!g.codes || role === "runner") initMap(false);
    return;
  }

  if (status === "caught" || status === "escaped") {
    const caught = status === "caught";
    const reveals = G.events.filter(e => e.type === "reveal");
    app.replaceChildren(h("div", { class: "wrap" }, shareRow(),
      h("div", { class: "panel" },
        h("p", { class: "label" }, "Ergebnis"),
        h("p", { class: "result " + (caught ? "h" : "r") }, caught ? "Gefasst!" : "Entkommen!"),
        h("p", null, g.endedBy === "goal" ? `Die Gejagten haben um ${clock(g.endedAt)} Uhr das Ziel erreicht und gewinnen!` : g.endedBy === "lead" ? `Die Spielleitung hat das Spiel um ${clock(g.endedAt)} Uhr beendet: ${caught ? "Die Jäger gewinnen." : "Die Gejagten gewinnen."}`
          : caught ? `${nickOf(g.caughtBy)} hat das gejagte Team um ${clock(g.caughtAt)} Uhr gestellt.` : "Die Zeit ist abgelaufen. Das gejagte Team gewinnt."),
        h("div", { class: "stats" },
          h("div", null, h("span", { class: "label" }, "Flucht dauerte"), h("span", { class: "v" }, dur(Math.min(g.endedAt || g.caughtAt || Infinity, g.caughtAt || Infinity, g.startedAt + g.durationMin * 60000) - g.startedAt))),
          h("div", null, h("span", { class: "label" }, "Meldungen"), h("span", { class: "v" }, reveals.length)),
          h("div", null, h("span", { class: "label" }, "Strecke (Luftlinie)"), h("span", { class: "v" }, fmtKm(routeKm(reveals)))))),
      replayPanel(),
      h("div", { class: "grid" }, feedPanel, roster)));
    stopReplay(); setTimeout(initReplay, 30);
    return;
  }

  // läuft: Spielstand + Dringendes oben, darunter Reiter
  const noMap = mapMode === "nomap" && g.codes;
  const runner = role === "runner";
  app.replaceChildren(h("div", { class: "wrap" }, shareRow(),
    h("section", { class: "board", id: "board" }),
    h("div", { id: "claim" }),
    runner ? runnerAlerts() : hunterPanel(),
    gpsBar(),
    ...tabs(role, "running", [
      { id: "map", label: "Karte", content: [noMap ? mapPlaceholder() : h("div", { id: "map", class: "map" })] },
      { id: "joker", label: "Joker", content: [runner ? runnerJokerPanel() : hunterJokerPanel()] },
      { id: "funk", label: "Funk", content: [feedPanel] },
      runner ? { id: "melden", label: "Melden", content: [runnerPanel()] } : null,
      { id: "info", label: "Info", content: [runner ? null : hunterSharePanel(), roster, rulesPanel(role, true)] },
    ].filter(Boolean), "map")));
  if (!noMap) initMap(false);
}
/* ---------- Reiter ----------
   Spielstand (und alles, was sofort wichtig ist) bleibt oben; darunter Reiter, die immer nur einen Bereich zeigen.
   Der gewählte Reiter wird pro Rolle gemerkt. */
const tabKey = (role, status) => `fahndung.tab.${role}.${status}`;
function tabs(role, status, defs, def) {
  const saved = LS.get(tabKey(role, status), def), cur = defs.some(d => d.id === saved) ? saved : def;
  G.tab = cur; G.tabRole = role; G.tabStatus = status;
  const nav = h("nav", { class: "tabs", role: "tablist", "aria-label": "Bereiche" }, ...defs.map(d =>
    h("button", { type: "button", role: "tab", class: "tab", id: "tab-" + d.id, "aria-selected": String(d.id === cur), "aria-controls": "pane-" + d.id, onclick: () => showTab(d.id) },
      d.label, h("span", { class: "badge", id: "badge-" + d.id, hidden: true }))));
  return [nav, ...defs.map(d => h("section", { class: "tabpane", id: "pane-" + d.id, role: "tabpanel", hidden: d.id !== cur }, ...d.content.filter(Boolean)))];
}
function showTab(id) {
  LS.set(tabKey(G.tabRole, G.tabStatus), id); G.tab = id;
  document.querySelectorAll(".tab").forEach(b => b.setAttribute("aria-selected", String(b.id === "tab-" + id)));
  document.querySelectorAll(".tabpane").forEach(p => p.hidden = p.id !== "pane-" + id);
  if (id === "map" && G.map) setTimeout(() => { G.map.invalidateSize(); G.fitFor = null; mapSig = ""; update(); }, 60);
  const nav = $(".tabs"); if (nav && nav.getBoundingClientRect().top < 0) nav.scrollIntoView({ block: "start" });
  update();
}
// Zähler an den Reitern: neue Funk-Nachrichten (seit der Funk-Reiter zuletzt offen war) und ziehbare Joker
const seenKey = role => `fahndung.seen.${G.code}.${role}`;
function updateBadges(role) {
  const fb = $("#badge-funk");
  if (fb) {
    if (G.tab === "funk") LS.set(seenKey(role), Date.now());
    const seen = LS.get(seenKey(role), 0);
    const n = G.events.filter(e => e.at > seen && e.by !== myId && (
      (e.type === "msg" && (role === "lead" || e.team === role)) || (e.type === "announce" && (role === "lead" || e.to === "all" || e.to === role)) ||
      (e.type === "jkgive" && (role === "lead" || e.team === role)) || e.type === "jkans" || e.type === "claim")).length;
    fb.hidden = !n; fb.textContent = n > 9 ? "9+" : String(n);
  }
  const jb = $("#badge-joker");
  if (jb && role !== "lead") { const n = (role === "runner" ? JK_RUNNER : JK_HUNTER).filter(k => canDraw(k)).length; jb.hidden = !n; jb.textContent = String(n); }
}
function fieldSelect(id, value) {
  const sel = h("select", { id, name: "field" });
  const fill = () => sel.replaceChildren(...FIELDS.map(f => h("option", { value: f.id, ...(f.id === (value || FIELDS[0].id) ? { selected: true } : {}) }, f.name)));
  fill(); fieldsReady.then(fill);
  return sel;
}

/* ---------- QR-Codes für die Team-Codes ----------
   Der QR-Code enthält den Beitritts-Link (…#/join/CODE). Bibliothek: qrcode.js (qrcode-generator, MIT). */
const joinUrl = role => location.href.split("#")[0] + "#/join/" + (G.game?.codes?.[role] || "");
function qrSvg(text) {
  try { if (!window.qrcode) return ""; const q = qrcode(0, "M"); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 6, margin: 2, scalable: true, alt: "QR-Code" }); }
  catch (x) { console.warn(x); return ""; }
}
function renderQr(role) {
  const el = $("#qr-" + role), code = G.game?.codes?.[role]; if (!el || !code || el.dataset.code === code) return;
  el.dataset.code = code; el.innerHTML = qrSvg(joinUrl(role));
}
function showQrBig(role) {
  const code = G.game?.codes?.[role]; if (!code) return;
  const close = () => ov.remove();
  const ov = h("div", { class: "qr-overlay", role: "dialog", "aria-label": "QR-Code", onclick: close },
    h("div", { class: "qr-card " + role, onclick: e => e.stopPropagation() },
      h("p", { class: "label" }, role === "runner" ? "Gejagte" : "Jäger", " · ", G.game.name),
      h("div", { class: "qr-big" }),
      h("div", { class: "code big" }, code),
      h("p", { class: "note" }, "Mit der Kamera scannen, dann nur noch Spitznamen eingeben."),
      h("button", { type: "button", onclick: close }, "Schließen")));
  ov.querySelector(".qr-big").innerHTML = qrSvg(joinUrl(role));
  document.body.append(ov);
}

/* ---------- Rückblick (Animation aller Wege) ---------- */
const gameEnded = () => ["caught", "escaped"].includes(G.game?.status);
function ensureTracks() {
  if (G.tracksUnsub || !G.code || !(isLead() || gameEnded())) return;
  G.tracksUnsub = db.collection(`games/${G.code}/tracks`).onSnapshot(snap => {
    G.tracks = snap.docs.map(d => ({ id: d.id, ...d.data() })); if (R.map) { replayBounds(false); drawReplay(); }
  }, x => console.warn("Rückblick nicht ladbar", x));
  G.unsubs.push(G.tracksUnsub);
}
const R = { map: null, layers: null, t: 0, playing: false, speed: 60, raf: 0, last: 0, drawnAt: 0 };
function replayRange() {
  const g = G.game, start = g.startedAt || Date.now();
  const end = gameEnded() ? Math.min(g.endedAt || g.caughtAt || Infinity, g.caughtAt || Infinity, start + g.durationMin * 60000) : Math.min(Date.now(), start + g.durationMin * 60000);
  return { start, end: Math.max(start + 60000, end) };
}
function replayPanel() {
  const speeds = [[30, "½ Min./Sek."], [60, "1 Min./Sek."], [120, "2 Min./Sek."], [300, "5 Min./Sek."], [600, "10 Min./Sek."]];
  return h("div", { class: "panel replay", id: "replay" },
    h("h3", null, "Rückblick"),
    h("p", { class: "note" }, "Alle Wege und Meldungen als Zeitraffer. Blau = Gejagte, Rot = Jäger, Punkte = offizielle Meldungen."),
    h("div", { id: "replay-map", class: "map" }),
    h("div", { class: "replay-ctl" },
      h("button", { type: "button", id: "rp-play", onclick: () => R.playing ? pauseReplay() : playReplay() }, "▶ Abspielen"),
      h("input", { type: "range", id: "rp-pos", min: "0", max: "1000", value: "0", "aria-label": "Zeitpunkt im Rückblick",
        oninput: e => { const { start, end } = replayRange(); R.t = start + (end - start) * (+e.target.value / 1000); drawReplay(true); } }),
      h("span", { id: "rp-time", class: "mono" }, "–"),
      h("select", { id: "rp-speed", "aria-label": "Geschwindigkeit", onchange: e => { R.speed = +e.target.value; } },
        ...speeds.map(([v, l]) => h("option", { value: v }, l)))),
    h("ul", { id: "rp-ticker", class: "feed rp-ticker" }));
}
function initReplay() {
  const el = $("#replay-map"); if (!el || !window.L) return;
  if (R.map && R.map.getContainer() === el) { R.map.invalidateSize({ animate: false }); return; }
  stopReplay(); if (R.map) { try { R.map.remove(); } catch {} }
  R.map = L.map(el, { zoomControl: true, zoomAnimation: false, fadeAnimation: false }).setView([52.6, 10.5], 13);
  addBaseLayers(R.map); addFullscreen(R.map);
  if (FIELD.loaded) {
    const fs = FIELD.style || {}, edge = kmlColor(fs.line, { color: "#e61e1e", opacity: 1 });
    L.polygon(FIELD.poly, { color: edge.color, weight: 2, fillOpacity: .06, interactive: false }).addTo(R.map);
    const gl = goalLine(); if (gl) L.polyline(gl.pts, { color: "#ff8c1e", weight: 5, interactive: false }).addTo(R.map);
  }
  R.layers = L.layerGroup().addTo(R.map);
  const { start, end } = replayRange();
  R.speed = [30, 60, 120, 300, 600].reduce((b, v) => Math.abs((end - start) / v - 60000) < Math.abs((end - start) / b - 60000) ? v : b, 60); // ~1 Minute Abspielzeit
  const sp = $("#rp-speed"); if (sp) sp.value = String(R.speed);
  R.t = gameEnded() ? end : start;
  replayBounds(true); drawReplay(true);
  const m = R.map; setTimeout(() => { if (R.map === m && document.body.contains(m.getContainer())) m.invalidateSize(); }, 60);
}
function replayBounds(force) {
  if (!R.map || (!force && R.fitted)) return;
  const pts = [...G.tracks.flatMap(t => (t.pts || []).map(p => [p.a, p.o])), ...G.events.filter(e => e.type === "reveal" && e.lat != null).map(e => [e.lat, e.lng])];
  if (!document.body.contains(R.map.getContainer())) return;
  if (pts.length > 1) { R.map.fitBounds(pts, { padding: [24, 24], maxZoom: 16, animate: false }); R.fitted = true; }
  else if (FIELD.loaded) R.map.fitBounds(FIELD.poly, { padding: [16, 16], animate: false });
}
function replayTicker(T) {
  const el = $("#rp-ticker"); if (!el) return;
  const txt = e => {
    const k = jkKind(e);
    if (k && JOKERS[k]) return `Joker „${JOKERS[k].name}“ (${roleName(JOKERS[k].team)})` + (e.text ? `: ${e.text}` : "");
    switch (e.type) {
      case "start": return "Start – Vorsprung läuft"; case "reveal": return `Meldung: ${e.place || fmtCoord(e)}` + (e.fog ? " (Nebel)" : "");
      case "out": return `${nickOf(e.by)} hat das Spielfeld verlassen`; case "in": return `${nickOf(e.by)} ist zurück im Spielfeld`;
      case "claim": return `${nickOf(e.by)} meldet: Gefasst!`; case "caught": return "Gefasst – die Jäger gewinnen";
      case "escaped": return e.goal ? "Ziel erreicht – die Gejagten gewinnen" : "Die Gejagten gewinnen"; case "announce": return `Durchsage: ${e.text}`;
      default: return null;
    }
  };
  const items = G.events.filter(e => e.at <= T + 5000).map(e => [e, txt(e)]).filter(x => x[1]).slice(-4).reverse();
  el.replaceChildren(...items.map(([e, t]) => h("li", { class: "sys" }, h("time", null, clock(e.at)), h("div", { class: "body" }, t))));
}
function drawReplay(force) {
  if (!R.map || !R.layers || !document.body.contains(R.map.getContainer())) return;
  const now = performance.now(); if (!force && now - R.drawnAt < 90) return; R.drawnAt = now;
  const { start, end } = replayRange(), T = Math.max(start, Math.min(end, R.t));
  R.layers.clearLayers();
  for (const tr of G.tracks) {
    const pts = (tr.pts || []).filter(p => p.t <= T).sort((a, b) => a.t - b.t); if (!pts.length) continue;
    const runner = tr.role === "runner", col = runner ? "#1659c7" : "#c42b2b", last = pts[pts.length - 1];
    if (pts.length > 1) L.polyline(pts.map(p => [p.a, p.o]), { color: col, weight: runner ? 4 : 3, opacity: .75 }).addTo(R.layers);
    L.marker([last.a, last.o], { icon: pin(runner ? "run" : "hunt"), opacity: T - last.t > 3 * 60000 ? .5 : 1, zIndexOffset: runner ? 1000 : 0 })
      .bindTooltip(nickOf(tr.id) !== "Jemand" ? nickOf(tr.id) : tr.nick || "?", { permanent: true, direction: "top", offset: [0, -10] }).addTo(R.layers);
  }
  G.events.filter(e => e.type === "reveal" && e.lat != null && e.at <= T).forEach(e =>
    L.circleMarker([e.lat, e.lng], { radius: 5, color: "#fff", weight: 2, fillColor: "#1659c7", fillOpacity: 1 }).bindTooltip(`${clock(e.at)} · ${e.place || ""}`).addTo(R.layers));
  const pos = $("#rp-pos"); if (pos && document.activeElement !== pos) pos.value = String(Math.round((T - start) / Math.max(1, end - start) * 1000));
  const tl = $("#rp-time"); if (tl) tl.textContent = `${clock(T)} Uhr · ${dur(T - start)}`;
  replayTicker(T);
}
function playReplay() {
  if (!R.map) initReplay(); const { start, end } = replayRange();
  if (R.t >= end - 1000) R.t = start;
  R.playing = true; R.last = performance.now(); const b = $("#rp-play"); if (b) b.textContent = "❚❚ Pause";
  const step = ts => {
    if (!R.playing) return;
    const { end } = replayRange(); R.t += (ts - R.last) * R.speed; R.last = ts;
    if (R.t >= end) { R.t = end; drawReplay(true); pauseReplay(); return; }
    drawReplay(); R.raf = requestAnimationFrame(step);
  };
  R.raf = requestAnimationFrame(step);
}
function pauseReplay() { R.playing = false; cancelAnimationFrame(R.raf); const b = $("#rp-play"); if (b) b.textContent = "▶ Abspielen"; }
function stopReplay() { pauseReplay(); if (R.map) { try { R.map.remove(); } catch {} } Object.assign(R, { map: null, layers: null, fitted: false }); }

/* ---------- Spielleitung ---------- */
function announceForm() {
  return h("form", { onsubmit: async e => {
    e.preventDefault(); const f = e.target.elements, text = f.msg.value.trim(); if (!text) return;
    f.msg.value = ""; try { await addEvent({ type: "announce", to: f.to.value, text }); } catch (x) { console.error(x); f.msg.value = text; }
  } },
    h("label", { class: "f" }, "Durchsage",
      h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" },
        h("select", { id: "ann-to", name: "to" }, h("option", { value: "all" }, "an alle"), h("option", { value: "hunter" }, "nur Jäger"), h("option", { value: "runner" }, "nur Gejagte")),
        h("input", { id: "ann-msg", name: "msg", maxlength: "200", placeholder: "z. B. Noch 30 Minuten!", style: "flex:1;min-width:10rem" }),
        h("button", { type: "submit", class: "ghost" }, "Senden"))));
}
const leadArmed = {};
function arm(key, btn, label, fn) { // zweimal tippen zum Bestätigen
  if (!leadArmed[key]) { leadArmed[key] = true; btn.textContent = "Sicher? Nochmal tippen"; setTimeout(() => { leadArmed[key] = false; btn.textContent = label; G.rosterSig = ""; update(); }, 4000); return; }
  leadArmed[key] = false; fn();
}
async function regenCode(role, btn) {
  btn.disabled = true;
  try { const c = await createJoinCode(G.code, role); await db.doc("games/" + G.code).update({ codes: { ...G.game.codes, [role]: c } }); }
  catch (x) { console.error(x); } btn.disabled = false;
}
async function leadEnd(huntersWin) {
  try {
    await db.doc("games/" + G.code).update({ status: huntersWin ? "caught" : "escaped", endedAt: Date.now(), endedBy: "lead", claim: null });
    await addEvent({ type: huntersWin ? "caught" : "escaped", lead: true });
  } catch (x) { console.error(x); }
}
function buildLead(status, feedPanel) {
  const g = G.game, app = $("#app");
  stopReplay();
  const codeBox = role => h("div", { class: "codebox " + role },
    h("div", { class: "cap" }, role === "runner" ? "Code für die Gejagten" : "Code für die Jäger"),
    h("div", { class: "code big", id: "code-" + role }, g.codes?.[role] || "–"),
    h("div", { class: "btns" },
      h("button", { class: "ghost", onclick: e => shareLink(e.currentTarget, "#/join/" + G.game.codes[role], `Du bist ${role === "runner" ? "gejagt" : "Jäger"} bei „${G.game.name}“ – Code ${G.game.codes[role]}`) }, "Teilen"),
      h("button", { class: "ghost", onclick: e => arm("code-" + role, e.currentTarget, "Neuer Code", () => regenCode(role, e.currentTarget)) }, "Neuer Code")),
    h("button", { type: "button", class: "qr", id: "qr-" + role, title: "QR-Code groß anzeigen", "aria-label": `QR-Code für ${role === "runner" ? "die Gejagten" : "die Jäger"} groß anzeigen`, onclick: () => showQrBig(role) }),
    h("p", { class: "note" }, "Mit der Handykamera scannen – man landet direkt beim Beitreten. Antippen = groß anzeigen."));
  const newLead = LS.get("fahndung.newLead", null) === G.code;
  if (newLead) LS.set("fahndung.newLead", null);
  const leadLinkBtn = h("button", { class: newLead ? "" : "ghost", onclick: e => shareLink(e.currentTarget, `#/lead/${G.code}/${LS.get(leadKey(G.code), "")}`, `Spielleitung „${G.game.name}“`) }, "Spielleitungs-Link sichern");
  const controls = h("div", { class: "panel lead" },
    h("h3", null, "Spielleitung"),
    newLead ? h("p", { class: "banner" }, "Wichtig: Sichere jetzt deinen Spielleitungs-Link (z. B. an dich selbst schicken). Nur damit kommst du auf einem anderen Gerät wieder als Spielleitung rein. Gib ihn niemandem weiter.") : null,
    h("div", { class: "codes" }, codeBox("hunter"), codeBox("runner")),
    h("p", { class: "note" }, "Schick jedem Team seinen Code oder Link. Mit „Neuer Code“ wird der alte ungültig; wer schon drin ist, bleibt drin."),
    h("div", { class: "btns" }, leadLinkBtn),
    status === "lobby"
      ? h("div", null,
          h("div", { class: "fields" },
            h("label", { class: "f" }, "Spielfeld", (() => { const sel = fieldSelect("l-field", gameFieldId());
              sel.addEventListener("change", () => setEvent("field", { type: "field", fieldId: sel.value, goalWins: goalWins() }).catch(console.error)); return sel; })())),
          h("label", { class: "check" }, h("input", { type: "checkbox", id: "l-goal", checked: goalWins(),
            onchange: e => setEvent("field", { type: "field", fieldId: gameFieldId(), goalWins: e.target.checked }).catch(console.error) }), "Ziel-Linie erreicht = Gejagte gewinnen sofort"),
          h("p", { class: "note", id: "lobby-hint" }), h("div", { class: "btns" }, h("button", { class: "big", id: "start", onclick: startGame }, "Jagd starten")))
      : h("div", null, h("p", { class: "label" }, "Spiel vorzeitig beenden"),
          h("div", { class: "btns" },
            h("button", { class: "hunt", onclick: e => arm("end-h", e.currentTarget, "Jäger gewinnen", () => leadEnd(true)) }, "Jäger gewinnen"),
            h("button", { class: "run", onclick: e => arm("end-r", e.currentTarget, "Gejagte gewinnen", () => leadEnd(false)) }, "Gejagte gewinnen"))));
  const roster = h("div", { class: "panel" }, h("h3", null, "Spieler"), h("ul", { class: "roster lead-roster", id: "roster" }));
  G.rosterSig = "";
  app.replaceChildren(h("div", { class: "wrap" },
    h("div", { class: "top" },
      h("div", null, h("p", { class: "label" }, "Spielleitung"), h("h2", null, g.name)),
      h("div", { class: "btns", style: "align-items:center" }, h("span", { class: "pill" }, "Spiel ", h("strong", { class: "code" }, G.code)), h("a", { href: "#", class: "pill" }, "Verlassen"))),
    h("section", { class: "board", id: "board" }),
    h("div", { id: "claim" }),
    ...tabs("lead", status, [
      { id: "map", label: "Karte", content: [h("div", { id: "map", class: "map" }),
        status === "running" ? h("details", { class: "panel replay-wrap", ontoggle: e => { if (e.target.open) setTimeout(initReplay, 30); else pauseReplay(); } },
          h("summary", null, h("h3", null, "Rückblick abspielen")), replayPanel()) : null] },
      { id: "joker", label: "Joker", content: [h("div", { class: "panel lead" }, jokerEditor())] },
      { id: "spieler", label: "Spieler", content: [roster] },
      { id: "funk", label: "Funk", content: [feedPanel] },
      { id: "steuer", label: "Leitung", content: [controls, rulesPanel("lead", false)] },
    ], status === "lobby" ? "steuer" : "map")));
  initMap(false);
}
function renderLeadRoster() {
  const el = $("#roster"); if (!el) return;
  const now = Date.now();
  const sig = G.players.map(p => p.id + p.role + p.nick + (p.pos ? Math.floor((now - p.pos.t) / 60000) : "x") + (p.live?.why || "")).join() + JSON.stringify(leadArmed);
  if (sig === G.rosterSig) return; G.rosterSig = sig;
  const sorted = [...G.players].sort((a, b) => (a.role > b.role ? -1 : 1) || a.nick.localeCompare(b.nick));
  el.replaceChildren(...(sorted.length ? sorted.map(x => h("li", null,
    h("span", { class: "tag " + x.role }, x.role === "runner" ? "Gejagt" : "Jäger"), h("span", { style: "flex:1;min-width:6rem" }, x.nick,
      h("span", { class: "you" }, x.live ? ` · LIVE (${{ out: "außerhalb", peek: "Live-Blick", hot: "Heiß-Kalt" }[whyOf(x)]})` : x.pos ? ` · Standort ${ago(x.pos.t)}` : " · kein Standort")),
    h("button", { class: "ghost small", onclick: async e => { e.currentTarget.disabled = true;
      try { await db.doc(`games/${G.code}/players/${x.id}`).update({ role: x.role === "runner" ? "hunter" : "runner" }); } catch (y) { console.error(y); } } }, "Team wechseln"),
    h("button", { class: "ghost small", onclick: e => arm("rm-" + x.id, e.currentTarget, "Entfernen", async () => {
      try { await db.doc(`games/${G.code}/players/${x.id}`).delete(); } catch (y) { console.error(y); } }) }, leadArmed["rm-" + x.id] ? "Sicher? Nochmal tippen" : "Entfernen")))
    : [h("li", { class: "muted" }, "Noch niemand beigetreten.")]));
}
function updateLead() {
  const g = G.game, now = Date.now();
  renderLeadRoster(); updateJokerEditor(); updateBadges("lead");
  for (const r of ["hunter", "runner"]) { const c = $("#code-" + r); if (c && g.codes) c.textContent = g.codes[r]; renderQr(r); }
  const lh = $("#lobby-hint");
  if (lh) { const r = G.players.filter(x => x.role === "runner").length, hu = G.players.length - r;
    lh.textContent = !r ? "Noch keine Gejagten beigetreten." : !hu ? "Noch keine Jäger beigetreten." : `${r} gejagt, ${hu} Jäger. Bereit zum Start.`;
    const sb = $("#start"); if (sb) sb.disabled = !r || !hu; }
  renderFeed("lead");
  const board = $("#board");
  if (g.status !== "running") {
    if (board) board.replaceChildren(h("div", { class: "cap" }, "Aufstellung"), h("div", { class: "where" }, "Warten auf Abfahrt"),
      h("div", { class: "meta" }, `Spielfeld ${fieldName(gameFieldId())}${goalWins() ? " · Ziel = Sieg" : ""} · Spieldauer ${g.durationMin / 60} Std. · Vorsprung ${g.headstartMin} Min. · Meldung alle ${g.intervalMin} → ${Math.min(MIN_IV, g.intervalMin)} Min.`));
    drawMap("lead"); return;
  }
  const ph = phase();
  if (now >= ph.end && !g.claim) endGame();
  if (board) {
    const last = lastReveal();
    const kids = [h("div", { class: "row" },
      h("div", null, h("div", { class: "cap" }, ph.hunting ? "Nächste Meldung in" : "Vorsprung endet in"), flaps(dur(ph.next - now), "big")),
      h("div", null, h("div", { class: "cap" }, "Spielende in"), flaps(dur(ph.end - now), "mid")))];
    if (ph.cur) kids.push(h("div", { class: "meta" }, `Takt: alle ${ph.cur.minutes} Min.`));
    kids.push(h("div", null, h("div", { class: "cap" }, last ? `Letzte Meldung · ${clock(last.at)} Uhr · ${ago(last.at)}` : "Letzte Meldung"),
      h("div", { class: "where" }, last ? last.place || fmtCoord(last) : "Noch keine")));
    for (const x of G.players.filter(p => p.role === "runner")) {
      const pos = x.live || x.pos, gl = goalLine();
      kids.push(h("div", { class: "meta" }, `${x.nick}: `, !pos ? "kein Standort" : [`${x.live ? "LIVE" : "Standort"} ${ago(pos.t)}`,
        FIELD.loaded ? (inField(pos) ? " · im Spielfeld" : " · AUSSERHALB") : "", gl ? ` · ${fmtKm(kmToLine(pos, gl.pts))} bis zum Ziel` : ""]));
    }
    for (const team of ["runner", "hunter"]) { // nur laufende Joker – die ganze Übersicht steht im Reiter „Joker“
      const aj = activeJoker(team, now);
      if (aj) kids.push(h("div", { class: "meta" }, `Joker ${roleName(team)}: ${aj.name} läuft noch ${dur(aj.left)}`));
    }
    kids.push(...jokerBoard("lead", now));
    if (ph.late) kids.push(h("div", { class: "alert" }, `Meldung überfällig seit ${dur(now - ph.slotStart - ph.grace)}`));
    board.replaceChildren(...kids);
  }
  const claimBox = $("#claim");
  if (claimBox) {
    const c = g.claim;
    if (!c) { claimBox.replaceChildren(); delete claimBox.dataset.sig; }
    else if (claimBox.dataset.sig !== c.by + c.at) { claimBox.dataset.sig = c.by + c.at; buzz([300, 100, 300]);
      claimBox.replaceChildren(h("div", { class: "panel hunter" },
        h("h3", null, `${nickOf(c.by)} meldet: Gefasst!`), h("p", null, "Die Gejagten können bestätigen oder bestreiten. Als Spielleitung kannst du direkt entscheiden."),
        h("div", { class: "btns" }, h("button", { class: "hunt", onclick: confirmCatch }, "Gefasst – Jäger gewinnen"), h("button", { class: "ghost", onclick: rejectCatch }, "Nicht gefasst – weiter")))); }
  }
  drawMap("lead"); updateMapInfo();
}

/* ---------- Regeln & Joker (im Spiel, für beide Rollen) ---------- */
function rulesPanel(role, open) {
  const g = G.game, minIv = Math.min(MIN_IV, g.intervalMin), grace = g.graceMin || 5;
  const li = (title, ...txt) => h("li", null, h("b", null, title), ...txt);
  const sec = (title, ...items) => [h("h4", { class: "rules-h" }, title), h("ul", { class: "rules" }, ...items)];
  const jkList = team => (team === "runner" ? JK_RUNNER : JK_HUNTER).filter(k => jkTotal(k) > 0)
    .map(k => li(`${JOKERS[k].name} · ${jkTotal(k)}×` + (JOKERS[k].min ? ` · ${jkMin(k)} Min.` : ""), (untilText(k) ? `Nur ${untilText(k)}. ` : "") + jt(k, "desc") + (JOKERS[k].visible && role !== "lead" ? " Das andere Team sieht diesen Joker, weil es sich daran halten muss." : "")));
  const jkSec = team => { const l = jkList(team); return sec(role === "lead" ? `Joker der ${roleName(team)}` : "Eure Joker", ...(l.length ? l : [li("Keine", "Ihr habt gerade keine Joker. Die Spielleitung kann euch welche geben.")])); };
  const runnerJ = jkSec("runner"), hunterJ = jkSec("hunter");
  return h("details", { class: "panel rules-panel", ...(open ? { open: true } : {}) },
    h("summary", null, h("h3", null, "Regeln & Joker")),
    ...sec("Sicherheit – gilt immer",
      li("Straßenverkehr", "Die Verkehrsregeln gelten immer und gehen dem Spiel vor. Kein Rasen, kein Ausbremsen, Abdrängen oder Zuparken."),
      li("Handy im Auto", "Wer fährt, bedient kein Handy – das macht der Beifahrer. Allein im Auto: Handy in die Halterung und nur bei stehendem Auto benutzen."),
      li("Anhalten", "Muss ein Jäger wegen eines Jokers anhalten (Stopp!, Auto einfrieren): nie ruckartig bremsen oder auf der Fahrbahn halten, sondern ruhig bis zur nächsten sicheren Haltemöglichkeit fahren (Parkplatz, Haltebucht, Einfahrt)."),
      li("Feld- und Waldwege", "Mit dem Auto nur auf öffentlichen Straßen – keine Verfolgung auf Feld- und Waldwegen, dort sind Fußgänger unterwegs."),
      li("Fassen", "„Gefasst!“ zählt nur durch Berühren zu Fuß. Zum Fassen aussteigen – nie aus dem fahrenden Auto.")),
    ...sec("Ablauf",
      li("Flucht", `Das gejagte Team flüchtet ${g.durationMin / 60} Std. lang innerhalb des Spielfelds „${fieldName(gameFieldId())}“ (rote Linie auf der Karte) – nur zu Fuß.` + (FIELD.points[0] ? ` Start: ${FIELD.points[0].name}${FIELD.points[0].desc ? " – " + FIELD.points[0].desc : ""}.` : "")),
      goalLine() ? li("Ziel", goalWins() ? `Erreichen die Gejagten die Ziel-Linie (orange: ${goalLine().name.replace(/^ziel:?\s*/i, "")}), gewinnen sie sofort. Die App erkennt das automatisch, sobald das GPS der Gejagten auf etwa 30–60 m dran ist.` : `Die Ziel-Linie (orange: ${goalLine().name.replace(/^ziel:?\s*/i, "")}) bestimmt den Meldetakt: Je näher die Gejagten kommen, desto öfter melden sie sich.`) : null,
      li("Vorsprung", `Die Gejagten starten mit ${g.headstartMin} Min. Vorsprung. Die Jäger fahren erst los, wenn der Vorsprung abgelaufen ist.`),
      li("GPS-Meldungen", `Das Handy der Gejagten schickt seinen Standort automatisch an alle Jäger. Anfangs alle ${g.intervalMin} Min., dann immer öfter bis alle ${minIv} Min.: gegen Spielende und je näher die Gejagten der Ziel-Linie (orange) kommen – ab 8 km Abstand, ganz schnell ab 0,5 km. Der aktuelle Takt steht oben im Spielstand.`),
      li("Überfällig", `Kommt eine fällige Meldung nicht innerhalb von ${grace} Min. (bei kurzem Takt höchstens nach dem halben Takt), sehen alle „Meldung überfällig“. Die Meldung wird nachgeholt, sobald die App der Gejagten wieder offen ist und GPS hat.`),
      li("Spielfeld", "Verlassen die Gejagten das Spielfeld, sehen alle Jäger ihren Standort live (etwa alle 10 Sekunden) – so lange, bis sie wieder drin sind. Im Protokoll steht „Spielfeld verlassen“ und „Zurück im Feld“. Ungenaues GPS direkt an der Grenze zählt noch nicht als draußen. Straßen und Wege, die genau auf der Grenze liegen, gehören noch zum Spielfeld."),
      li("Fortbewegung", "Gejagte: nur zu Fuß (gehen oder rennen) – Fahrrad nur mit dem Fahrrad-Joker. Jäger: Auto, Fahrrad oder zu Fuß."),
      role === "hunter" ? li("Jäger untereinander", "Ihr seht euch gegenseitig auf der Karte, wenn „Meine Position mit den anderen Jägern teilen“ an ist.") : null,
      li("Zugriff", "Wer die Gejagten berührt, drückt „Gefasst!“. Die Gejagten bestätigen in ihrer App – oder bestreiten, dann geht die Jagd weiter."),
      li("Spielende", "Läuft die Zeit ab, ohne dass die Gejagten gefasst wurden, gewinnen die Gejagten." + (goalWins() && goalLine() ? " Erreichen sie vorher das Ziel, gewinnen sie sofort." : "")),
      g.codes ? li("Spielleitung", "Die Spielleitung spielt nicht mit. Sie sieht alle Standorte und Joker live, kann Durchsagen schicken, einen Streit um „Gefasst!“ entscheiden und das Spiel beenden.") : null,
      li("App offen lassen", NATIVE ? "Die App sendet auch im Hintergrund. Nicht komplett schließen (nicht wegwischen) und GPS anlassen." : "Im Browser gibt es kein GPS im Hintergrund: Lasst die App offen und das Display an, vor allem bei den Gejagten.")),
    ...sec("Joker allgemein",
      li("Ziehen", "Zweimal auf den Joker-Knopf tippen. Jeder Joker gilt für das ganze Team, nicht pro Person."),
      li("Geheim", "Das andere Team weiß nicht, welche Joker ihr habt. Zieht ihr einen, sieht es im Protokoll nur „Joker gezogen.“ – nicht welcher, nicht von wem und nicht wie lange. Ausnahme: Joker, an die sich das andere Team halten muss (z. B. Stopp!, Auto einfrieren, Eiszeit, Verhör), sieht es im Klartext."),
      li("Von der Spielleitung", "Die Spielleitung legt vor dem Spiel fest, welche Joker es gibt, und kann während des Spiels weitere vergeben. Ihr seht dann eine Nachricht im Protokoll."),
      li("Einer auf einmal", "Ihr könnt immer nur einen Joker gleichzeitig laufen haben. Der nächste geht erst, wenn der laufende vorbei ist." + (role === "hunter" ? " Eure Joker gehen erst nach dem Vorsprung." : ""))),
    ...(role === "lead" ? [...runnerJ, ...hunterJ] : role === "hunter" ? hunterJ : runnerJ)); // Joker des anderen Teams bleiben geheim
}
function routeKm(reveals) { let d = 0; const pts = reveals.filter(r => r.lat != null); for (let i = 1; i < pts.length; i++) d += km(pts[i - 1], pts[i]); return d; }

/* ---------- Spielfelder ----------
   Alle Felder stehen in felder/index.json (id, name, file) und als KML-Datei in felder/.
   Jedes Spiel merkt sich sein Feld im Ereignis "field" ({ fieldId, goalWins }).
   Ältere Spiele ohne dieses Ereignis bekommen das erste Feld der Liste. */
const FIELD = { id: null, poly: null, lines: [], points: [], name: "", desc: "", loaded: false };
let FIELDS = [{ id: "wesendorf", name: "Wesendorf", file: "felder/wesendorf.kml" }];
const fieldsReady = fetch("felder/index.json", { cache: "no-cache" }).then(r => r.ok ? r.json() : null)
  .then(list => { if (Array.isArray(list) && list.length) FIELDS = list; }).catch(() => {});
const fieldSetup = () => G.events.find(e => e.id === "field") || null;
const gameFieldId = () => fieldSetup()?.fieldId || FIELDS[0].id;
const goalWins = () => !!fieldSetup()?.goalWins;
const fieldName = id => FIELDS.find(f => f.id === id)?.name || id;
function ensureField() { if (G.game && FIELD.id !== gameFieldId()) loadField(gameFieldId()); }
function kmlColor(c, fallback) { // KML: aabbggrr
  if (!c || c.length !== 8) return fallback;
  return { color: "#" + c.slice(6, 8) + c.slice(4, 6) + c.slice(2, 4), opacity: parseInt(c.slice(0, 2), 16) / 255 };
}
const parseCoords = t => t.trim().split(/\s+/).map(x => x.split(",").map(Number)).filter(a => a.length >= 2 && !isNaN(a[0]) && !isNaN(a[1])).map(a => [a[1], a[0]]);
async function loadField(id) {
  await fieldsReady;
  const f = FIELDS.find(x => x.id === id) || FIELDS[0];
  Object.assign(FIELD, { id, poly: null, lines: [], points: [], name: "", desc: "", style: null, loaded: false });
  if (G.fieldLayer) { G.fieldLayer.remove(); G.fieldLayer = null; }
  try {
    const r = await fetch(f.file, { cache: "no-cache" }); if (!r.ok || FIELD.id !== id) return;
    const text = await r.text(); if (FIELD.id !== id) return;
    const x = new DOMParser().parseFromString(text, "application/xml");
    const styles = {};
    x.querySelectorAll("Style").forEach(st => { styles[st.getAttribute("id")] = {
      line: st.querySelector("LineStyle > color")?.textContent.trim(), width: +(st.querySelector("LineStyle > width")?.textContent || 3),
      fill: st.querySelector("PolyStyle > color")?.textContent.trim() }; });
    x.querySelectorAll("Placemark").forEach(pm => {
      const name = pm.querySelector("name")?.textContent.trim() || "", desc = pm.querySelector("description")?.textContent.trim() || "";
      const st = styles[(pm.querySelector("styleUrl")?.textContent || "").replace("#", "")] || {};
      const poly = pm.querySelector("Polygon outerBoundaryIs coordinates"), line = pm.querySelector("LineString coordinates"), pt = pm.querySelector("Point coordinates");
      if (poly && !FIELD.poly) { FIELD.poly = parseCoords(poly.textContent); FIELD.name = name; FIELD.desc = desc; FIELD.style = st; }
      else if (line) FIELD.lines.push({ name, pts: parseCoords(line.textContent), style: st, goal: /^ziel/i.test(name) });
      else if (pt) FIELD.points.push({ name, desc, pt: parseCoords(pt.textContent)[0] });
    });
    FIELD.loaded = !!(FIELD.poly && FIELD.poly.length > 2);
    G.fitFor = null; mapSig = ""; feedSig = ""; G.built = null;
    if (FIELD.loaded) drawField();
    if (G.game) render();
  } catch (e) { console.warn("Spielfeld nicht geladen", e); }
}
function inField(p) { // Punkt-in-Polygon (Ray Casting)
  if (!FIELD.loaded) return true;
  const poly = FIELD.poly; let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > p.lat) !== (yj > p.lat) && p.lng < (xj - xi) * (p.lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function kmToLine(p, pts) { // kürzester Abstand Punkt–Linienzug in km (lokal eben genähert)
  const k = Math.cos(p.lat * Math.PI / 180), X = q => [q[1] * k * 111.32, q[0] * 110.57], P = X([p.lat, p.lng]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const A = X(pts[i - 1]), B = X(pts[i]), dx = B[0] - A[0], dy = B[1] - A[1];
    const t = Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy));
  }
  return best;
}
const goalLine = () => FIELD.lines.find(l => l.goal);
function kmToEdge(p) { return FIELD.loaded ? kmToLine(p, [...FIELD.poly, FIELD.poly[0]]) : Infinity; }
function drawField() {
  if (!G.map || !FIELD.loaded || !window.L) return;
  if (G.fieldLayer) G.fieldLayer.remove();
  G.fieldLayer = L.layerGroup().addTo(G.map);
  const fs = FIELD.style || {}, edge = kmlColor(fs.line, { color: "#e61e1e", opacity: 1 }), fill = kmlColor(fs.fill, { color: "#e61e1e", opacity: .2 });
  L.polygon(FIELD.poly, { color: edge.color, weight: fs.width || 3, opacity: edge.opacity, fillColor: fill.color, fillOpacity: Math.min(fill.opacity, .15), interactive: false }).addTo(G.fieldLayer);
  for (const l of FIELD.lines) {
    const c = kmlColor(l.style.line, { color: "#1e8cff", opacity: 1 });
    L.polyline(l.pts, { color: c.color, weight: l.style.width || 4, opacity: c.opacity }).bindTooltip(l.name, { sticky: true }).addTo(G.fieldLayer);
  }
  for (const p of FIELD.points) L.marker(p.pt, { icon: L.divIcon({ className: "", html: '<div class="pin start"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }) })
    .bindTooltip(p.name + (p.desc ? " – " + p.desc : "")).addTo(G.fieldLayer);
}

/* ---------- Karte ---------- */
// Kartenansicht: Satellit (Standard) oder Straßenkarte, Umschalter oben rechts
const BASES = {
  sat: () => L.layerGroup([
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18, attribution: "Satellitenbild © Esri, Maxar, Earthstar Geographics" }),
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18 }),
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18, opacity: .7 })]),
  map: () => L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" })
};
function addBaseLayers(map) {
  let baseKey = LS.get("fahndung.base", "sat"), base = BASES[baseKey]().addTo(map);
  const Toggle = L.Control.extend({ options: { position: "topright" }, onAdd() {
    const btn = L.DomUtil.create("button", "maptoggle");
    btn.type = "button"; btn.textContent = baseKey === "sat" ? "Karte" : "Satellit";
    L.DomEvent.disableClickPropagation(btn);
    btn.addEventListener("click", () => {
      map.removeLayer(base); baseKey = baseKey === "sat" ? "map" : "sat"; LS.set("fahndung.base", baseKey);
      base = BASES[baseKey]().addTo(map); base.bringToBack?.(); btn.textContent = baseKey === "sat" ? "Karte" : "Satellit";
    });
    return btn; } });
  new Toggle().addTo(map);
}
/* Vollbild für die Karte: Die Karte legt sich über die ganze Seite (echtes Browser-Vollbild gibt es auf dem
   iPhone für Webseiten nicht). Oben links eine kleine Info-Leiste mit Countdown und dringenden Hinweisen. */
function addFullscreen(map) {
  const el = map.getContainer();
  const Ctl = L.Control.extend({ options: { position: "topright" }, onAdd() {
    const btn = L.DomUtil.create("button", "maptoggle mapfull-btn");
    btn.type = "button"; btn.textContent = "⛶"; btn.title = "Vollbild"; btn.setAttribute("aria-label", "Karte im Vollbild");
    L.DomEvent.disableClickPropagation(btn);
    btn.addEventListener("click", () => setMapFull(map, !el.classList.contains("mapfull")));
    return btn; } });
  new Ctl().addTo(map);
  const info = L.DomUtil.create("div", "mapfull-info", el); info.setAttribute("aria-live", "polite");
  L.DomEvent.disableClickPropagation(info);
}
function setMapFull(map, on) {
  const el = map.getContainer();
  el.classList.toggle("mapfull", on); document.body.classList.toggle("map-open", on);
  const btn = el.querySelector(".mapfull-btn"); if (btn) { btn.textContent = on ? "✕" : "⛶"; btn.title = on ? "Vollbild beenden" : "Vollbild"; btn.setAttribute("aria-label", btn.title); }
  G.mapFull = on ? map : null;
  setTimeout(() => { map.invalidateSize(); if (map === G.map) { G.fitFor = null; mapSig = ""; update(); } }, 60);
  updateMapInfo();
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && G.mapFull) setMapFull(G.mapFull, false); });
function updateMapInfo() {
  const map = G.mapFull, el = map?.getContainer().querySelector(".mapfull-info"); if (!el) return;
  const g = G.game, ph = g?.status === "running" ? phase() : null, now = Date.now();
  if (!ph) { el.textContent = map === R.map ? "Rückblick" : ""; el.hidden = !el.textContent; return; }
  const lines = [`${ph.hunting ? "Nächste Meldung" : "Vorsprung"} ${dur(ph.next - now)} · Ende ${dur(ph.end - now)}`];
  const role = isLead() ? "lead" : me()?.role;
  const alerts = [...document.querySelectorAll("#board .alert")].map(a => a.textContent.trim()).filter(Boolean).slice(0, 2);
  el.replaceChildren(h("div", { class: "mono" }, lines[0]), ...alerts.map(a => h("div", { class: "mf-alert" }, a)),
    ...(role === "runner" && GPS.fresh() && goalLine() ? [h("div", null, `${fmtKm(kmToLine(GPS.fix, goalLine().pts))} bis zum Ziel`)] : []));
  el.hidden = false;
}
function initMap(trail) {
  const el = $("#map"); if (!el) return;
  if (!window.L) { el.classList.add("empty"); el.textContent = "Karte konnte nicht geladen werden."; return; }
  G.map = L.map(el, { zoomControl: true, attributionControl: true }).setView([51.16, 10.45], 6);
  addBaseLayers(G.map); addFullscreen(G.map);
  G.layers = L.layerGroup().addTo(G.map); mapSig = ""; G.fieldLayer = null;
  G.trail = trail;
  drawField();
  setTimeout(() => G.map?.invalidateSize(), 50);
}
const pin = cls => L.divIcon({ className: "", html: `<div class="pin ${cls}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] });
let mapSig = "";
function drawMap(role) {
  if (!G.map || !G.layers) return;
  const sig = role + G.events.length + (lastReveal()?.id || "") + (GPS.fix?.t || 0) + G.players.map(p => (p.pos?.t || 0) + "/" + (p.live?.t || 0) + (p.live?.why || "")).join() + (radarLeft() > 0 ? "R" : "") + (G.built || "");
  if (sig === mapSig) return; mapSig = sig;
  G.layers.clearLayers();
  const pts = [];
  const reveals = G.events.filter(e => e.type === "reveal" && e.lat != null);
  // Spur der Meldungen
  if (reveals.length > 1) L.polyline(reveals.map(r => [r.lat, r.lng]), { color: getComputedStyle(document.body).getPropertyValue("--runner").trim() || "#1659c7", weight: 3, dashArray: "6 6", opacity: .8 }).addTo(G.layers);
  reveals.forEach((r, i) => {
    const isLast = i === reveals.length - 1;
    if (isLast && r.acc) L.circle([r.lat, r.lng], { radius: Math.max(r.acc, 30), color: "#c42b2b", weight: r.fog ? 2 : 1, dashArray: r.fog ? "6 6" : null, fillOpacity: .12 }).addTo(G.layers);
    L.marker([r.lat, r.lng], { icon: pin(isLast ? "h" : "r"), opacity: isLast ? 1 : .55 })
      .bindTooltip(`${clock(r.at)} · ${r.place || fmtCoord(r)}`).addTo(G.layers);
    if (isLast) pts.push([r.lat, r.lng]);
  });
  // eigene Position
  if (GPS.fresh()) { L.marker([GPS.fix.lat, GPS.fix.lng], { icon: pin("me"), zIndexOffset: 1000 }).bindTooltip("Du").addTo(G.layers); pts.push([GPS.fix.lat, GPS.fix.lng]); }
  // Radar-Joker: einmaliges Bild der Jäger (nur für die Gejagten)
  if (role === "runner" && radarLeft() > 0) for (const x of radarHunters()) {
    if (!x.pos) continue;
    L.marker([x.pos.lat, x.pos.lng], { icon: pin("h") }).bindTooltip(`Radar · ${x.nick} · ${clock(x.pos.t)} Uhr`, { permanent: true, direction: "top", offset: [0, -10] }).addTo(G.layers);
    pts.push([x.pos.lat, x.pos.lng]);
  }
  // Spielleitung: alle Spieler mit Standort
  if (role === "lead") for (const p of G.players) {
    if (!p.pos || (p.live && livesFor("lead").includes(p))) continue;
    L.marker([p.pos.lat, p.pos.lng], { icon: pin(p.role === "runner" ? "run" : "hunt"), zIndexOffset: p.role === "runner" ? 1500 : 500 })
      .bindTooltip(`${p.nick} · ${ago(p.pos.t)}`, { permanent: true, direction: "top", offset: [0, -10] }).addTo(G.layers);
    pts.push([p.pos.lat, p.pos.lng]);
  }
  // andere Jäger (nur für Jäger)
  if (role === "hunter") for (const p of G.players) {
    if (p.id === myId || p.role !== "hunter" || !p.pos || Date.now() - p.pos.t > 10 * 60000) continue;
    L.marker([p.pos.lat, p.pos.lng], { icon: pin("r") }).bindTooltip(`${p.nick} · ${ago(p.pos.t)}`).addTo(G.layers);
  }
  // Live-Position außerhalb des Spielfelds (für alle sichtbar)
  const lives = livesFor(role);
  for (const p of lives) {
    const l = p.live;
    if (l.acc) L.circle([l.lat, l.lng], { radius: Math.max(l.acc, 20), color: "#c42b2b", weight: 1, fillOpacity: .15 }).addTo(G.layers);
    L.marker([l.lat, l.lng], { icon: pin("live"), zIndexOffset: 2000 }).bindTooltip(`${{ peek: "LIVE-BLICK", hot: "HEISS-KALT" }[whyOf(p)] || "LIVE"} · ${p.nick} · ${ago(l.t)}`, { permanent: role !== "runner", direction: "top", offset: [0, -10] }).addTo(G.layers);
    if (role !== "runner") pts.push([l.lat, l.lng]);
  }
  // Ausschnitt nur anpassen, wenn eine neue Meldung kam oder ein Live-Ping beginnt
  const last = reveals.at(-1);
  const fitKey = (last?.id || "none") + (pts.length) + (lives.length ? "live" : "") + (role === "runner" && radarLeft() > 0 ? "radar" + radarHunters().filter(x => x.pos).length : "") + (role === "lead" ? "lead" + G.players.filter(p => p.pos).length : "");
  if (G.fitFor !== fitKey && pts.length && (last || !FIELD.loaded)) {
    G.fitFor = fitKey;
    if (pts.length === 1) G.map.setView(pts[0], 14); else G.map.fitBounds(pts, { padding: [40, 40], maxZoom: 15 });
  } else if (!last && FIELD.loaded && G.fitFor !== "field") {
    G.fitFor = "field"; G.map.fitBounds(FIELD.poly, { padding: [20, 20] });
  }
}

/* ---------- Panels ---------- */
// Gejagte: Fragen/Spurenleser bleiben oben sichtbar, der Rest kommt in die Reiter „Joker“ und „Melden“.
function runnerAlerts() {
  return h("div", { class: "alerts" },
    h("div", { id: "r-questions" }),
    h("div", { id: "r-track", hidden: true, class: "panel runner" },
      h("label", { class: "f" }, "Spurenleser: Eure Richtung (wird bei den nächsten Meldungen mitgeschickt)",
        h("input", { id: "r-tdir", maxlength: "60", value: LS.get("fahndung.tdir", ""), placeholder: "z. B. Richtung Wahrenholz", oninput: e => LS.set("fahndung.tdir", e.target.value) }))));
}
function runnerJokerPanel() {
  return h("div", { class: "panel runner" }, h("h3", null, "Eure Joker"), h("div", { id: "r-jokers", class: "jokers" }));
}
function runnerPanel() { // Reiter „Melden“
  const err = h("p", { class: "err", role: "alert" });
  const mode = MODES.includes(LS.get("fahndung.mode", "")) ? LS.get("fahndung.mode", "") : MODES[0];
  return h("div", { class: "panel runner" },
    h("h3", null, "Ihr seid gejagt"),
    h("p", { id: "r-hint", class: "note" }),
    h("label", { class: "f" }, "Womit seid ihr gerade unterwegs?",
      h("select", { id: "r-mode", onchange: e => LS.set("fahndung.mode", e.target.value) }, MODES.map(m => h("option", { selected: m === mode }, m)))),
    h("p", { class: "note" }, "Wird bei jeder automatischen Meldung mitgeschickt. Halte es aktuell."),
    h("details", { class: "manual" }, h("summary", null, "Von Hand melden (z. B. ohne GPS)"),
    h("form", { onsubmit: async e => {
      e.preventDefault(); err.textContent = "";
      const f = new FormData(e.target), ph = phase();
      const typed = String(f.get("place")).trim();
      const fix = GPS.fresh() ? { ...GPS.fix } : null;
      if (!fix && !typed) { err.textContent = "Kein GPS-Signal. Gib den Ort von Hand ein."; return; }
      const btn = e.submitter; if (btn) btn.disabled = true;
      try {
        const place = typed || await placeName(fix);
        const ev = await withJokers({ type: "reveal", place, mode: $("#r-mode").value, dir: String(f.get("dir")).trim(), note: String(f.get("note")).trim(), auto: false,
          ...(fix ? { lat: fix.lat, lng: fix.lng, acc: fix.acc } : {}) });
        if (ph.due) await setEvent("r" + ph.slot, { ...ev, slot: ph.slot }); else await addEvent({ ...ev, slot: null });
        e.target.reset();
      } catch (x) { console.error(x); err.textContent = "Meldung nicht gesendet. Prüf dein Netz und tipp nochmal."; }
      finally { if (btn) btn.disabled = false; }
    } },
      h("div", { class: "fields" },
        h("label", { class: "f" }, "Ort (leer = GPS)", h("input", { id: "r-place", name: "place", maxlength: "80", placeholder: "z. B. Wesendorf, Edeka-Parkplatz" })),
        h("label", { class: "f" }, "Richtung", h("input", { id: "r-dir", name: "dir", maxlength: "60", placeholder: "z. B. Richtung Wahrenholz" }))),
      h("label", { class: "f" }, "Hinweis für die Jäger (optional)", h("input", { id: "r-note", name: "note", maxlength: "120", placeholder: "z. B. Feldweg am Waldrand / rote Jacke" })),
      h("div", { class: "btns" },
        h("button", { type: "submit", class: "run big", id: "r-send" }, "Jetzt melden")))),
    err);
}
function hunterPanel() { // bleibt oben sichtbar: Hinweis + „Gefasst!“
  const err = h("p", { class: "err", role: "alert" });
  let armed = false;
  return h("div", { class: "panel hunter catchbar" },
    h("p", { id: "h-hint", class: "note" }),
    h("div", { class: "btns" },
      h("button", { class: "hunt big", id: "h-catch", onclick: async e => {
        const btn = e.currentTarget; err.textContent = "";
        if (G.game.claim) return;
        if (!armed) { armed = true; btn.textContent = "Wirklich? Nochmal tippen"; setTimeout(() => { armed = false; btn.textContent = "Gefasst!"; }, 4000); return; }
        armed = false; btn.disabled = true;
        try { await db.doc("games/" + G.code).update({ claim: { by: myId, at: Date.now() } }); await addEvent({ type: "claim" }); }
        catch (x) { console.error(x); err.textContent = "Konnte nicht gemeldet werden. Nochmal versuchen."; }
        btn.textContent = "Gefasst!"; update();
      } }, "Gefasst!"),
      h("span", { class: "note" }, "Erst drücken, wenn ihr die Gejagten zu Fuß berührt habt.")),
    err);
}
function hunterJokerPanel() {
  return h("div", { class: "panel hunter" }, h("h3", null, "Eure Joker"), h("div", { id: "h-jokers", class: "jokers" }));
}
function hunterSharePanel() {
  return h("div", { class: "panel" },
    h("label", { class: "check" }, h("input", { type: "checkbox", id: "h-share", checked: LS.get("fahndung.shareHunters", true),
      onchange: e => { LS.set("fahndung.shareHunters", e.target.checked); GPS.lastShare = 0; if (!e.target.checked) db.doc(`games/${G.code}/players/${myId}`).update({ pos: null }).catch(() => {}); } }),
      "Meine Position mit den anderen Jägern teilen"));
}

function chatForm(role) {
  return h("form", { onsubmit: async e => {
    e.preventDefault(); const inp = e.target.elements.msg; const text = inp.value.trim(); if (!text) return;
    inp.value = ""; try { await addEvent({ type: "msg", team: role, text }); } catch { inp.value = text; }
  } },
    h("label", { class: "f" }, role === "runner" ? "Teamfunk (nur euer Team)" : "Jägerfunk (nur Jäger)",
      h("div", { style: "display:flex;gap:8px" }, h("input", { id: "msg-" + role, name: "msg", maxlength: "200", placeholder: role === "runner" ? "z. B. Wir gehen am Bach entlang?" : "z. B. Ich fahre die K7 hoch" }),
        h("button", { type: "submit", class: "ghost" }, "Senden"))));
}

async function startGame(e) {
  const btn = e.currentTarget; btn.disabled = true;
  try { await db.doc("games/" + G.code).update({ status: "running", startedAt: Date.now() }); await addEvent({ type: "start" }); }
  catch (x) { console.error(x); btn.disabled = false; }
}

/* ---------- GPS-Ereignisse ---------- */
/* Rückblick: Jedes Handy hängt alle 30 s seinen Standort an seinen Weg an (games/{code}/tracks/{id}).
   Spieler bekommen die Wege erst nach Spielende, die Spielleitung schon während des Spiels. */
async function appendTrack(fix) {
  const p = me(); if (!p || !G.code) return;
  const pt = { t: fix.t, a: +fix.lat.toFixed(5), o: +fix.lng.toFixed(5) }, ref = db.doc(`games/${G.code}/tracks/${myId}`);
  try {
    if (isLive && window.firebase?.firestore?.FieldValue) await ref.set({ nick: p.nick, role: p.role, pts: firebase.firestore.FieldValue.arrayUnion(pt) }, { merge: true });
    else { const snap = await ref.get(); const d = exists(snap) ? snap.data() : {}; await ref.set({ nick: p.nick, role: p.role, pts: [...(d.pts || []), pt] }); }
  } catch (x) { console.warn("Weg nicht gespeichert", x); }
}
function onFix() {
  const p = me();
  // Gejagte: Position für die Spielleitung (die Jäger sehen sie in der App nicht)
  if (G.game?.status === "running" && p?.role === "runner" && G.game.codes && Date.now() - GPS.lastShare > 30000) {
    GPS.lastShare = Date.now();
    updateMe({ pos: { lat: GPS.fix.lat, lng: GPS.fix.lng, acc: GPS.fix.acc, t: GPS.fix.t } }).catch(() => {});
    appendTrack(GPS.fix);
  }
  if (G.game?.status === "running" && p?.role === "hunter" && LS.get("fahndung.shareHunters", true) && Date.now() - GPS.lastShare > 30000) {
    GPS.lastShare = Date.now();
    updateMe({ pos: { lat: GPS.fix.lat, lng: GPS.fix.lng, acc: GPS.fix.acc, t: GPS.fix.t } }).catch(() => {});
    appendTrack(GPS.fix);
  }
  update();
}
async function maybeAutoReveal(ph) {
  if (!ph?.due || !GPS.fresh() || autoTried.has(ph.slot)) return;
  const k = ph.slot; autoTried.add(k);
  const fix = { ...GPS.fix };
  try {
    const ev = await withJokers({ type: "reveal", slot: k, place: await placeName(fix), lat: fix.lat, lng: fix.lng, acc: fix.acc, mode: $("#r-mode")?.value || LS.get("fahndung.mode", ""), dir: "", note: "", auto: true });
    if (phase()?.covered(k)) return;
    await setEvent("r" + k, ev);
    buzz(200);
  } catch (x) { console.error(x); autoTried.delete(k); }
}

/* Ziel erreicht: Kommen die Gejagten bis auf etwa 30–60 m (je nach GPS-Genauigkeit) an die Ziel-Linie,
   gewinnen sie sofort – wenn die Spielleitung das beim Feld eingestellt hat. */
let goalSent = false;
function goalCheck() {
  const g = G.game, gl = goalLine();
  if (goalSent || !goalWins() || !gl || g?.status !== "running" || g.claim || me()?.role !== "runner" || !GPS.fresh(30000)) return;
  const fix = GPS.fix, reach = Math.max(30, Math.min(fix.acc || 30, 60));
  if (kmToLine(fix, gl.pts) * 1000 > reach) return;
  goalSent = true; buzz([400, 100, 400, 100, 400]);
  db.doc("games/" + G.code).update({ status: "escaped", endedAt: Date.now(), endedBy: "goal" })
    .then(() => addEvent({ type: "escaped", goal: true, lat: fix.lat, lng: fix.lng }))
    .catch(x => { console.error(x); goalSent = false; });
}

/* Live-Ping: Ist das gejagte Team außerhalb des Spielfelds, schickt sein Handy alle LIVE_EVERY ms
   den Standort ins eigene Spielerdokument (Feld "live"). Zurück im Feld wird "live" gelöscht.
   Damit ungenaues GPS an der Grenze nicht ständig umschaltet, gilt man erst als draußen,
   wenn man mehr als min(Genauigkeit, 50 m) jenseits der Grenze ist. */
const LIVE_EVERY = 10000, LIVE_STALE = 60000;
const liveState = { busy: false, lastSent: 0 }; // why: lokal bekannter Zustand (der Listener kann im Hintergrund hinterherhinken)
function isOut(fix) { return FIELD.loaded && !inField(fix) && kmToEdge(fix) * 1000 > Math.min(fix.acc || 0, 50); }
/* Live-Standort der Gejagten im Feld "live" (mit why):
   "out"  – außerhalb des Spielfelds (alle sehen es, mit Protokolleintrag)
   "peek" – Live-Blick-Joker der Jäger (nur Jäger sehen die Position)
   "hot"  – Heiß-Kalt-Joker (Jäger sehen nur den Abstand) */
async function liveTick() {
  const p = me();
  if (G.game?.status !== "running" || p?.role !== "runner" || !GPS.fresh(30000) || liveState.busy) return;
  const fix = GPS.fix, now = Date.now();
  const cur = liveState.why !== undefined ? liveState.why : p.live ? (p.live.why || "out") : null;
  const out = isOut(fix) || (cur === "out" && !inField(fix)); // Hysterese an der Grenze
  const want = out && !borderLeft(now) ? "out" : jkLeft("peek", now) ? "peek" : jkLeft("hot", now) ? "hot" : null;
  if (want === cur && (!want || now - liveState.lastSent < LIVE_EVERY)) return;
  liveState.busy = true;
  try {
    if (want) {
      liveState.lastSent = now;
      const since = want === cur ? (p.live?.since || liveState.since || now) : now;
      await updateMe({ live: { lat: fix.lat, lng: fix.lng, acc: fix.acc, t: now, since, why: want } });
      liveState.why = want; liveState.since = since;
      if (want === "out" && cur !== "out") { await addEvent({ type: "out", lat: fix.lat, lng: fix.lng }); buzz([200, 100, 200]); }
      // Grenzgänger: für die Jäger sieht das Ende des Live-Pings aus wie „Zurück im Feld“.
      else if (cur === "out") await addEvent({ type: "in", ...(borderLeft(now) ? { masked: true } : {}) });
    } else {
      await updateMe({ live: null }); liveState.why = null; liveState.lastSent = 0;
      if (cur === "out") await addEvent({ type: "in", ...(borderLeft(now) ? { masked: true } : {}) });
    }
  } catch (x) { console.error(x); }
  finally { liveState.busy = false; }
}
const whyOf = x => x.live?.why || "out";
// Alle Live-Standorte; einen veralteten "out"-Eintrag blendet ein laufender Grenzgänger aus.
const liveRunners = () => G.game?.status === "running" ? G.players.filter(x => x.role === "runner" && x.live && !(whyOf(x) === "out" && borderLeft())) : [];
// Was darf diese Rolle sehen? Gejagte: nur "out". Jäger: Position bei "out" und "peek", bei "hot" nur den Abstand.
const livesFor = role => liveRunners().filter(x => role === "lead" || whyOf(x) === "out" || (role === "hunter" && whyOf(x) === "peek"));
const compass = (a, b) => { const r = x => x * Math.PI / 180, y = Math.sin(r(b.lng - a.lng)) * Math.cos(r(b.lat)),
  x = Math.cos(r(a.lat)) * Math.sin(r(b.lat)) - Math.sin(r(a.lat)) * Math.cos(r(b.lat)) * Math.cos(r(b.lng - a.lng));
  return ["N", "NO", "O", "SO", "S", "SW", "W", "NW"][Math.round(((Math.atan2(y, x) * 180 / Math.PI + 360) % 360) / 45) % 8]; };

/* ==================== Joker ====================
   Welche Joker es gibt und wie viele, legt die Spielleitung fest (Ereignis "jokerset", jederzeit änderbar).
   Gezogen wird ein Joker als Ereignis { type: "jk", kind, team, … }. Funkstille deckt einen Takt ab ("r"+Takt).
   Ältere Spiele (joker/border/radar/hjoker) werden mitgezählt.
   visible: das andere Team sieht diesen Joker im Klartext (weil es sich daran halten muss).
   blocks: zählt als „laufender“ Joker – pro Team läuft immer nur einer. */
const MINUTE = 60000;
const JOKERS = {
  funk:   { team: "runner", name: "Funkstille", short: "Eine Meldung fällt aus",
            desc: "Die nächste fällige GPS-Meldung fällt aus. Zieht ihr ihn, während eine Meldung fällig ist, fällt genau diese aus." },
  border: { team: "runner", name: "Grenzgänger", min: 10, blocks: true, short: "{m} Min. außerhalb ohne Live-Ping",
            desc: "{m} Minuten lang dürft ihr außerhalb des Spielfelds sein, ohne dass die Jäger euch live sehen. Wart ihr schon live sichtbar, endet der Live-Ping sofort – die Jäger sehen „Zurück im Feld“. Die normalen Takt-Meldungen laufen weiter." },
  radar:  { team: "runner", name: "Radar", min: 10, blocks: true, short: "Jäger einmal orten",
            desc: "Ihr seht einmalig die Standorte aller Jäger, {m} Minuten lang auf eurer Karte, mit Abstand und Richtung. Die Jäger-Apps schicken in den ersten 2 Minuten ihren aktuellen Standort nach." },
  fog:    { team: "runner", name: "Nebel", short: "Nächste Meldung nur ungefähr",
            desc: "Eure nächste Meldung zeigt nur den Ort (Dorf) und einen Kreis von 1,5 km statt eures genauen Standorts." },
  breath: { team: "runner", name: "Langer Atem", short: "Aktueller Takt doppelt so lang",
            desc: "Der laufende Meldetakt dauert doppelt so lange – die nächste Meldung kommt entsprechend später." },
  camo:   { team: "runner", name: "Tarnung", short: "Nächste Meldung ohne Fortbewegung/Richtung",
            desc: "Bei eurer nächsten Meldung sehen die Jäger weder Fortbewegung noch Richtung noch Hinweis." },
  stop:   { team: "runner", name: "Stopp!", min: 5, blocks: true, visible: true, short: "Jäger {m} Min. stehen bleiben",
            desc: "Alle Jäger müssen {m} Minuten dort bleiben, wo sie gerade sind – nicht fahren, nicht laufen. Nicht ruckartig bremsen und nicht auf der Fahrbahn halten: Wer gerade Auto fährt, fährt ruhig weiter bis zur nächsten sicheren Haltemöglichkeit (Parkplatz, Haltebucht, Einfahrt) und hält dort." },
  car:    { team: "runner", name: "Auto einfrieren", min: 10, blocks: true, visible: true, short: "Jäger {m} Min. ohne Auto",
            desc: "{m} Minuten lang dürfen die Jäger nicht Auto fahren – nur Fahrrad oder zu Fuß. Nicht ruckartig bremsen und nicht auf der Fahrbahn halten: Wer gerade Auto fährt, fährt ruhig weiter bis zur nächsten sicheren Haltemöglichkeit (Parkplatz, Haltebucht, Einfahrt) und hält dort. Dort bleibt das Auto stehen." },
  bike:   { team: "runner", name: "Fahrrad", min: 10, blocks: true, visible: true, short: "{m} Min. Fahrrad fahren",
            desc: "{m} Minuten lang dürft ihr Fahrrad fahren statt nur zu Fuß zu gehen. Danach geht es wieder zu Fuß weiter." },
  ping:   { team: "hunter", name: "Sofortortung", short: "Sofort eine Extra-Meldung",
            desc: "Das Handy der Gejagten schickt sofort eine Extra-Meldung. Ist ihre App gerade zu, wird sie bis 15 Minuten danach nachgeholt." },
  peek:   { team: "hunter", name: "Live-Blick", min: 3, blocks: true, short: "{m} Min. live sehen",
            desc: "{m} Minuten lang seht ihr die Gejagten live auf der Karte (etwa alle 10 Sekunden)." },
  hot:    { team: "hunter", name: "Heiß-Kalt", min: 5, blocks: true, short: "{m} Min. nur der Abstand",
            desc: "{m} Minuten lang seht ihr nur, wie weit die Gejagten von euch weg sind – ohne Richtung und Karte – und ob es wärmer 🔥 oder kälter ❄ wird." },
  turbo:  { team: "hunter", name: "Taktbeschleuniger", min: 30, blocks: true, short: "{m} Min. halber Meldetakt",
            desc: "{m} Minuten lang melden sich die Gejagten doppelt so oft (höchstens alle 3 Minuten)." },
  track:  { team: "hunter", name: "Spurenleser", visible: true, short: "3 Meldungen mit Fortbewegung + Richtung",
            desc: "Bei ihren nächsten 3 Meldungen müssen die Gejagten Fortbewegung und Richtung angeben." },
  jam:    { team: "hunter", name: "Störsender", short: "Beendet einen laufenden Grenzgänger",
            desc: "Läuft bei den Gejagten gerade ein Grenzgänger, ist er sofort vorbei. Läuft keiner, verpufft der Joker." },
  cloak:  { team: "hunter", name: "Tarnkappe", min: 15, blocks: true, short: "{m} Min. unsichtbar fürs Radar",
            desc: "Ziehen die Gejagten in den nächsten {m} Minuten ein Radar, sehen sie bei euch nur „kein Standort“." },
  freeze: { team: "hunter", name: "Eiszeit", min: 5, blocks: true, visible: true, short: "Gejagte {m} Min. stehen bleiben",
            desc: "Die Gejagten müssen {m} Minuten dort bleiben, wo sie gerade sind – nicht weitergehen." },
  ask:    { team: "hunter", name: "Verhör", visible: true, input: "Eure Ja/Nein-Frage an die Gejagten:", short: "Eine Ja/Nein-Frage",
            desc: "Ihr stellt eine Ja/Nein-Frage, die die Gejagten ehrlich in der App beantworten müssen." },
  route:  { team: "hunter", name: "Routen-Frage", visible: true, short: "Welche Straße als Nächstes?",
            desc: "Die Gejagten müssen ehrlich sagen, welche Straße sie als Nächstes nehmen." },
};
const JK_RUNNER = Object.keys(JOKERS).filter(k => JOKERS[k].team === "runner"), JK_HUNTER = Object.keys(JOKERS).filter(k => JOKERS[k].team === "hunter");
const PING_ANSWER = 15 * MINUTE, RADAR_ANSWER = 2 * MINUTE, QUESTION_OPEN = 15 * MINUTE;
const LEGACY = { joker: "funk", border: "border", radar: "radar" };
const jkKind = e => e.type === "jk" ? e.kind : e.type === "hjoker" ? e.kind : LEGACY[e.type] || null;
const jkUses = kind => G.events.filter(e => jkKind(e) === kind);
const jkLast = kind => { const u = jkUses(kind); return u[u.length - 1] || null; };
// Dauer: Spielleitung kann sie ändern (jokerset.dur, in Minuten). Ein gezogener Joker merkt sich seine Dauer (u.ms),
// damit eine spätere Änderung laufende Joker nicht verändert.
const jkMin = k => { const d = jokerSet().dur?.[k]; return JOKERS[k]?.min ? (d > 0 ? d : JOKERS[k].min) : 0; };
const jkMs = k => jkMin(k) * MINUTE;
const uMs = u => u.ms ?? jkMs(jkKind(u));
const jt = (k, f) => JOKERS[k][f].replaceAll("{m}", jkMin(k));
const jkLeft = (kind, now = Date.now()) => Math.max(0, ...jkUses(kind).map(u => u.at + uMs(u) - now));
function jokerSet() {
  const e = G.events.find(x => x.id === "jokerset");
  if (e) return { runner: e.runner || {}, hunter: e.hunter || {}, dur: e.dur || {}, until: e.until || {} };
  return { runner: { funk: G.game?.jokers ?? 1, border: 1, radar: 1 }, hunter: { ping: 1, peek: 1, hot: 1 }, dur: {}, until: {} };
}
const jkTotal = kind => jokerSet()[JOKERS[kind].team][kind] || 0;
const jkRemaining = kind => Math.max(0, jkTotal(kind) - jkUses(kind).length);
// Joker, die „auf die nächste Meldung“ wirken: gezogen, aber seitdem noch keine Meldung
const revealsAfter = t => G.events.filter(e => e.type === "reveal" && e.at > t);
const pendingNext = kind => { const u = jkLast(kind); return !!u && !revealsAfter(u.at).length; };
// Sofortortung wartet auf ihre Extra-Meldung
const pingAnswered = u => G.events.some(e => e.type === "reveal" && e.ping && (e.pingRef === u.id || (!e.pingRef && e.id === "pingrev")));
const pingOpen = (now = Date.now()) => jkUses("ping").find(u => now < u.at + PING_ANSWER && !pingAnswered(u)) || null;
// Grenzgänger, ggf. vom Störsender beendet
function borderEnd(u) { const jam = jkUses("jam").find(j => j.at >= u.at && j.at < u.at + uMs(u)); return jam ? jam.at : u.at + uMs(u); }
const borderLeft = (now = Date.now()) => Math.max(0, ...jkUses("border").map(u => borderEnd(u) - now));
const borderJammed = (now = Date.now()) => jkUses("border").find(u => borderEnd(u) < u.at + uMs(u) && now - borderEnd(u) < 5 * MINUTE) || null;
// Spurenleser: gilt für die nächsten 3 Meldungen
const trackLeft = () => { const u = jkLast("track"); return u ? Math.max(0, 3 - revealsAfter(u.at).length) : 0; };
// Fragen (Verhör / Routen-Frage) und Antworten
const answerOf = u => G.events.find(e => e.type === "jkans" && e.ref === u.id) || null;
const openQuestions = (now = Date.now()) => [...jkUses("ask"), ...jkUses("route")].filter(u => !answerOf(u) && now - u.at < QUESTION_OPEN);
/* Pro Team läuft immer nur ein Joker gleichzeitig. Liefert den laufenden Joker des Teams oder null. */
function activeJoker(team, now = Date.now()) {
  if (team === "hunter") { const pe = pingOpen(now); if (pe) return { kind: "ping", name: "Sofortortung", left: pe.at + PING_ANSWER - now }; }
  for (const k of team === "runner" ? JK_RUNNER : JK_HUNTER) {
    if (!JOKERS[k].blocks) continue;
    const left = k === "border" ? borderLeft(now) : jkLeft(k, now);
    if (left > 0) return { kind: k, name: JOKERS[k].name, left };
  }
  return null;
}
/* Zeitfenster: Die Spielleitung kann einen Joker auf „bis X Minuten nach Spielstart“ begrenzen (jokerset.until).
   Beide Teams sehen die Frist am Knopf und in den Regeln. */
const jkUntil = k => +(jokerSet().until?.[k]) || 0;
const jkDeadline = k => { const m = jkUntil(k); return m && G.game?.startedAt ? G.game.startedAt + m * MINUTE : null; };
const jkExpired = (k, now = Date.now()) => { const d = jkDeadline(k); return !!d && now > d; };
const untilText = k => { const m = jkUntil(k); if (!m) return ""; const d = jkDeadline(k);
  return d ? `einsetzbar bis ${clock(d)} Uhr` : `einsetzbar bis ${m} Min. nach Spielstart`; };
async function setJokerUntil(kind, minutes) {
  const set = jokerSet(), m = Math.max(0, Math.min(24 * 60, Math.round(+minutes || 0)));
  if (m === jkUntil(kind)) return;
  const until = { ...set.until }; if (m) until[kind] = m; else delete until[kind];
  try {
    await setEvent("jokerset", { type: "jokerset", runner: set.runner, hunter: set.hunter, dur: set.dur, until });
    if (G.game.status === "running") await addEvent({ type: "jkgive", team: JOKERS[kind].team, kind, delta: 0, until: m || -1 });
  } catch (x) { console.error(x); }
}
function canDraw(kind, now = Date.now()) {
  const d = JOKERS[kind], ph = phase(now);
  return G.game?.status === "running" && jkRemaining(kind) > 0 && !jkExpired(kind, now) && !activeJoker(d.team, now) && (d.team === "runner" || !!ph?.hunting);
}
const jkArmed = {};
async function drawJoker(kind, btn) {
  if (!canDraw(kind)) return;
  const d = JOKERS[kind];
  if (!jkArmed[kind]) { jkArmed[kind] = true; setTimeout(() => { jkArmed[kind] = false; update(); }, 4000); update(); return; }
  jkArmed[kind] = false; if (btn) btn.disabled = true;
  const extra = {};
  if (d.input) { const t = window.prompt(d.input); if (!t || !t.trim()) { update(); return; } extra.text = t.trim().slice(0, 120); }
  if (d.min) extra.ms = jkMs(kind);
  if (kind === "radar") extra.hunters = G.players.filter(p => p.role === "hunter").map(p => ({ id: p.id, nick: p.nick, ...(p.pos ? { lat: p.pos.lat, lng: p.pos.lng, acc: p.pos.acc, t: p.pos.t } : {}) }));
  try {
    if (kind === "funk") { const ph = phase(); const slot = ph.due ? ph.slot : ph.slot + 1; await setEvent("r" + slot, { type: "jk", kind, team: d.team, slot }); }
    else await addEvent({ type: "jk", kind, team: d.team, ...extra });
    buzz(200);
  } catch (x) { console.error(x); }
  update();
}
// Joker-Knöpfe eines Teams (nur die, die die Spielleitung vergeben hat)
function renderJokerButtons(team) {
  const el = $(team === "runner" ? "#r-jokers" : "#h-jokers"); if (!el) return;
  const now = Date.now(), set = jokerSet()[team], aj = activeJoker(team, now), ph = phase(now);
  const kinds = (team === "runner" ? JK_RUNNER : JK_HUNTER).filter(k => (set[k] || 0) > 0 || jkUses(k).length);
  const sig = kinds.map(k => k + jkRemaining(k) + (jkArmed[k] ? "a" : "") + (canDraw(k, now) ? "c" : "") + (jkExpired(k, now) ? "x" : "") + untilText(k)).join() + (aj ? aj.kind + Math.ceil(aj.left / 1000) : "") + !!ph?.hunting;
  if (sig === el.dataset.sig) return; el.dataset.sig = sig; // Merker am Element: nach einem Neuaufbau wird neu gezeichnet
  el.replaceChildren(...[...(kinds.length ? kinds.map(k => {
    const d = JOKERS[k], left = jkRemaining(k), running = aj?.kind === k;
    return h("div", { class: "jk" },
      h("button", { type: "button", class: "ghost", id: "jk-" + k, disabled: !canDraw(k, now), onclick: e => drawJoker(k, e.currentTarget) },
        jkArmed[k] ? "Sicher? Nochmal tippen" : running ? `${d.name} läuft · ${dur(aj.left)}` : jkExpired(k, now) && left ? `${d.name} – abgelaufen` : `${d.name} (${left} übrig)`),
      h("span", { class: "note" }, jt(k, "short"), untilText(k) ? h("b", { class: "jk-until" + (jkExpired(k, now) ? " over" : "") }, " · " + (jkExpired(k, now) ? untilText(k).replace("einsetzbar bis", "war einsetzbar bis") : untilText(k))) : null));
  }) : [h("p", { class: "note" }, "Ihr habt gerade keine Joker. Die Spielleitung kann euch welche geben.")]),
    aj ? h("p", { class: "note" }, `${aj.name} läuft noch ${dur(aj.left)} – erst danach kann der nächste Joker gezogen werden.`) : null,
    team === "hunter" && !ph?.hunting ? h("p", { class: "note" }, "Eure Joker gehen erst nach dem Vorsprung.") : null].filter(Boolean));
}
// Meldung mit Jokern verändern: Tarnung, Spurenleser, Nebel
async function withJokers(ev) {
  if (pendingNext("camo")) { ev.mode = ""; ev.dir = ""; ev.note = ""; ev.camo = true; }
  else if (trackLeft() > 0) { ev.dir = ev.dir || LS.get("fahndung.tdir", ""); ev.track = true; }
  if (pendingNext("fog") && ev.lat != null) {
    const a = Math.random() * 2 * Math.PI, r = 0.3 + Math.random() * 0.9; // 0,3–1,2 km daneben, Kreis 1,5 km
    ev.tlat = ev.lat; ev.tlng = ev.lng;
    ev.lat += r * Math.cos(a) / 111.32; ev.lng += r * Math.sin(a) / (111.32 * Math.cos(ev.lat * Math.PI / 180));
    ev.acc = 1500; ev.fog = true; ev.place = await placeName({ lat: ev.tlat, lng: ev.tlng }, true);
  }
  return ev;
}
// Radar
const radarUse = () => jkLast("radar");
const radarLeft = (now = Date.now()) => jkLeft("radar", now);
const cloakAt = t => jkUses("cloak").some(u => u.at <= t && t < u.at + uMs(u));
function radarHunters() {
  const r = radarUse(); if (!r) return [];
  const hidden = cloakAt(r.at);
  const ids = new Set([...(r.hunters || []).map(x => x.id), ...G.players.filter(p => p.role === "hunter").map(p => p.id)]);
  return [...ids].map(id => {
    const ans = G.events.find(e => e.type === "radarpos" && e.by === id && (e.ref ? e.ref === r.id : true) && e.at >= r.at && e.at <= r.at + RADAR_ANSWER);
    const old = (r.hunters || []).find(x => x.id === id);
    const pos = hidden ? null : ans ? { lat: ans.lat, lng: ans.lng, acc: ans.acc, t: ans.at } : old?.lat != null ? old : null;
    return { id, nick: nickOf(id) !== "Jemand" ? nickOf(id) : old?.nick || "Jäger", pos };
  });
}
const radarAnswered = new Set();
function radarAnswer() { // läuft auf den Jäger-Handys
  const r = radarUse();
  if (!r || radarAnswered.has(r.id) || Date.now() > r.at + RADAR_ANSWER || !GPS.fresh() || cloakAt(r.at)) return;
  const id = `radarpos_${r.id}_${myId}`;
  radarAnswered.add(r.id);
  if (G.events.some(e => e.id === id)) return;
  setEvent(id, { type: "radarpos", ref: r.id, lat: GPS.fix.lat, lng: GPS.fix.lng, acc: GPS.fix.acc }).catch(x => { console.error(x); radarAnswered.delete(r.id); });
}
// Sofortortung (läuft auf den Handys der Gejagten)
const pingTried = new Set();
async function pingAnswer() {
  const u = pingOpen();
  if (!u || pingTried.has(u.id) || !GPS.fresh()) return;
  pingTried.add(u.id); const fix = { ...GPS.fix };
  try {
    const ev = await withJokers({ type: "reveal", slot: null, ping: true, pingRef: u.id, place: await placeName(fix), lat: fix.lat, lng: fix.lng, acc: fix.acc, mode: $("#r-mode")?.value || LS.get("fahndung.mode", ""), dir: "", note: "", auto: true });
    if (pingAnswered(u)) return;
    await setEvent("pingrev_" + u.id, ev);
  } catch (x) { console.error(x); pingTried.delete(u.id); }
}
// Antwort auf Verhör / Routen-Frage
async function answerQuestion(u, text) {
  if (!text) return;
  try { await setEvent("ans_" + u.id, { type: "jkans", ref: u.id, kind: u.kind, q: u.text || "", text: text.slice(0, 120) }); } catch (x) { console.error(x); }
}
function renderQuestions() { // im Panel der Gejagten, nur neu zeichnen, wenn sich etwas ändert (Eingaben behalten den Fokus)
  const el = $("#r-questions"); if (!el) return;
  const qs = openQuestions(), sig = qs.map(u => u.id).join();
  if (sig === el.dataset.sig) return; el.dataset.sig = sig;
  if (qs.length) buzz([200, 100, 200]);
  el.replaceChildren(...qs.map(u => u.kind === "ask"
    ? h("div", { class: "panel hunter" }, h("h3", null, "Verhör"), h("p", null, `„${u.text}“ – antwortet ehrlich:`),
        h("div", { class: "btns" }, h("button", { class: "hunt", onclick: () => answerQuestion(u, "Ja") }, "Ja"), h("button", { class: "ghost", onclick: () => answerQuestion(u, "Nein") }, "Nein")))
    : h("form", { class: "panel hunter", onsubmit: e => { e.preventDefault(); answerQuestion(u, e.target.elements.a.value.trim()); } },
        h("h3", null, "Routen-Frage"), h("label", { class: "f" }, "Welche Straße nehmt ihr als Nächstes? (ehrlich)", h("input", { name: "a", maxlength: "120", placeholder: "z. B. K7 Richtung Wahrenholz" })),
        h("div", { class: "btns" }, h("button", { type: "submit", class: "hunt" }, "Antwort senden")))));
}
// Spielleitung: Joker festlegen / vergeben
async function setJokerCount(kind, delta) {
  const d = JOKERS[kind], set = jokerSet(), cur = set[d.team][kind] || 0;
  const next = Math.max(jkUses(kind).length, Math.min(20, cur + delta)); if (next === cur) return;
  const ns = { runner: { ...set.runner }, hunter: { ...set.hunter }, dur: { ...set.dur }, until: { ...set.until } }; ns[d.team][kind] = next;
  try {
    await setEvent("jokerset", { type: "jokerset", ...ns });
    if (G.game.status === "running") await addEvent({ type: "jkgive", team: d.team, kind, delta: next - cur });
  } catch (x) { console.error(x); }
}
async function setJokerDur(kind, minutes) {
  const d = JOKERS[kind], set = jokerSet(), m = Math.max(1, Math.min(180, Math.round(+minutes || d.min)));
  if (m === jkMin(kind)) return;
  try {
    await setEvent("jokerset", { type: "jokerset", runner: set.runner, hunter: set.hunter, dur: { ...set.dur, [kind]: m }, until: set.until });
    if (G.game.status === "running") await addEvent({ type: "jkgive", team: d.team, kind, delta: 0, min: m });
  } catch (x) { console.error(x); }
}
function jokerEditor() {
  const col = (team, kinds) => h("div", { class: "jk-col " + team },
    h("p", { class: "label" }, team === "runner" ? "Joker der Gejagten" : "Joker der Jäger"),
    ...kinds.map(k => h("div", { class: "jk-row" },
      h("div", { class: "jk-name" }, h("b", null, JOKERS[k].name), h("span", { class: "note" }, jt(k, "short")),
        JOKERS[k].min ? h("label", { class: "jk-dur" }, "Dauer ",
          h("input", { type: "number", min: "1", max: "180", step: "1", inputmode: "numeric", id: "jkd-" + k, value: jkMin(k), "aria-label": JOKERS[k].name + " Dauer in Minuten",
            onchange: e => setJokerDur(k, e.target.value) }), " Min.") : null,
        h("label", { class: "jk-dur" }, "nur bis ",
          h("input", { type: "number", min: "0", max: "1440", step: "5", inputmode: "numeric", id: "jku-" + k, value: jkUntil(k) || "", placeholder: "–", "aria-label": JOKERS[k].name + " einsetzbar bis Minute",
            onchange: e => setJokerUntil(k, e.target.value) }), " Min. nach Start", h("span", { class: "jk-untilclock", id: "jkuc-" + k }))),
      h("button", { type: "button", class: "ghost small", "aria-label": JOKERS[k].name + " weniger", onclick: () => setJokerCount(k, -1) }, "−"),
      h("span", { class: "jk-count", id: "jkc-" + k }, "0"),
      h("button", { type: "button", class: "ghost small", "aria-label": JOKERS[k].name + " mehr", onclick: () => setJokerCount(k, +1) }, "+"))));
  return h("div", null, h("h3", null, "Joker"),
    h("p", { class: "note" }, "Lege fest, wie oft jedes Team welchen Joker ziehen darf, wie lange er dauert und bis wann er einsetzbar ist („nur bis 60 Min. nach Start“ = nur in der ersten Stunde, leer = ohne Grenze). Auch während des Spiels kannst du Joker dazugeben oder die Dauer ändern – das Team bekommt eine Nachricht, das andere Team merkt nichts. Eine neue Dauer gilt für Joker, die danach gezogen werden."),
    h("div", { class: "jk-cols" }, col("runner", JK_RUNNER), col("hunter", JK_HUNTER)));
}
function updateJokerEditor() {
  for (const k of Object.keys(JOKERS)) { const c = $("#jkc-" + k); if (!c) continue;
    const used = jkUses(k).length, tot = jkTotal(k), left = k === "border" ? borderLeft() : JOKERS[k].min ? jkLeft(k) : 0;
    c.textContent = G.game.status === "running" ? `${used}/${tot}` + (left ? ` · läuft ${dur(left)}` : "") : String(tot);
    c.title = G.game.status === "running" ? `${used} von ${tot} gezogen` : "";
    const uc = $("#jkuc-" + k); if (uc) uc.textContent = jkDeadline(k) ? ` (${clock(jkDeadline(k))} Uhr${jkExpired(k) ? ", abgelaufen" : ""})` : ""; }
}

/* ---------- Live-Aktualisierung ---------- */
function update() {
  renderGps();
  if (isLead() && G.game) return updateLead();
  const g = G.game, p = me(); if (!g || !p) return;
  if (G.built && G.built !== viewKey()) return render();
  if (G.tab) updateBadges(p.role);
  const role = p.role;
  const roster = $("#roster");
  if (roster) roster.replaceChildren(...[...G.players].sort((a, b) => (a.role > b.role ? -1 : 1)).map(x =>
    h("li", null, h("span", { class: "tag " + x.role }, x.role === "runner" ? "Gejagt" : "Jäger"), x.nick,
      x.id === myId ? h("span", { class: "you" }, "(du)") : null, x.id === g.host ? h("span", { class: "you" }, "· Spielleitung") : null)));
  const lh = $("#lobby-hint");
  if (lh) { const r = G.players.filter(x => x.role === "runner").length, hu = G.players.length - r;
    lh.textContent = !r ? "Noch niemand ist gejagt. Mindestens eine Person braucht die Rolle „Gejagt“." : !hu ? "Noch keine Jäger dabei." : `${r} gejagt, ${hu} Jäger. Bereit.`;
    const sb = $("#start"); if (sb) sb.disabled = !r || !hu; }
  renderFeed(role);
  if (g.status !== "running") { drawMap(role); return; }
  const ph = phase(), now = Date.now();
  if (now >= ph.end && !g.claim && (g.host === myId || now > ph.end + 30000)) endGame();
  if (role === "runner") { goalCheck(); maybeAutoReveal(ph); pingAnswer(); liveTick(); } else radarAnswer();
  const lives = livesFor(role);
  if (role === "hunter") { const sig = lives.filter(x => whyOf(x) === "out").map(x => x.id).join(); if (sig && sig !== G.liveSig) buzz([400, 150, 400, 150, 400]); G.liveSig = sig; }

  const board = $("#board");
  if (board) {
    const last = lastReveal();
    const kids = [h("div", { class: "row" },
      h("div", null, h("div", { class: "cap" }, ph.hunting ? "Nächste Meldung in" : "Vorsprung endet in"), flaps(dur(ph.next - now), "big")),
      h("div", null, h("div", { class: "cap" }, "Spielende in"), flaps(dur(ph.end - now), "mid")))];
    const ownJk = ph.cur?.joker && JOKERS[ph.cur.joker].team === role;
    if (ph.cur) kids.push(h("div", { class: "meta" }, `Takt: alle ${ph.cur.minutes} Min.` +
      (ownJk ? ` · ${JOKERS[ph.cur.joker].name}` : ph.cur.minutes <= Math.min(MIN_IV, g.intervalMin) ? " (schnellster Takt)" : ph.cur.reason === "goal" ? " · schneller wegen Zielnähe" : ph.cur.minutes < g.intervalMin ? " · schneller wegen Spielzeit" : "")));
    if (last) {
      const meta = [last.fog ? "nur ungefähr (±1,5 km)" : null, last.camo ? "Fortbewegung und Richtung verborgen" : null, last.mode, last.dir, last.note, last.acc && !last.fog ? `±${last.acc} m` : null, last.auto ? "GPS automatisch" : "von Hand"].filter(Boolean).join(" · ");
      const dist = role === "hunter" && last.lat != null && GPS.fresh() ? km(GPS.fix, last) : null;
      kids.push(h("div", null,
        h("div", { class: "cap" }, `Zuletzt gesehen · ${clock(last.at)} Uhr · ${ago(last.at)}`),
        h("div", { class: "where" }, last.place || fmtCoord(last)),
        dist != null ? h("div", { class: "dist" }, `${fmtKm(dist)} Luftlinie von dir`) : null,
        h("div", { class: "meta" }, meta, last.lat != null ? [" · ", h("a", { href: `https://www.google.com/maps/search/?api=1&query=${last.lat},${last.lng}`, target: "_blank", rel: "noopener" }, "In Maps öffnen")] : null)));
    } else kids.push(h("div", null, h("div", { class: "cap" }, "Zuletzt gesehen"), h("div", { class: "where" }, ph.hunting ? "Noch keine Meldung" : "Unbekannt")));
    const ann = [...G.events].reverse().find(e => e.type === "announce" && (e.to === "all" || e.to === role));
    if (ann && now - ann.at < 10 * 60000) kids.push(h("div", { class: "live-box" }, h("div", { class: "cap" }, `📢 Spielleitung · ${clock(ann.at)} Uhr`), h("div", { class: "meta" }, ann.text)));
    const gift = [...G.events].reverse().find(e => e.type === "jkgive" && e.delta > 0 && e.team === role);
    if (gift && now - gift.at < 60000) kids.push(h("div", { class: "live-box" }, h("div", { class: "alert gift" }, `🎁 Neuer Joker von der Spielleitung: ${JOKERS[gift.kind]?.name || gift.kind}` + (gift.delta > 1 ? ` (+${gift.delta})` : "")),
      h("div", { class: "meta" }, "Steht unten bei euren Jokern bereit.")));
    kids.push(...jokerBoard(role, now));
    const rl = radarLeft(now);
    if (rl > 0 && role === "runner") {
      const me_ = GPS.fresh() ? GPS.fix : lastReveal()?.lat != null ? lastReveal() : null;
      kids.push(h("div", { class: "live-box" },
        h("div", { class: "cap" }, `Radar · Jäger-Standorte · noch ${dur(rl)} sichtbar`),
        ...radarHunters().map(x => h("div", { class: "meta" }, `${x.nick}: `, !x.pos ? "kein Standort" :
          [me_ ? `${fmtKm(km(me_, x.pos))} Richtung ${compass(me_, x.pos)}` : fmtCoord(x.pos), ` · Stand ${clock(x.pos.t)} Uhr`]))));
    }
    const bl = borderLeft(now);
    if (bl > 0 && role === "runner") kids.push(h("div", { class: "live-box" },
      h("div", { class: "alert" }, `GRENZGÄNGER aktiv: noch ${dur(bl)} – so lange sehen euch die Jäger nicht live.`),
      h("div", { class: "meta" }, "Die Jäger sehen nur „Joker gezogen“, nicht welcher. Seid ihr danach noch draußen, startet der Live-Ping sofort wieder.")));
    if (role === "hunter") {
      if (pingOpen(now)) kids.push(h("div", { class: "meta" }, "Sofortortung: warte auf den Standort der Gejagten … (ihre App muss offen sein)"));
      // Heiß-Kalt nutzt jeden Live-Standort (auch wenn gleichzeitig Live-Blick läuft oder das Team draußen ist).
      const anyLive = liveRunners(), posLive = anyLive.filter(x => whyOf(x) !== "hot");
      if (jkLeft("peek", now) && !posLive.length) kids.push(h("div", { class: "meta" }, `Live-Blick läuft noch ${dur(jkLeft("peek", now))} – warte auf Signal der Gejagten …`));
      if (jkLeft("hot", now) && !anyLive.length) kids.push(h("div", { class: "meta" }, `Heiß-Kalt läuft noch ${dur(jkLeft("hot", now))} – warte auf Signal der Gejagten …`));
      for (const x of jkLeft("hot", now) ? anyLive : []) {
        const d = GPS.fresh() ? km(GPS.fix, x.live) : null, prev = G.hotPrev?.[x.id];
        if (d != null && (!prev || prev.t !== x.live.t)) G.hotPrev = { ...G.hotPrev, [x.id]: { t: x.live.t, d, last: prev?.d } };
        const ref = G.hotPrev?.[x.id], diff = ref?.last != null ? ref.d - ref.last : null;
        const trend = diff == null ? "" : diff < -0.03 ? "wärmer 🔥" : diff > 0.03 ? "kälter ❄" : "gleich";
        kids.push(h("div", { class: "live-box" },
          h("div", { class: "cap" }, `Heiß-Kalt · ${x.nick} · noch ${dur(jkLeft("hot", now))}`),
          d == null ? h("div", { class: "meta" }, "Schalte dein GPS ein, um den Abstand zu sehen.")
            : h("div", { class: "where" }, fmtKm(d), trend ? h("span", { class: "dist" }, "  " + trend) : null),
          now - x.live.t > LIVE_STALE ? h("div", { class: "meta" }, `⚠ letztes Signal ${ago(x.live.t)}`) : null));
      }
    }
    for (const x of lives) {
      const lv = x.live, stale = now - lv.t > LIVE_STALE;
      const dist = role === "hunter" && GPS.fresh() ? km(GPS.fix, lv) : null;
      if (whyOf(x) === "peek") { kids.push(h("div", { class: "live-box" },
        h("div", { class: "alert" }, `LIVE-BLICK: ${x.nick} – noch ${dur(jkLeft("peek", now))} live`),
        h("div", { class: "meta" }, stale ? `⚠ letztes Signal ${ago(lv.t)}` : `aktualisiert ${ago(lv.t)}`,
          dist != null ? ` · ${fmtKm(dist)} Luftlinie von dir` : null,
          [" · ", h("a", { href: `https://www.google.com/maps/search/?api=1&query=${lv.lat},${lv.lng}`, target: "_blank", rel: "noopener" }, "In Maps öffnen")]))); continue; }
      kids.push(h("div", { class: "live-box" },
        h("div", { class: "alert" }, role === "hunter"
          ? `LIVE: ${x.nick} ist AUSSERHALB des Spielfelds – Standort live, bis das Team zurück ist`
          : "LIVE: Ihr seid außerhalb des Spielfelds. Die Jäger sehen euch live, bis ihr wieder drin seid."),
        h("div", { class: "meta" }, `Seit ${dur(now - lv.since)} draußen · ${fmtKm(kmToEdge(lv))} bis zur Grenze`,
          stale ? ` · ⚠ letztes Signal ${ago(lv.t)}` : ` · aktualisiert ${ago(lv.t)}`,
          dist != null ? ` · ${fmtKm(dist)} Luftlinie von dir` : null,
          role === "hunter" ? [" · ", h("a", { href: `https://www.google.com/maps/search/?api=1&query=${lv.lat},${lv.lng}`, target: "_blank", rel: "noopener" }, "In Maps öffnen")] : null)));
    }
    if (last?.lat != null && !last.fog && !inField(last)) kids.push(h("div", { class: "alert" }, "Letzte Meldung liegt AUSSERHALB des Spielfelds!"));
    if (role === "runner" && GPS.fresh() && FIELD.loaded) {
      const here = GPS.fix, out = !inField(here), gl = goalLine();
      if (out && !me()?.live && !bl) kids.push(h("div", { class: "alert" }, "Achtung: Ihr seid gerade AUSSERHALB des Spielfelds!"));
      else if (kmToEdge(here) < 0.3) kids.push(h("div", { class: "meta" }, `Nur noch ${fmtKm(kmToEdge(here))} bis zur Spielfeldgrenze.`));
      if (gl) kids.push(h("div", { class: "dist" }, `${fmtKm(kmToLine(here, gl.pts))} bis zum Ziel (${gl.name.replace(/^ziel:?\s*/i, "")})`));
    }
    if (ph.late) kids.push(h("div", { class: "alert" }, `Meldung überfällig seit ${dur(now - ph.slotStart - ph.grace)}`));
    else if (ph.due) kids.push(h("div", { class: "alert" }, role === "runner" ? (GPS.fresh() ? "Sende Standort …" : "Meldung fällig – GPS einschalten oder von Hand melden!") : "Meldung fällig – gleich wissen wir mehr."));
    board.replaceChildren(...kids);
  }
  const claimBox = $("#claim");
  if (claimBox) {
    const c = g.claim;
    if (!c) claimBox.replaceChildren();
    else if (role === "runner") { if (!claimBox.dataset.shown) buzz([300, 100, 300]); claimBox.dataset.shown = "1";
      claimBox.replaceChildren(h("div", { class: "panel hunter" },
        h("h3", null, `${nickOf(c.by)} meldet: Gefasst!`), h("p", null, "Stimmt das? Hat euch jemand berührt?"),
        h("div", { class: "btns" }, h("button", { class: "hunt", onclick: confirmCatch }, "Ja, wir sind gefasst"), h("button", { class: "ghost", onclick: rejectCatch }, "Nein, stimmt nicht")))); }
    else claimBox.replaceChildren(h("p", { class: "banner" }, `${nickOf(c.by)} hat „Gefasst!“ gemeldet. Warte auf Bestätigung des gejagten Teams …`));
    if (!c) delete claimBox.dataset.shown;
  }
  const rh = $("#r-hint");
  if (rh) {
    const gpsNote = GPS.watch == null ? " GPS ist aus – schalte es ein, dann meldet die App automatisch." : "";
    rh.textContent = (!ph.hunting ? `Euer Vorsprung läuft. Die erste Meldung geht um ${clock(ph.first)} Uhr automatisch raus.`
      : ph.due ? `Meldung fällig seit ${clock(ph.slotStart)} Uhr.`
      : `Meldung für diesen Takt ist raus. Nächste automatisch um ${clock(ph.next)} Uhr.`) + gpsNote;
    renderJokerButtons("runner"); renderQuestions();
    const tr = $("#r-track"); if (tr) tr.hidden = !(trackLeft() > 0 && !pendingNext("camo"));
  }
  const hh = $("#h-hint");
  if (hh) { hh.textContent = ph.hunting ? `Die Jagd läuft. Nächste Meldung um ${clock(ph.next)} Uhr.` : `Ihr dürft um ${clock(ph.first)} Uhr losfahren.`;
    const cb = $("#h-catch"); if (cb) cb.disabled = !!g.claim || !ph.hunting;
    renderJokerButtons("hunter"); }
  drawMap(role); updateMapInfo();
}
function jokerBoard(role, now) {
  const out = [], until = u => clock(u.at + uMs(u));
  const box = (cls, cap, txt) => h("div", { class: "live-box" }, h("div", { class: cls }, cap), txt ? h("div", { class: "meta" }, txt) : null);
  const run = k => jkUses(k).filter(u => now < u.at + uMs(u));
  for (const u of run("stop")) out.push(role === "hunter" ? box("alert", `STOPP! Ihr müsst noch ${dur(u.at + uMs(u) - now)} stehen bleiben`, "Nicht ruckartig bremsen! Im Auto: ruhig bis zur nächsten sicheren Haltemöglichkeit (Parkplatz, Haltebucht, Einfahrt) fahren und dort anhalten. Dann nicht fahren, nicht laufen.")
    : box("meta", `Stopp!: Die Jäger stehen noch ${dur(u.at + uMs(u) - now)}.`));
  for (const u of run("bike")) out.push(role === "runner" ? box("alert gift", `FAHRRAD ERLAUBT: noch ${dur(u.at + uMs(u) - now)}`, "Danach geht es wieder zu Fuß weiter.")
    : box("meta", `Fahrrad-Joker: Die Gejagten dürfen noch ${dur(u.at + uMs(u) - now)} Fahrrad fahren.`));
  for (const u of run("car")) out.push(role === "hunter" ? box("alert", `AUTO EINGEFROREN! Noch ${dur(u.at + uMs(u) - now)}`, "Nicht ruckartig bremsen! Ruhig bis zur nächsten sicheren Haltemöglichkeit (Parkplatz, Haltebucht, Einfahrt) fahren, dort anhalten und das Auto stehen lassen – weiter nur mit Fahrrad oder zu Fuß.")
    : box("meta", `Auto einfrieren: Die Jäger dürfen noch ${dur(u.at + uMs(u) - now)} nicht Auto fahren.`));
  for (const u of run("freeze")) out.push(role === "runner" ? box("alert", `EISZEIT! Ihr müsst noch ${dur(u.at + uMs(u) - now)} stehen bleiben`, "Nicht weitergehen – bleibt, wo ihr seid.")
    : box("meta", `Eiszeit: Die Gejagten stehen noch ${dur(u.at + uMs(u) - now)}.`));
  if (role !== "hunter" && trackLeft() > 0) out.push(box(role === "runner" ? "alert" : "meta", `Spurenleser: noch ${trackLeft()} Meldung(en) mit Fortbewegung und Richtung`,
    role === "runner" ? "Tragt unten eure Richtung ein und haltet „Womit seid ihr unterwegs?“ aktuell." : ""));
  if (role !== "runner" && trackLeft() > 0) out.push(box("meta", `Spurenleser: Die nächsten ${trackLeft()} Meldung(en) kommen mit Fortbewegung und Richtung.`));
  if (role !== "hunter") {
    if (pendingNext("fog")) out.push(box("meta", "Nebel: Eure nächste Meldung zeigt nur ungefähr, wo ihr seid."));
    if (pendingNext("camo")) out.push(box("meta", "Tarnung: Bei eurer nächsten Meldung bleiben Fortbewegung und Richtung verborgen."));
    const jam = borderJammed(now); if (jam && role === "runner") out.push(box("alert", "Euer Grenzgänger wurde von den Jägern gestört und ist vorbei."));
  }
  if (role !== "runner") {
    for (const k of ["turbo", "cloak"]) for (const u of run(k)) out.push(box("meta", `${JOKERS[k].name} läuft bis ${until(u)} Uhr.`));
    for (const u of [...jkUses("ask"), ...jkUses("route")].filter(u => now - u.at < QUESTION_OPEN + 10 * MINUTE)) {
      const a = answerOf(u);
      out.push(box("meta", `${JOKERS[jkKind(u)].name}: ${u.kind === "route" ? "Welche Straße als Nächstes?" : `„${u.text}“`}`, a ? `Antwort: ${a.text}` : "Warte auf Antwort …"));
    }
  }
  return out;
}
let ending = false;
async function endGame() { if (ending) return; ending = true; try { await db.doc("games/" + G.code).update({ status: "escaped", endedAt: Date.now() }); await addEvent({ type: "escaped" }); } catch { ending = false; } }
async function confirmCatch(e) { const btn = e.currentTarget; btn.disabled = true; const c = G.game.claim;
  try { await db.doc("games/" + G.code).update({ status: "caught", caughtBy: c.by, caughtAt: c.at, claim: null }); await addEvent({ type: "caught", target: c.by }); } catch { btn.disabled = false; } }
async function rejectCatch(e) { const btn = e.currentTarget; btn.disabled = true;
  try { await db.doc("games/" + G.code).update({ claim: null }); await addEvent({ type: "rejected" }); } catch { btn.disabled = false; } }

// Protokollzeile zu einem gezogenen Joker: eigenes Team + Spielleitung im Klartext, das andere Team nur „Joker gezogen.“
// (außer bei Jokern, an die es sich halten muss).
function jokerLine(e, kind, role, who) {
  const d = JOKERS[kind]; if (!d) return ["sys", "Joker", "Joker gezogen."];
  const own = role === d.team || role === "lead", until = d.min ? clock(e.at + uMs(e)) : "";
  if (!own && !d.visible) return ["sys", "Joker", "Joker gezogen."];
  const txt = {
    funk: "Eine Meldung fällt aus.", border: `${Math.round(uMs(e) / MINUTE)} Min. kein Live-Standort außerhalb des Spielfelds (bis ${until} Uhr).`,
    radar: `Standorte der Jäger ${Math.round(uMs(e) / MINUTE)} Min. auf der Karte der Gejagten (bis ${until} Uhr).`, fog: "Die nächste Meldung zeigt nur ungefähr, wo die Gejagten sind.",
    breath: "Der laufende Meldetakt dauert doppelt so lange.", camo: "Die nächste Meldung kommt ohne Fortbewegung und Richtung.",
    stop: own ? `Die Jäger müssen bis ${until} Uhr stehen bleiben.` : `STOPP! Ihr müsst bis ${until} Uhr stehen bleiben. Im Auto nicht ruckartig bremsen – nächste sichere Haltemöglichkeit nehmen.`,
    bike: own ? `Die Gejagten dürfen bis ${until} Uhr Fahrrad fahren.` : `Die Gejagten dürfen bis ${until} Uhr Fahrrad fahren.`,
    car: own ? `Die Jäger dürfen bis ${until} Uhr nicht Auto fahren.` : `AUTO EINGEFROREN! Ihr dürft bis ${until} Uhr nicht Auto fahren – nur Fahrrad oder zu Fuß. Nicht ruckartig bremsen – nächste sichere Haltemöglichkeit nehmen.`,
    ping: "Die Gejagten melden sich sofort.", peek: `Live-Standort der Gejagten bis ${until} Uhr.`, hot: `Abstand zu den Gejagten bis ${until} Uhr.`,
    turbo: `Halber Meldetakt bis ${until} Uhr.`, jam: "Ein laufender Grenzgänger der Gejagten ist sofort vorbei (falls einer läuft).", cloak: `Unsichtbar fürs Radar bis ${until} Uhr.`,
    track: own ? "Die nächsten 3 Meldungen kommen mit Fortbewegung und Richtung." : "Bei euren nächsten 3 Meldungen müsst ihr Fortbewegung und Richtung angeben.",
    freeze: own ? `Die Gejagten müssen bis ${until} Uhr stehen bleiben.` : `EISZEIT! Ihr müsst bis ${until} Uhr stehen bleiben – nicht weitergehen.`,
    ask: own ? `„${e.text}“` : `„${e.text}“ – antwortet mit Ja oder Nein.`, route: own ? "Welche Straße nehmen die Gejagten als Nächstes?" : "Welche Straße nehmt ihr als Nächstes? Antwortet ehrlich.",
  }[kind] || "";
  return [own ? "sys" : "claim", d.name, (own ? `${who}: ` : "") + txt + (own && role !== "lead" && !d.visible ? " Das andere Team sieht nur „Joker gezogen.“" : "")];
}
let feedSig = "";
function renderFeed(role) {
  const feed = $("#feed"); if (!feed) return;
  const vis = G.events.filter(e => !["field", "jokerset", "radarpos"].includes(e.type) && (e.type !== "msg" || e.team === role || role === "lead")
    && (e.type !== "announce" || role === "lead" || e.to === "all" || e.to === role) && (e.type !== "jkgive" || role === "lead" || e.team === role));
  const sig = role + vis.map(e => e.id + e.at).join() + G.players.length;
  if (sig === feedSig && feed.childElementCount) return; feedSig = sig;
  const line = e => {
    const who = nickOf(e.by);
    const kind = jkKind(e);
    if (kind) return jokerLine(e, kind, role, who);
    switch (e.type) {
      case "start": return ["sys", "Start", "Die Jagd hat begonnen. Vorsprung läuft."];
      case "jkgive": return ["sys", "Spielleitung", e.until ? `Joker „${JOKERS[e.kind]?.name || e.kind}“ ist ` + (e.until > 0 ? `ab jetzt nur noch bis ${clock(G.game.startedAt + e.until * MINUTE)} Uhr einsetzbar.` : "jetzt ohne Zeitgrenze einsetzbar.") + (role === "lead" ? ` (${roleName(e.team)})` : "") : e.min ? `Joker „${JOKERS[e.kind]?.name || e.kind}“ dauert ab jetzt ${e.min} Min.` + (role === "lead" ? ` (${roleName(e.team)})` : "")
        : `${e.delta > 0 ? "+" + e.delta : e.delta} Joker „${JOKERS[e.kind]?.name || e.kind}“` + (role === "lead" ? ` für die ${roleName(e.team)}` : e.delta > 0 ? " für euch." : " weniger.")];
      case "jkans": return ["claim", "Antwort", `${JOKERS[e.kind]?.name || "Frage"}: ${e.kind === "route" ? "Welche Straße als Nächstes?" : `„${e.q}“`} → ${e.text}`];
      case "reveal": return ["reveal", e.ping && role !== "runner" ? "Sofortortung" : e.auto ? "GPS-Meldung" : "Meldung", [e.fog ? "nur ungefähr (±1,5 km)" : e.place || (e.lat != null ? fmtCoord(e) : ""), e.fog ? e.place : null, e.camo ? "verborgen" : null, e.mode, e.dir, e.note, e.lat != null && !e.fog && !inField(e) ? "⚠ außerhalb des Spielfelds" : null].filter(Boolean).join(" · ")];
      case "out": return ["claim", "Spielfeld verlassen", `${who} ist außerhalb des Spielfelds. Standort ist jetzt live für alle Jäger.`];
      case "announce": return ["claim", "📢 Spielleitung", e.text + (role === "lead" ? ` (an ${e.to === "all" ? "alle" : roleName(e.to)})` : "")];
      case "in": return e.masked && (role === "runner" || role === "lead") ? ["sys", "Live aus", "Grenzgänger: Live-Standort aus. Die Jäger sehen „Zurück im Feld“."]
        : ["sys", "Zurück im Feld", `${who} ist wieder im Spielfeld. Live-Standort aus.`];
      case "claim": return ["claim", "Zugriff?", `${who} meldet: Gefasst!`];
      case "rejected": return ["sys", "Abgelehnt", "Das gejagte Team bestreitet den Zugriff. Weiter geht's."];
      case "caught": return ["caught", "Gefasst", e.lead ? "Die Spielleitung hat das Spiel beendet: Die Jäger gewinnen." : `${nickOf(e.target)} hat das Team gestellt.`];
      case "escaped": return ["reveal", e.goal ? "Ziel erreicht" : "Entkommen", e.goal ? "Die Gejagten haben das Ziel erreicht und gewinnen!" : e.lead ? "Die Spielleitung hat das Spiel beendet: Die Gejagten gewinnen." : "Zeit abgelaufen. Flucht geglückt."];
      case "msg": return ["", role === "lead" ? `[${roleName(e.team)}] ${who}` : who, e.text];
      default: return ["sys", String(e.type), ""];
    }
  };
  const items = vis.slice().reverse().map(e => { const [cls, k, txt] = line(e);
    return h("li", { class: cls }, h("time", null, clock(e.at)), h("div", { class: "body" }, h("span", { class: "k" }, k), " ", txt)); });
  feed.replaceChildren(...(items.length ? items : [h("li", { class: "sys" }, h("time", null, "–"), h("div", { class: "body muted" }, "Noch nichts passiert."))]));
}

setInterval(() => { if (G.game?.status === "running" || GPS.watch != null) update(); }, 1000);
boot();
