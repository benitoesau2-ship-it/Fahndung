# Fahndung – Hinweise für Claude

Web-App (GitHub Pages: https://benitoesau2-ship-it.github.io/Fahndung/ – großes F!) für eine Verfolgungsjagd
zu Fuß (Gejagte) bzw. mit Auto, Fahrrad oder zu Fuß (Jäger). Kein Bus/Bahn. Spielstand in Firebase/Firestore (`config.js`).
Antworten an den Nutzer auf Deutsch, einfach erklärt.

## Arbeitsweise (vom Nutzer so gewünscht)
- **Fertige und getestete Änderungen immer direkt übernehmen:** Pull Request erstellen und selbst mergen
  (`gh api -X PUT repos/benitoesau2-ship-it/Fahndung/pulls/<n>/merge -f merge_method=merge`),
  danach prüfen, dass GitHub Pages die neue Version ausliefert, und dem Nutzer Bescheid geben.
- Ändert sich `firestore.rules`, muss der Nutzer die Regeln selbst in der Firebase-Konsole veröffentlichen – darauf hinweisen.
- Bei jeder Änderung an App-Dateien den `CACHE`-Namen in `sw.js` hochzählen.

## Testen
- Nie gegen die echte Firebase-Datenbank testen: In Playwright `config.js` durch `window.FAHNDUNG_FIREBASE={};`
  ersetzen (Demo-Modus, Daten nur im Tab).
- Lokal: `python3 -m http.server` im Projektordner, dann Playwright gegen `http://localhost:<port>/`.

## Joker
- Alle Joker stehen in `JOKERS` (app.js) mit Team, Dauer, `visible` (anderes Team sieht ihn, weil es sich daran halten muss)
  und `blocks` (zählt als laufender Joker – pro Team nur einer gleichzeitig).
- Welche Joker es gibt und wie viele, steht im Ereignis `jokerset` (Spielleitung, jederzeit änderbar). Gezogene Joker
  sind Ereignisse `{type: "jk", kind}`; Funkstille deckt einen Takt ab (id `r<Takt>`).
- Test: Joker-Gesamttest siehe Commit „Joker frei einstellbar“ (Playwright, Demo-Modus).

## Aufbau
- `app.js`: ganze App (Spielleitung mit geheimem Link, Team-Codes in Sammlung `codes`, Joker beider Teams,
  Live-Ping außerhalb des Spielfelds, Meldetakt, Regeln im Spiel).
- Rückblick: Jedes Handy hängt alle 30 s seinen Standort an `games/{code}/tracks/{id}` (pts: {t,a,o}) an.
  Spielleitung lädt die Wege schon im Spiel, Spieler erst nach Spielende (Animation mit Zeitachse).
- `felder/`: Spielfelder als KML + `felder/index.json`. Polygon = Grenze, Linie mit Namen „ZIEL…“ = Ziel-Linie,
  Punkt = Start. Neues Feld: KML anlegen, in `index.json` eintragen, in `sw.js` (FILES) ergänzen.
- `android/`, `ios/`, `capacitor.config.json`: native App mit Hintergrund-GPS (vorbereitet, noch ungetestet).

## Notenblatt-Spieler (`noten/`)
- Eigene, unabhängige App unter `/Fahndung/noten/` (eigenes Manifest, eigener Service Worker `noten/sw.js` mit Cache `noten-vN` –
  bei Änderungen an `noten/` dort hochzählen, nicht in der Fahndung-`sw.js`).
- Scannen: Bild → Claude API (`claude-opus-5-5`) über das gebündelte offizielle SDK `noten/anthropic.js`
  (esbuild-Bundle von `@anthropic-ai/sdk`), API-Schlüssel gibt der Nutzer in der App ein (nur localStorage).
- Testen mit Playwright: `api.anthropic.com` per `page.route` mit einem SSE-Stream nachbilden, nie echten Schlüssel nutzen.
