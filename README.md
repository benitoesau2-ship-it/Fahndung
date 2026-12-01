# Fahndung

Web-App für eine Verfolgungsjagd mit Auto, Fahrrad und zu Fuß: Ein Team flieht, alle anderen jagen.
Das Handy des gejagten Teams schickt automatisch seinen GPS-Standort an alle Jäger – anfangs im eingestellten Takt (z. B. alle 20 Min.), gegen Spielende und nahe am Ziel immer öfter, bis alle 3 Min.

**Funktionen:** Spielcode und Einladungslink, Vorsprung, automatische GPS-Meldungen mit Ortsnamen,
Karte mit Fluchtspur, Entfernungsanzeige für Jäger, geteilte Jägerpositionen, Joker, Team-Chats,
„Gefasst!“ mit Bestätigung, Live-Standort für die Jäger, solange das gejagte Team außerhalb des Spielfelds ist,
Grenzgänger-Joker (einmal 10 Min. außerhalb ohne Live-Ping), Radar-Joker (einmal die Jäger orten),
Jäger-Joker (Sofortortung, Live-Blick 3 Min., Heiß-Kalt 5 Min.), installierbar auf dem Homescreen.

## Einrichten (einmalig, ca. 10 Minuten)

### 1. Firebase (gemeinsamer Spielstand, kostenlos)
1. Auf <https://console.firebase.google.com> ein Projekt anlegen (Google Analytics kann aus bleiben).
2. **Build → Firestore Database → Datenbank erstellen**, Standort `europe-west3 (Frankfurt)`, Modus „Produktion“.
3. Im Tab **Regeln** den Inhalt von `firestore.rules` einfügen und **Veröffentlichen**.
4. **Projekteinstellungen → Allgemein → Meine Apps → Web-App (`</>`) hinzufügen**. Die angezeigten Werte
   `apiKey`, `authDomain`, `projectId` und `appId` in `config.js` eintragen.

### 2. Hosting über GitHub Pages
1. Diesen Ordner in ein GitHub-Repository pushen.
2. **Settings → Pages → Source: Deploy from a branch → `main` / `(root)`**.
3. Nach ein bis zwei Minuten läuft die App unter `https://<name>.github.io/<repo>/`.

GPS funktioniert im Browser nur über HTTPS – GitHub Pages liefert das automatisch.

## Spielfelder
- Alle Spielfelder liegen im Ordner `felder/`: je eine KML-Datei plus ein Eintrag in `felder/index.json`
  (`id`, `name`, `file`). Die Spielleitung wählt das Feld beim Anlegen oder in der Lobby.
- Eine KML-Datei enthält: **ein Polygon** (Spielfeldgrenze), optional **eine Linie, deren Name mit „ZIEL“ beginnt**
  (Ziel-Linie), weitere Linien (z. B. verbotene Straßen, nur zur Anzeige) und **einen Punkt** (Startpunkt).
- Ist „Ziel-Linie erreicht = Sieg“ an, gewinnen die Gejagten, sobald ihr GPS bis auf etwa 30–60 m an der Ziel-Linie ist.

## Spielleitung und Codes
- Wer ein Spiel anlegt, ist **Spielleitung** und spielt nicht mit. Die Spielleitung bekommt einen
  **Code für die Jäger** und einen **Code für die Gejagten** (je 6 Zeichen) und verteilt sie.
  Wer mit einem Code beitritt, hat automatisch die passende Rolle.
- Der **Spielleitungs-Link** ist der Schlüssel zur Leitung: Wer ihn hat, ist Spielleitung. Gut aufheben,
  nicht weitergeben. Damit kommt man auch auf einem anderen Gerät wieder rein.
- Die Spielleitung sieht alle Standorte und Joker live, beide Team-Chats, kann Durchsagen schicken,
  Spieler verschieben oder entfernen, Codes erneuern, einen Streit um „Gefasst!“ entscheiden und das Spiel beenden.
- **Nach diesem Update `firestore.rules` neu in der Firebase-Konsole veröffentlichen** (neue Sammlung `codes`),
  sonst kann kein neues Spiel angelegt werden.

## Wichtig beim Spielen
- **App offen lassen:** Browser dürfen im Hintergrund oder bei gesperrtem Bildschirm kein GPS senden.
  Die App hält das Display wach, solange sie offen ist. Ist eine Meldung fällig, während die App zu war,
  wird sie beim Öffnen sofort nachgeholt – bis dahin sehen die Jäger „überfällig“.
- **Zum Homescreen hinzufügen** (Safari: Teilen → Zum Home-Bildschirm; Chrome: Menü → App installieren).
- Ortsnamen kommen von OpenStreetMap (Nominatim). Ohne Netz wird die Koordinate gemeldet.
- Die Regeln in `firestore.rules` sind für Spiele unter Freunden gedacht: Wer einen Spielcode kennt,
  kann mitlesen und mitspielen.

## Ohne Firebase
Solange `config.js` leer ist, läuft die App im Demo-Modus nur im aktuellen Tab – praktisch zum Ausprobieren.
