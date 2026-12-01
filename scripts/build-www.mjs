// Kopiert die Web-App (liegt im Repo-Wurzelordner, damit GitHub Pages weiter funktioniert)
// nach www/, von wo Capacitor sie in die Android- und iOS-App packt.
import { cpSync, mkdirSync, rmSync } from "node:fs";
const files = ["index.html", "app.js", "config.js", "style.css", "leaflet.js", "leaflet.css", "qrcode.js",
  "firebase-app.js", "firebase-firestore.js", "icon.svg", "manifest.webmanifest"];
rmSync("www", { recursive: true, force: true });
mkdirSync("www");
for (const f of files) cpSync(f, "www/" + f);
cpSync("felder", "www/felder", { recursive: true }); // alle Spielfelder
console.log(`www/ gebaut (${files.length} Dateien)`);
