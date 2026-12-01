"use strict";
/* =========================================================================
   Fahndung – Verfolgungsjagd mit Auto, Fahrrad und zu Fuß, GPS-Standortmeldungen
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
const MODES = ["Auto", "Fahrrad", "Zu Fuß", "Steht / wartet"];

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
async function placeName(p) {
  const key = p.lat.toFixed(3) + "," + p.lng.toFixed(3);
  if (geoCache.has(key)) return geoCache.get(key);
  let name = null;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=de&lat=${p.lat}&lon=${p.lng}`, { signal: ctl.signal });
    clearTimeout(t);
    if (r.ok) { const j = await r.json(); const a = j.address || {};
      const spot = a.railway || a.public_transport || a.amenity || a.road || a.neighbourhood || a.suburb || "";
      const town = a.city || a.town || a.village || a.municipality || a.county || "";
      name = [spot, town].filter(Boolean).join(", ") || j.name || null; }
  } catch {}
  name = name || fmtCoord(p);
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
        h("div", { class: "meta" }, "Auto, Fahrrad oder zu Fuß · GPS meldet im Takt · Fassen = antippen"))),
    gpsBar(),
    h("ul", { class: "rules" },
      h("li", null, h("b", null, "Flucht"), "Das gejagte Team startet mit Vorsprung und ist mit dem Auto, dem Fahrrad oder zu Fuß unterwegs."),
      h("li", null, h("b", null, "GPS-Meldung"), "Das Handy des gejagten Teams schickt seinen Standort automatisch an alle Jäger: anfangs alle 20 Min., gegen Spielende und nahe am Ziel immer öfter, bis alle 3 Min. Die App muss dafür offen sein."),
      h("li", null, h("b", null, "Spielfeld"), "Verlässt das gejagte Team das Spielfeld, sehen alle Jäger seinen Standort live – so lange, bis es wieder drin ist."),
      h("li", null, h("b", null, "Joker"), "Beide Teams haben geheime Joker. Welche, seht ihr erst im Spiel – und nur eure eigenen."),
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
  G.unsubs.forEach(u => { try { u(); } catch {} });
  if (G.map) { G.map.remove(); }
  Object.assign(G, { code: null, game: null, players: [], events: [], unsubs: [], built: null, map: null, layers: null, fitFor: null, lead: false });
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
    const before = G.events.length;
    G.events = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.at - b.at);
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
   - Zielnähe: ab GOAlvFAR km Abstand zur Ziel-Linie intervalMin, bei GOAlvNEAR km MIN_IV
   Der Abstand wird an der Meldung des jeweiligen Takts gemessen (sonst an der letzten davor),
   so berechnen alle Geräte denselben Zeitplan. */
const MIN_IV = 3, GOAlvFAR = 8, GOAlvNEAR = 0.5;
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
  if (gl && pos) { dist = kmToLine(pos, gl.pts); byGoal = min + (max - min) * clamp01((dist - GOAlvNEAR) / (GOAlvFAR - GOAlvNEAR)); }
  const minutes = Math.max(min, Math.min(max, Math.round(Math.min(byTime, byGoal))));
  return { ms: minutes * 60000, minutes, reason: byGoal < byTime && Math.round(byGoal) < Math.round(byTime) ? "goal" : "time", dist };
}
function phase(now = Date.now()) {
  const g = G.game; if (!g?.startedAt) return null;
  const first = g.startedAt + g.headstartMin * 60000, end = g.startedAt + g.durationMin * 60000;
  let slot = -1, slotStart = null, next = first, cur = null;
  if (now >= first) {
    let k = 0, start = first, iv = intervalAt(0, first, first, end);
    while (start + iv.ms <= now && k < 2000) { start += iv.ms; k++; iv = intervalAt(k, start, first, end); }
    slot = k; slotStart = start; next = start + iv.ms; cur = iv;
  } else cur = intervalAt(0, first, first, end);
  const covered = k => G.events.some(e => e.id === "r" + k);
  const jokersLeft = g.jokers - G.events.filter(e => e.type === "joker").length;
  const grace = Math.min(g.graceMin * 60000, (cur?.ms || 60000) / 2);
  return { first, end, slot, slotStart, next, covered, jokersLeft, hunting: now >= first, cur, grace,
    due: slot >= 0 && !covered(slot), late: slot >= 0 && !covered(slot) && now - slotStart > grace };
}
const lastReveal = () => { for (let i = G.events.length - 1; i >= 0; i--) if (G.events[i].type === "reveal") return G.events[i]; return null; };

function render() {
  if (!G.game) return;
  ensureField();
  const p = me();
  const key = isLead() ? `${G.game.status}|lead` : !p ? "join" : `${G.game.status}|${p.role}`;
  if (G.built !== key) { G.built = key; build(key); }
  update();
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
  const [status, role] = key.split("|");
  const roster = h("div", { class: "panel" }, h("h3", null, "Mitspieler"), h("ul", { class: "roster", id: "roster" }));
  const feedPanel = h("div", { class: "panel" }, h("h3", null, "Protokoll"), h("ul", { class: "feed", id: "feed", "aria-live": "polite" }), role === "lead" ? announceForm() : chatForm(role));
  if (role === "lead" && (status === "lobby" || status === "running")) { buildLead(status, feedPanel); return; }
  const side = (...k) => h("div", { style: "display:flex;flex-direction:column;gap:20px;min-width:0" }, ...k);

  if (status === "lobby") {
    const isHost = g.host === myId && !g.codes;
    app.replaceChildren(h("div", { class: "wrap" }, shareRow(),
      h("section", { class: "board" }, h("div", { class: "cap" }, "Aufstellung"),
        h("div", { class: "where" }, "Warten auf Abfahrt"),
        h("div", { class: "meta" }, `Spielfeld ${fieldName(gameFieldId())} · Spieldauer ${g.durationMin / 60} Std. · Vorsprung ${g.headstartMin} Min. · Meldung alle ${g.intervalMin} → ${Math.min(MIN_IV, g.intervalMin)} Min.` + (role === "runner" ? ` · ${g.jokers}× Funkstille` : ""))),
      gpsBar(),
      h("div", { id: "map", class: "map" }),
      h("div", { class: "grid" },
        h("div", { class: "panel" },
          h("h3", null, "Startklar?"),
          h("p", null, "Tippe auf „Einladen“ und schick den Link an alle Mitspieler. Alle sollten jetzt GPS einschalten und den Zugriff erlauben."),
          role === "runner" && NATIVE ? h("p", { class: "note" }, "Die App sendet euren Standort auch im Hintergrund und bei gesperrtem Bildschirm. Schließt sie nicht komplett (nicht aus der App-Übersicht wegwischen) und lasst GPS an.") : role === "runner" ? h("p", { class: "note" }, "Wichtig fürs gejagte Team: Lasst die App während der Jagd offen und das Display an. Im Hintergrund dürfen Browser kein GPS senden.") : null,
          h("p", { class: "note", id: "lobby-hint" }),
          isHost ? h("div", { class: "btns" }, h("button", { class: "big", id: "start", onclick: startGame }, "Jagd starten")) : h("p", { class: "note" }, "Die Spielleitung startet die Jagd.")),
        side(roster, feedPanel)),
      rulesPanel(role, true)));
    initMap(false);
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
      h("div", { id: "map", class: "map" }),
      h("div", { class: "grid" }, feedPanel, roster)));
    initMap(true);
    return;
  }

  // läuft
  app.replaceChildren(h("div", { class: "wrap" }, shareRow(),
    h("section", { class: "board", id: "board" }),
    h("div", { id: "claim" }),
    gpsBar(),
    h("div", { id: "map", class: "map" }),
    h("div", { class: "grid" }, role === "runner" ? runnerPanel() : hunterPanel(), side(feedPanel, roster)),
    rulesPanel(role, false)));
  initMap(false);
}
function fieldSelect(id, value) {
  const sel = h("select", { id, name: "field" });
  const fill = () => sel.replaceChildren(...FIELDS.map(f => h("option", { value: f.id, ...(f.id === (value || FIELDS[0].id) ? { selected: true } : {}) }, f.name)));
  fill(); fieldsReady.then(fill);
  return sel;
}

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
  const codeBox = role => h("div", { class: "codebox " + role },
    h("div", { class: "cap" }, role === "runner" ? "Code für die Gejagten" : "Code für die Jäger"),
    h("div", { class: "code big", id: "code-" + role }, g.codes?.[role] || "–"),
    h("div", { class: "btns" },
      h("button", { class: "ghost", onclick: e => shareLink(e.currentTarget, "#/join/" + G.game.codes[role], `Du bist ${role === "runner" ? "gejagt" : "Jäger"} bei „${G.game.name}“ – Code ${G.game.codes[role]}`) }, "Teilen"),
      h("button", { class: "ghost", onclick: e => arm("code-" + role, e.currentTarget, "Neuer Code", () => regenCode(role, e.currentTarget)) }, "Neuer Code")));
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
    h("div", { id: "map", class: "map" }),
    h("div", { class: "grid" }, controls, h("div", { style: "display:flex;flex-direction:column;gap:20px;min-width:0" }, roster, feedPanel)),
    rulesPanel("lead", false)));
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
  renderLeadRoster();
  for (const r of ["hunter", "runner"]) { const c = $("#code-" + r); if (c && g.codes) c.textContent = g.codes[r]; }
  const lh = $("#lobby-hint");
  if (lh) { const r = G.players.filter(x => x.role === "runner").length, hu = G.players.length - r;
    lh.textContent = !r ? "Noch keine Gejagten beigetreten." : !hu ? "Noch keine Jäger beigetreten." : `${r} gejagt, ${hu} Jäger. Bereit zum Start.`;
    const sb = $("#start"); if (sb) sb.disabled = !r || !hu; }
  renderFeed("lead");
  const board = $("#board");
  if (g.status !== "running") {
    if (board) board.replaceChildren(h("div", { class: "cap" }, "Aufstellung"), h("div", { class: "where" }, "Warten auf Abfahrt"),
      h("div", { class: "meta" }, `Spielfeld ${fieldName(gameFieldId())}${goalWins() ? " · Ziel = Sieg" : ""} · Spieldauer ${g.durationMin / 60} Std. · Vorsprung ${g.headstartMin} Min. · Meldung alle ${g.intervalMin} → ${Math.min(MIN_IV, g.intervalMin)} Min. · ${g.jokers}× Funkstille`));
    drawMap("lead"); return;
  }
  const ph = phase();
  if (now >= ph.end && !g.claim) endGame();
  if (board) {
    const last = lastReveal();
    const st = (used, left, name) => `${name}: ${!used ? "frei" : left ? "läuft " + dur(left) : "verbraucht"}`;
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
    kids.push(h("div", { class: "meta" }, "Joker Gejagte – ", `Funkstille: ${ph.jokersLeft}/${g.jokers} übrig · `,
      st(borderPass(), borderLeft(now), "Grenzgänger"), " · ", st(radarPass(), radarLeft(now), "Radar")));
    const pe = hjEvent("ping"), pingOpen = pe && !G.events.some(x => x.id === "pingrev") && now < pe.at + PING_ANSWER;
    kids.push(h("div", { class: "meta" }, "Joker Jäger – ", `Sofortortung: ${!pe ? "frei" : pingOpen ? "wartet auf Meldung" : "verbraucht"} · `,
      st(hjEvent("peek"), hjLeft("peek", now), "Live-Blick"), " · ", st(hjEvent("hot"), hjLeft("hot", now), "Heiß-Kalt")));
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
  drawMap("lead");
}

/* ---------- Regeln & Joker (im Spiel, für beide Rollen) ---------- */
function rulesPanel(role, open) {
  const g = G.game, minIv = Math.min(MIN_IV, g.intervalMin), grace = g.graceMin || 5;
  const li = (title, ...txt) => h("li", null, h("b", null, title), ...txt);
  const sec = (title, ...items) => [h("h4", { class: "rules-h" }, title), h("ul", { class: "rules" }, ...items)];
  const runnerJ = sec(role === "lead" ? "Joker der Gejagten" : "Eure Joker",
    li(`Funkstille · ${g.jokers}×`, "Knopf „Joker ziehen“: Die nächste fällige GPS-Meldung fällt aus. Zieht ihr ihn, während eine Meldung fällig ist, fällt genau diese aus."),
    li("Grenzgänger · 1×", "10 Minuten lang dürft ihr außerhalb des Spielfelds sein, ohne dass die Jäger euch live sehen. Wart ihr schon live sichtbar, endet der Live-Ping sofort – die Jäger sehen „Zurück im Feld“. Seid ihr nach 10 Minuten noch draußen, startet der Live-Ping wieder. Die normalen Takt-Meldungen laufen weiter."),
    li("Radar · 1×", "Ihr seht einmalig die Standorte aller Jäger, 10 Minuten lang auf eurer Karte, mit Abstand und Richtung. Die Jäger-Apps schicken in den ersten 2 Minuten ihren aktuellen Standort nach; ist eine Jäger-App zu, seht ihr den zuletzt geteilten Standort mit Uhrzeit."));
  const hunterJ = sec(role === "lead" ? "Joker der Jäger" : "Eure Joker",
    li("Sofortortung · 1×", "Das Handy der Gejagten schickt sofort eine Extra-Meldung. Sie zählt nicht als Takt-Meldung. Ist die App der Gejagten gerade zu, wird sie bis 15 Minuten danach nachgeholt."),
    li("Live-Blick · 3 Min. · 1×", "3 Minuten lang seht ihr den Standort der Gejagten live auf der Karte (Update etwa alle 10 Sekunden), mit Abstand und Link zu Maps."),
    li("Heiß-Kalt · 5 Min. · 1×", "5 Minuten lang seht ihr nur, wie weit die Gejagten von euch weg sind – ohne Richtung und ohne Karte – und ob es wärmer 🔥 oder kälter ❄ wird. Dafür muss euer GPS an sein."));
  return h("details", { class: "panel rules-panel", ...(open ? { open: true } : {}) },
    h("summary", null, h("h3", null, "Regeln & Joker")),
    ...sec("Ablauf",
      li("Flucht", `Das gejagte Team flüchtet ${g.durationMin / 60} Std. lang innerhalb des Spielfelds „${fieldName(gameFieldId())}“ (rote Linie auf der Karte) – mit dem Auto, dem Fahrrad oder zu Fuß.` + (FIELD.points[0] ? ` Start: ${FIELD.points[0].name}${FIELD.points[0].desc ? " – " + FIELD.points[0].desc : ""}.` : "")),
      goalLine() ? li("Ziel", goalWins() ? `Erreichen die Gejagten die Ziel-Linie (orange: ${goalLine().name.replace(/^ziel:?\s*/i, "")}), gewinnen sie sofort. Die App erkennt das automatisch, sobald das GPS der Gejagten auf etwa 30–60 m dran ist.` : `Die Ziel-Linie (orange: ${goalLine().name.replace(/^ziel:?\s*/i, "")}) bestimmt den Meldetakt: Je näher die Gejagten kommen, desto öfter melden sie sich.`) : null,
      li("Vorsprung", `Die Gejagten starten mit ${g.headstartMin} Min. Vorsprung. Die Jäger fahren erst los, wenn der Vorsprung abgelaufen ist.`),
      li("GPS-Meldungen", `Das Handy der Gejagten schickt seinen Standort automatisch an alle Jäger. Anfangs alle ${g.intervalMin} Min., dann immer öfter bis alle ${minIv} Min.: gegen Spielende und je näher die Gejagten der Ziel-Linie (orange) kommen – ab 8 km Abstand, ganz schnell ab 0,5 km. Der aktuelle Takt steht oben im Spielstand.`),
      li("Überfällig", `Kommt eine fällige Meldung nicht innerhalb von ${grace} Min. (bei kurzem Takt höchstens nach dem halben Takt), sehen alle „Meldung überfällig“. Die Meldung wird nachgeholt, sobald die App der Gejagten wieder offen ist und GPS hat.`),
      li("Spielfeld", "Verlassen die Gejagten das Spielfeld, sehen alle Jäger ihren Standort live (etwa alle 10 Sekunden) – so lange, bis sie wieder drin sind. Im Protokoll steht „Spielfeld verlassen“ und „Zurück im Feld“. Ungenaues GPS direkt an der Grenze zählt noch nicht als draußen."),
      role === "hunter" ? li("Jäger untereinander", "Ihr seht euch gegenseitig auf der Karte, wenn „Meine Position mit den anderen Jägern teilen“ an ist.") : null,
      li("Zugriff", "Wer die Gejagten berührt, drückt „Gefasst!“. Die Gejagten bestätigen in ihrer App – oder bestreiten, dann geht die Jagd weiter."),
      li("Spielende", "Läuft die Zeit ab, ohne dass die Gejagten gefasst wurden, gewinnen die Gejagten." + (goalWins() && goalLine() ? " Erreichen sie vorher das Ziel, gewinnen sie sofort." : "")),
      g.codes ? li("Spielleitung", "Die Spielleitung spielt nicht mit. Sie sieht alle Standorte und Joker live, kann Durchsagen schicken, einen Streit um „Gefasst!“ entscheiden und das Spiel beenden.") : null,
      li("App offen lassen", NATIVE ? "Die App sendet auch im Hintergrund. Nicht komplett schließen (nicht wegwischen) und GPS anlassen." : "Im Browser gibt es kein GPS im Hintergrund: Lasst die App offen und das Display an, vor allem bei den Gejagten.")),
    ...sec("Joker allgemein",
      li("Ziehen", "Zweimal auf den Joker-Knopf tippen. Jeder Joker gilt für das ganze Team, nicht pro Person."),
      li("Geheim", "Das andere Team weiß nicht, welche Joker ihr habt. Zieht ihr einen, sieht es im Protokoll nur „Joker gezogen.“ – nicht welcher, nicht von wem und nicht wie lange. Umgekehrt seht ihr bei dessen Jokern auch nur „Joker gezogen.“"),
      li("Einer auf einmal", "Ihr könnt immer nur einen Joker gleichzeitig laufen haben. Der nächste geht erst, wenn der laufende vorbei ist." + (role === "hunter" ? " Eure Joker gehen erst nach dem Vorsprung." : ""))),
    ...(role === "lead" ? [...runnerJ, ...hunterJ] : role === "hunter" ? hunterJ : runnerJ)); // Joker des anderen Teams bleiben geheim
}
function routeKm(reveals) { let d = 0; const pts = reveals.filter(r => r.lat != null); for (let i = 1; i < pts.length; i++) d += km(pts[i - 1], pts[i]); return d; }

/* ---------- Spielfelder ----------
   Alle Felder stehen in felder/index.json (id, name, file) und als KML-Datei in felder/.
   Jedes Spiel merkt sich sein Feld im Ereignis "field" ({ fieldId, goalWins }).
   Ältere Spiele ohne dieses Ereignis bekommen das erste Feld der Liste. */
const FIELD = { id: null, poly: null, lines: [], points: [], name: "", desc: "", loaded: false };
let FIELDS = [{ id: "mueden-hohne", name: "Müden – Hohne", file: "felder/mueden-hohne.kml" }];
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
function initMap(trail) {
  const el = $("#map"); if (!el) return;
  if (!window.L) { el.classList.add("empty"); el.textContent = "Karte konnte nicht geladen werden."; return; }
  G.map = L.map(el, { zoomControl: true, attributionControl: true }).setView([51.16, 10.45], 6);
  // Kartenansicht: Satellit (Standard) oder Straßenkarte, Umschalter oben rechts
  const BASES = {
    sat: () => L.layerGroup([
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18, attribution: "Satellitenbild © Esri, Maxar, Earthstar Geographics" }),
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18 }),
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18, opacity: .7 })]),
    map: () => L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" })
  };
  let baseKey = LS.get("fahndung.base", "sat"), base = BASES[baseKey]().addTo(G.map);
  const Toggle = L.Control.extend({ options: { position: "topright" }, onAdd() {
    const btn = L.DomUtil.create("button", "maptoggle");
    btn.type = "button"; btn.textContent = baseKey === "sat" ? "Karte" : "Satellit";
    L.DomEvent.disableClickPropagation(btn);
    btn.addEventListener("click", () => {
      G.map.removeLayer(base); baseKey = baseKey === "sat" ? "map" : "sat"; LS.set("fahndung.base", baseKey);
      base = BASES[baseKey]().addTo(G.map); base.bringToBack?.(); btn.textContent = baseKey === "sat" ? "Karte" : "Satellit";
    });
    return btn; } });
  new Toggle().addTo(G.map);
  G.layers = L.layerGroup().addTo(G.map); mapSig = ""; G.fieldLayer = null;
  G.trail = trail;
  drawField();
  setTimeout(() => G.map?.invalidateSize(), 50);
}
const pin = cls => L.divIcon({ className: "", html: `<div class="pin ${cls}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] });
let mapSig = "";
function drawMap(role) {
  if (!G.map || !G.layers) return;
  const sig = role + G.events.length + (lastReveal()?.id || "") + (GPS.fix?.t || 0) + G.players.map(p => (p.pos?.t || 0) + "/" + (p.live?.t || 0) + (p.live?.why || "")).join() + (radarLeft() > 0 ? "R" : "");
  if (sig === mapSig) return; mapSig = sig;
  G.layers.clearLayers();
  const pts = [];
  const reveals = G.events.filter(e => e.type === "reveal" && e.lat != null);
  // Spur der Meldungen
  if (reveals.length > 1) L.polyline(reveals.map(r => [r.lat, r.lng]), { color: getComputedStyle(document.body).getPropertyValue("--runner").trim() || "#1659c7", weight: 3, dashArray: "6 6", opacity: .8 }).addTo(G.layers);
  reveals.forEach((r, i) => {
    const isLast = i === reveals.length - 1;
    if (isLast && r.acc) L.circle([r.lat, r.lng], { radius: Math.max(r.acc, 30), color: "#c42b2b", weight: 1, fillOpacity: .12 }).addTo(G.layers);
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
function runnerPanel() {
  const err = h("p", { class: "err", role: "alert" });
  const mode = MODES.includes(LS.get("fahndung.mode", "")) ? LS.get("fahndung.mode", "") : MODES[0];
  return h("div", { class: "panel runner" },
    h("h3", null, "Ihr seid gejagt"),
    h("p", { id: "r-hint", class: "note" }),
    h("label", { class: "f" }, "Womit seid ihr gerade unterwegs?",
      h("select", { id: "r-mode", onchange: e => LS.set("fahndung.mode", e.target.value) }, MODES.map(m => h("option", { selected: m === mode }, m)))),
    h("p", { class: "note" }, "Wird bei jeder automatischen Meldung mitgeschickt. Halte es aktuell."),
    h("form", { onsubmit: async e => {
      e.preventDefault(); err.textContent = "";
      const f = new FormData(e.target), ph = phase();
      const typed = String(f.get("place")).trim();
      const fix = GPS.fresh() ? { ...GPS.fix } : null;
      if (!fix && !typed) { err.textContent = "Kein GPS-Signal. Gib den Ort von Hand ein."; return; }
      const btn = e.submitter; if (btn) btn.disabled = true;
      try {
        const place = typed || await placeName(fix);
        const ev = { type: "reveal", place, mode: $("#r-mode").value, dir: String(f.get("dir")).trim(), note: String(f.get("note")).trim(), auto: false,
          ...(fix ? { lat: fix.lat, lng: fix.lng, acc: fix.acc } : {}) };
        if (ph.due) await setEvent("r" + ph.slot, { ...ev, slot: ph.slot }); else await addEvent({ ...ev, slot: null });
        e.target.reset();
      } catch (x) { console.error(x); err.textContent = "Meldung nicht gesendet. Prüf dein Netz und tipp nochmal."; }
      finally { if (btn) btn.disabled = false; }
    } },
      h("h3", null, "Von Hand melden"),
      h("div", { class: "fields" },
        h("label", { class: "f" }, "Ort (leer = GPS)", h("input", { id: "r-place", name: "place", maxlength: "80", placeholder: "z. B. Wesendorf, Edeka-Parkplatz" })),
        h("label", { class: "f" }, "Richtung", h("input", { id: "r-dir", name: "dir", maxlength: "60", placeholder: "z. B. Richtung Wahrenholz" }))),
      h("label", { class: "f" }, "Hinweis für die Jäger (optional)", h("input", { id: "r-note", name: "note", maxlength: "120", placeholder: "z. B. roter Golf / zwei Fahrräder" })),
      h("div", { class: "btns" },
        h("button", { type: "submit", class: "run big", id: "r-send" }, "Jetzt melden"),
        h("button", { type: "button", class: "ghost", id: "r-joker", onclick: useJoker }, "Joker ziehen"),
        h("button", { type: "button", class: "ghost", id: "r-border", onclick: useBorder }, "Grenzgänger ziehen"),
        h("button", { type: "button", class: "ghost", id: "r-radar", onclick: useRadar }, "Radar ziehen")),
      h("p", { class: "note", id: "r-jhint" })),
    err);
}
let jokerArmed = false;
async function useJoker(e) {
  const ph = phase(); if (!ph || ph.jokersLeft <= 0 || activeJoker("runner")) return;
  const btn = e.currentTarget;
  if (!jokerArmed) { jokerArmed = true; btn.textContent = "Sicher? Nochmal tippen"; setTimeout(() => { jokerArmed = false; update(); }, 4000); return; }
  jokerArmed = false; btn.disabled = true;
  const slot = ph.due ? ph.slot : ph.slot + 1;
  try { await setEvent("r" + slot, { type: "joker", slot }); } catch (x) { console.error(x); }
  update();
}

function hunterPanel() {
  const err = h("p", { class: "err", role: "alert" });
  let armed = false;
  return h("div", { class: "panel hunter" },
    h("h3", null, "Ihr jagt"),
    h("p", { id: "h-hint", class: "note" }),
    h("label", { class: "check" }, h("input", { type: "checkbox", id: "h-share", checked: LS.get("fahndung.shareHunters", true),
      onchange: e => { LS.set("fahndung.shareHunters", e.target.checked); GPS.lastShare = 0; if (!e.target.checked) db.doc(`games/${G.code}/players/${myId}`).update({ pos: null }).catch(() => {}); } }),
      "Meine Position mit den anderen Jägern teilen"),
    h("div", { class: "btns" },
      h("button", { class: "hunt big", id: "h-catch", onclick: async e => {
        const btn = e.currentTarget; err.textContent = "";
        if (G.game.claim) return;
        if (!armed) { armed = true; btn.textContent = "Wirklich? Nochmal tippen"; setTimeout(() => { armed = false; btn.textContent = "Gefasst!"; }, 4000); return; }
        armed = false; btn.disabled = true;
        try { await db.doc("games/" + G.code).update({ claim: { by: myId, at: Date.now() } }); await addEvent({ type: "claim" }); }
        catch (x) { console.error(x); err.textContent = "Konnte nicht gemeldet werden. Nochmal versuchen."; }
        btn.textContent = "Gefasst!"; update();
      } }, "Gefasst!")),
    h("p", { class: "note" }, "Erst drücken, wenn ihr das gejagte Team berührt habt. Es muss den Zugriff bestätigen."),
    h("h3", null, "Joker"),
    h("div", { class: "btns" }, ...Object.keys(HJ).map(k =>
      h("button", { type: "button", class: "ghost", id: "hj-" + k, onclick: e => useHJoker(k, e.currentTarget) }, HJ[k].name))),
    h("p", { class: "note", id: "h-jhint" }),
    err);
}

function chatForm(role) {
  return h("form", { onsubmit: async e => {
    e.preventDefault(); const inp = e.target.elements.msg; const text = inp.value.trim(); if (!text) return;
    inp.value = ""; try { await addEvent({ type: "msg", team: role, text }); } catch { inp.value = text; }
  } },
    h("label", { class: "f" }, role === "runner" ? "Teamfunk (nur euer Team)" : "Jägerfunk (nur Jäger)",
      h("div", { style: "display:flex;gap:8px" }, h("input", { id: "msg-" + role, name: "msg", maxlength: "200", placeholder: role === "runner" ? "z. B. Wir parken hinterm Wald?" : "z. B. Ich fahre die K7 hoch" }),
        h("button", { type: "submit", class: "ghost" }, "Senden"))));
}

async function startGame(e) {
  const btn = e.currentTarget; btn.disabled = true;
  try { await db.doc("games/" + G.code).update({ status: "running", startedAt: Date.now() }); await addEvent({ type: "start" }); }
  catch (x) { console.error(x); btn.disabled = false; }
}

/* ---------- GPS-Ereignisse ---------- */
function onFix() {
  const p = me();
  // Gejagte: Position für die Spielleitung (die Jäger sehen sie in der App nicht)
  if (G.game?.status === "running" && p?.role === "runner" && G.game.codes && Date.now() - GPS.lastShare > 30000) {
    GPS.lastShare = Date.now();
    updateMe({ pos: { lat: GPS.fix.lat, lng: GPS.fix.lng, acc: GPS.fix.acc, t: GPS.fix.t } }).catch(() => {});
  }
  if (G.game?.status === "running" && p?.role === "hunter" && LS.get("fahndung.shareHunters", true) && Date.now() - GPS.lastShare > 30000) {
    GPS.lastShare = Date.now();
    updateMe({ pos: { lat: GPS.fix.lat, lng: GPS.fix.lng, acc: GPS.fix.acc, t: GPS.fix.t } }).catch(() => {});
  }
  update();
}
async function maybeAutoReveal(ph) {
  if (!ph?.due || !GPS.fresh() || autoTried.has(ph.slot)) return;
  const k = ph.slot; autoTried.add(k);
  const fix = { ...GPS.fix };
  try {
    const place = await placeName(fix);
    if (phase()?.covered(k)) return;
    await setEvent("r" + k, { type: "reveal", slot: k, place, lat: fix.lat, lng: fix.lng, acc: fix.acc, mode: $("#r-mode")?.value || LS.get("fahndung.mode", ""), dir: "", note: "", auto: true });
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
/* Grenzgänger-Joker: einmal pro Spiel 10 Min. ohne Live-Ping außerhalb des Spielfelds. */
const BORDER_MS = 10 * 60000;
const borderPass = () => G.events.find(e => e.type === "border") || null;
const borderLeft = (now = Date.now()) => { const b = borderPass(); return b ? Math.max(0, b.at + BORDER_MS - now) : 0; };
const liveState = { busy: false, lastSent: 0 }; // why: lokal bekannter Zustand (der Listener kann im Hintergrund hinterherhinken)
function isOut(fix) { return FIELD.loaded && !inField(fix) && kmToEdge(fix) * 1000 > Math.min(fix.acc || 0, 50); }
/* Jäger-Joker: je einmal pro Spiel für alle Jäger. */
const HJ = { ping: { name: "Sofortortung", ms: 0 }, peek: { name: "Live-Blick", ms: 3 * 60000 }, hot: { name: "Heiß-Kalt", ms: 5 * 60000 } };
const PING_ANSWER = 15 * 60000;
const hjEvent = k => G.events.find(e => e.id === "hj_" + k) || null;
const hjLeft = (k, now = Date.now()) => { const e = hjEvent(k); return e ? Math.max(0, e.at + HJ[k].ms - now) : 0; };
const hjArmed = {};
/* Pro Team läuft immer nur ein Joker gleichzeitig. Liefert den laufenden Joker des Teams oder null. */
function activeJoker(role, now = Date.now()) {
  if (role === "runner") {
    if (borderLeft(now)) return { name: "Grenzgänger", left: borderLeft(now) };
    if (radarLeft(now)) return { name: "Radar", left: radarLeft(now) };
  } else {
    const pe = hjEvent("ping");
    if (pe && now < pe.at + PING_ANSWER && !G.events.some(x => x.id === "pingrev")) return { name: "Sofortortung", left: pe.at + PING_ANSWER - now };
    for (const k of ["peek", "hot"]) if (hjLeft(k, now)) return { name: HJ[k].name, left: hjLeft(k, now) };
  }
  return null;
}
async function useHJoker(k, btn) {
  const ph = phase(); if (hjEvent(k) || !ph?.hunting || activeJoker("hunter")) return;
  if (!hjArmed[k]) { hjArmed[k] = true; btn.textContent = "Sicher? Nochmal tippen"; setTimeout(() => { hjArmed[k] = false; update(); }, 4000); return; }
  hjArmed[k] = false; btn.disabled = true;
  try { await setEvent("hj_" + k, { type: "hjoker", kind: k }); buzz(200); } catch (x) { console.error(x); }
  update();
}
let pingTried = false;
async function pingAnswer() { // läuft auf den Handys der Gejagten
  const e = hjEvent("ping");
  if (!e || pingTried || !GPS.fresh() || Date.now() > e.at + PING_ANSWER || G.events.some(x => x.id === "pingrev")) return;
  pingTried = true; const fix = { ...GPS.fix };
  try {
    const place = await placeName(fix);
    if (G.events.some(x => x.id === "pingrev")) return;
    await setEvent("pingrev", { type: "reveal", slot: null, ping: true, place, lat: fix.lat, lng: fix.lng, acc: fix.acc, mode: $("#r-mode")?.value || LS.get("fahndung.mode", ""), dir: "", note: "", auto: true });
  } catch (x) { console.error(x); pingTried = false; }
}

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
  const want = out && !borderLeft(now) ? "out" : hjLeft("peek", now) ? "peek" : hjLeft("hot", now) ? "hot" : null;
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
/* Radar-Joker: einmal pro Spiel ein einmaliger Ping mit den Standorten aller Jäger.
   Beim Ziehen werden die zuletzt geteilten Jägerpositionen gespeichert. Jede Jäger-App, die den Joker
   sieht, schickt einmal ihren aktuellen GPS-Standort hinterher (Ereignis "radarpos_<id>"), aber nur
   in den ersten RADAR_ANSWER ms – danach bleibt das Bild eingefroren. */
const RADAR_SHOW = 10 * 60000, RADAR_ANSWER = 2 * 60000;
const radarPass = () => G.events.find(e => e.type === "radar") || null;
const radarLeft = (now = Date.now()) => { const r = radarPass(); return r ? Math.max(0, r.at + RADAR_SHOW - now) : 0; };
function radarHunters() {
  const r = radarPass(); if (!r) return [];
  const ids = new Set([...(r.hunters || []).map(x => x.id), ...G.players.filter(p => p.role === "hunter").map(p => p.id)]);
  return [...ids].map(id => {
    const ans = G.events.find(e => e.type === "radarpos" && e.by === id && e.at <= r.at + RADAR_ANSWER);
    const old = (r.hunters || []).find(x => x.id === id);
    const pos = ans ? { lat: ans.lat, lng: ans.lng, acc: ans.acc, t: ans.at } : old?.lat != null ? old : null;
    return { id, nick: nickOf(id) !== "Jemand" ? nickOf(id) : old?.nick || "Jäger", pos };
  });
}
const compass = (a, b) => { const r = x => x * Math.PI / 180, y = Math.sin(r(b.lng - a.lng)) * Math.cos(r(b.lat)),
  x = Math.cos(r(a.lat)) * Math.sin(r(b.lat)) - Math.sin(r(a.lat)) * Math.cos(r(b.lat)) * Math.cos(r(b.lng - a.lng));
  return ["N", "NO", "O", "SO", "S", "SW", "W", "NW"][Math.round(((Math.atan2(y, x) * 180 / Math.PI + 360) % 360) / 45) % 8]; };
let radarArmed = false;
async function useRadar(e) {
  if (radarPass() || G.game?.status !== "running" || activeJoker("runner")) return;
  const btn = e.currentTarget;
  if (!radarArmed) { radarArmed = true; btn.textContent = "Sicher? Nochmal tippen"; setTimeout(() => { radarArmed = false; update(); }, 4000); return; }
  radarArmed = false; btn.disabled = true;
  const hunters = G.players.filter(p => p.role === "hunter").map(p => ({ id: p.id, nick: p.nick, ...(p.pos ? { lat: p.pos.lat, lng: p.pos.lng, acc: p.pos.acc, t: p.pos.t } : {}) }));
  try { await setEvent("radar", { type: "radar", hunters }); buzz(200); } catch (x) { console.error(x); }
  update();
}
let radarAnswered = false;
function radarAnswer() { // läuft auf den Jäger-Handys
  const r = radarPass();
  if (!r || radarAnswered || Date.now() > r.at + RADAR_ANSWER || !GPS.fresh()) return;
  if (G.events.some(e => e.id === "radarpos_" + myId)) { radarAnswered = true; return; }
  radarAnswered = true;
  setEvent("radarpos_" + myId, { type: "radarpos", lat: GPS.fix.lat, lng: GPS.fix.lng, acc: GPS.fix.acc }).catch(x => { console.error(x); radarAnswered = false; });
}
let borderArmed = false;
async function useBorder(e) {
  if (borderPass() || G.game?.status !== "running" || activeJoker("runner")) return;
  const btn = e.currentTarget;
  if (!borderArmed) { borderArmed = true; btn.textContent = "Sicher? Nochmal tippen"; setTimeout(() => { borderArmed = false; update(); }, 4000); return; }
  borderArmed = false; btn.disabled = true;
  try { await setEvent("border", { type: "border" }); buzz(200); } catch (x) { console.error(x); }
  update();
}

/* ---------- Live-Aktualisierung ---------- */
function update() {
  renderGps();
  if (isLead() && G.game) return updateLead();
  const g = G.game, p = me(); if (!g || !p) return;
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
    if (ph.cur) kids.push(h("div", { class: "meta" }, `Takt: alle ${ph.cur.minutes} Min.` +
      (ph.cur.minutes <= Math.min(MIN_IV, g.intervalMin) ? " (schnellster Takt)" : ph.cur.reason === "goal" ? " · schneller wegen Zielnähe" : ph.cur.minutes < g.intervalMin ? " · schneller wegen Spielzeit" : "")));
    if (last) {
      const meta = [last.mode, last.dir, last.note, last.acc ? `±${last.acc} m` : null, last.auto ? "GPS automatisch" : "von Hand"].filter(Boolean).join(" · ");
      const dist = role === "hunter" && last.lat != null && GPS.fresh() ? km(GPS.fix, last) : null;
      kids.push(h("div", null,
        h("div", { class: "cap" }, `Zuletzt gesehen · ${clock(last.at)} Uhr · ${ago(last.at)}`),
        h("div", { class: "where" }, last.place || fmtCoord(last)),
        dist != null ? h("div", { class: "dist" }, `${fmtKm(dist)} Luftlinie von dir`) : null,
        h("div", { class: "meta" }, meta, last.lat != null ? [" · ", h("a", { href: `https://www.google.com/maps/search/?api=1&query=${last.lat},${last.lng}`, target: "_blank", rel: "noopener" }, "In Maps öffnen")] : null)));
    } else kids.push(h("div", null, h("div", { class: "cap" }, "Zuletzt gesehen"), h("div", { class: "where" }, ph.hunting ? "Noch keine Meldung" : "Unbekannt")));
    const ann = [...G.events].reverse().find(e => e.type === "announce" && (e.to === "all" || e.to === role));
    if (ann && now - ann.at < 10 * 60000) kids.push(h("div", { class: "live-box" }, h("div", { class: "cap" }, `📢 Spielleitung · ${clock(ann.at)} Uhr`), h("div", { class: "meta" }, ann.text)));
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
      const pe = hjEvent("ping");
      if (pe && now < pe.at + PING_ANSWER && !G.events.some(x => x.id === "pingrev"))
        kids.push(h("div", { class: "meta" }, "Sofortortung: warte auf den Standort der Gejagten … (ihre App muss offen sein)"));
      // Heiß-Kalt nutzt jeden Live-Standort (auch wenn gleichzeitig Live-Blick läuft oder das Team draußen ist).
      const anyLive = liveRunners(), posLive = anyLive.filter(x => whyOf(x) !== "hot");
      if (hjLeft("peek", now) && !posLive.length) kids.push(h("div", { class: "meta" }, `Live-Blick läuft noch ${dur(hjLeft("peek", now))} – warte auf Signal der Gejagten …`));
      if (hjLeft("hot", now) && !anyLive.length) kids.push(h("div", { class: "meta" }, `Heiß-Kalt läuft noch ${dur(hjLeft("hot", now))} – warte auf Signal der Gejagten …`));
      for (const x of hjLeft("hot", now) ? anyLive : []) {
        const d = GPS.fresh() ? km(GPS.fix, x.live) : null, prev = G.hotPrev?.[x.id];
        if (d != null && (!prev || prev.t !== x.live.t)) G.hotPrev = { ...G.hotPrev, [x.id]: { t: x.live.t, d, last: prev?.d } };
        const ref = G.hotPrev?.[x.id], diff = ref?.last != null ? ref.d - ref.last : null;
        const trend = diff == null ? "" : diff < -0.03 ? "wärmer 🔥" : diff > 0.03 ? "kälter ❄" : "gleich";
        kids.push(h("div", { class: "live-box" },
          h("div", { class: "cap" }, `Heiß-Kalt · ${x.nick} · noch ${dur(hjLeft("hot", now))}`),
          d == null ? h("div", { class: "meta" }, "Schalte dein GPS ein, um den Abstand zu sehen.")
            : h("div", { class: "where" }, fmtKm(d), trend ? h("span", { class: "dist" }, "  " + trend) : null),
          now - x.live.t > LIVE_STALE ? h("div", { class: "meta" }, `⚠ letztes Signal ${ago(x.live.t)}`) : null));
      }
    }
    for (const x of lives) {
      const lv = x.live, stale = now - lv.t > LIVE_STALE;
      const dist = role === "hunter" && GPS.fresh() ? km(GPS.fix, lv) : null;
      if (whyOf(x) === "peek") { kids.push(h("div", { class: "live-box" },
        h("div", { class: "alert" }, `LIVE-BLICK: ${x.nick} – noch ${dur(hjLeft("peek", now))} live`),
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
    if (last?.lat != null && !inField(last)) kids.push(h("div", { class: "alert" }, "Letzte Meldung liegt AUSSERHALB des Spielfelds!"));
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
    const aj = activeJoker("runner", now);
    const rb = $("#r-radar"); if (rb && !radarArmed) { const r = radarPass();
      rb.textContent = !r ? "Radar ziehen (Jäger einmal orten)" : radarLeft(now) > 0 ? `Radar · sichtbar noch ${dur(radarLeft(now))}` : "Radar verbraucht"; rb.disabled = !!r || !!aj; }
    const bb = $("#r-border"); if (bb && !borderArmed) { const b = borderPass();
      bb.textContent = !b ? "Grenzgänger ziehen (10 Min. ohne Live-Ping)" : borderLeft(now) > 0 ? `Grenzgänger läuft · ${dur(borderLeft(now))}` : "Grenzgänger verbraucht"; bb.disabled = !!b || !!aj; }
    const jb = $("#r-joker"); if (jb && !jokerArmed) { jb.textContent = `Joker ziehen (${ph.jokersLeft} übrig)`; jb.disabled = ph.jokersLeft <= 0 || !!aj; }
    const jh = $("#r-jhint"); if (jh) jh.textContent = aj ? `${aj.name} läuft noch ${dur(aj.left)} – erst danach kann der nächste Joker gezogen werden.` : "";
  }
  const hh = $("#h-hint");
  if (hh) { hh.textContent = ph.hunting ? `Die Jagd läuft. Nächste Meldung um ${clock(ph.next)} Uhr.` : `Ihr dürft um ${clock(ph.first)} Uhr losfahren.`;
    const cb = $("#h-catch"); if (cb) cb.disabled = !!g.claim || !ph.hunting;
    const desc = { ping: "sofort eine Meldung", peek: "3 Min. live", hot: "5 Min. Abstand" }, aj = activeJoker("hunter", now);
    for (const k of Object.keys(HJ)) { const b = $("#hj-" + k); if (!b || hjArmed[k]) continue; const e = hjEvent(k), left = hjLeft(k, now);
      b.textContent = !e ? `${HJ[k].name} (${desc[k]})` : left ? `${HJ[k].name} läuft · ${dur(left)}` : `${HJ[k].name} verbraucht`;
      b.disabled = !!e || !ph.hunting || !!aj; }
    const jh = $("#h-jhint"); if (jh) jh.textContent = aj ? `${aj.name} läuft noch ${dur(aj.left)} – erst danach kann der nächste Joker gezogen werden.` : "Jeder Joker einmal pro Spiel für alle Jäger zusammen. Die Gejagten sehen nur „Joker gezogen“."; }
  drawMap(role);
}
let ending = false;
async function endGame() { if (ending) return; ending = true; try { await db.doc("games/" + G.code).update({ status: "escaped", endedAt: Date.now() }); await addEvent({ type: "escaped" }); } catch { ending = false; } }
async function confirmCatch(e) { const btn = e.currentTarget; btn.disabled = true; const c = G.game.claim;
  try { await db.doc("games/" + G.code).update({ status: "caught", caughtBy: c.by, caughtAt: c.at, claim: null }); await addEvent({ type: "caught", target: c.by }); } catch { btn.disabled = false; } }
async function rejectCatch(e) { const btn = e.currentTarget; btn.disabled = true;
  try { await db.doc("games/" + G.code).update({ claim: null }); await addEvent({ type: "rejected" }); } catch { btn.disabled = false; } }

let feedSig = "";
function renderFeed(role) {
  const feed = $("#feed"); if (!feed) return;
  const vis = G.events.filter(e => e.type !== "field" && (e.type !== "msg" || e.team === role || role === "lead") && (e.type !== "announce" || role === "lead" || e.to === "all" || e.to === role) && e.type !== "radarpos");
  const sig = role + vis.map(e => e.id + e.at).join() + G.players.length;
  if (sig === feedSig && feed.childElementCount) return; feedSig = sig;
  const line = e => {
    const who = nickOf(e.by);
    // Jäger sehen bei Jokern nur „Joker gezogen“ – keine Art, keinen Namen, keine Dauer.
    if (role === "hunter" && (e.type === "joker" || e.type === "border" || e.type === "radar")) return ["sys", "Joker", "Joker gezogen."];
    if (role === "runner" && e.type === "hjoker") return ["sys", "Joker", "Joker gezogen."];
    switch (e.type) {
      case "start": return ["sys", "Start", "Die Jagd hat begonnen. Vorsprung läuft."];
      case "hjoker": return ["sys", HJ[e.kind]?.name || "Joker", `${who} hat ${HJ[e.kind]?.name || "einen Joker"} gezogen` + (e.kind === "ping" ? ": Die Gejagten melden sich sofort." : e.kind === "peek" ? `: Live-Standort bis ${clock(e.at + HJ.peek.ms)} Uhr.` : e.kind === "hot" ? `: Abstand bis ${clock(e.at + HJ.hot.ms)} Uhr.` : ".") + " Die Gejagten sehen nur „Joker gezogen“."];
      case "reveal": return ["reveal", e.ping && role !== "runner" ? "Sofortortung" : e.auto ? "GPS-Meldung" : "Meldung", [e.place || (e.lat != null ? fmtCoord(e) : ""), e.mode, e.dir, e.note, e.lat != null && !inField(e) ? "⚠ außerhalb des Spielfelds" : null].filter(Boolean).join(" · ")];
      case "out": return ["claim", "Spielfeld verlassen", `${who} ist außerhalb des Spielfelds. Standort ist jetzt live für alle Jäger.`];
      case "announce": return ["claim", "📢 Spielleitung", e.text + (role === "lead" ? ` (an ${e.to === "all" ? "alle" : roleName(e.to)})` : "")];
      case "in": return e.masked && (role === "runner" || role === "lead") ? ["sys", "Live aus", "Grenzgänger: Live-Standort aus. Die Jäger sehen „Zurück im Feld“."]
        : ["sys", "Zurück im Feld", `${who} ist wieder im Spielfeld. Live-Standort aus.`];
      case "border": return ["sys", "Grenzgänger", `${who} hat den Grenzgänger gezogen: 10 Min. kein Live-Standort außerhalb des Spielfelds (bis ${clock(e.at + BORDER_MS)} Uhr). Die Jäger sehen nur „Joker gezogen“.`];
      case "radar": return ["sys", "Radar", `${who} hat das Radar gezogen: Standorte der Jäger 10 Min. auf eurer Karte (bis ${clock(e.at + RADAR_SHOW)} Uhr). Die Jäger sehen nur „Joker gezogen“.`];
      case "joker": return ["sys", "Joker", `${who} hat einen Joker gezogen. Eine Meldung fällt aus. Die Jäger sehen nur „Joker gezogen“.`];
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
