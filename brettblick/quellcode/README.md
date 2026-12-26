# Brettblick

Stockfish schaut auf dein echtes Schachbrett und zeigt den besten Zug direkt auf den Feldern.
Läuft im Browser der Meta Quest 3 / 3S (WebXR), ohne Installation. Für Training und Analyse gedacht, nicht für gewertete Partien.

## Benutzen
1. Seite über **https** im Quest-Browser öffnen, Kamera erlauben, AR starten.
2. Controller-Spitze an eine Ecke der 64 Felder halten, Zeigefinger-Knopf drücken, zur gegenüberliegenden Ecke ziehen, loslassen.
3. Grundstellung aufbauen, **Analysieren** drücken und einmal prüfen, ob das Gitter im Kamerabild sitzt.
4. Losspielen. Die Automatik schaut alle 2 Sekunden nach und zeigt nach jedem Zug den nächsten Tipp. Sie lässt sich auf der Tafel ausschalten; **Analysieren** oder Taste A/X liest sofort.

Ist sich die App unsicher, fragt sie nach. Züge lassen sich auch antippen: erst Figur, dann Zielfeld.

## Grenzen
- Die App liest keine beliebige Stellung aus einem einzelnen Bild. Sie startet aus der Grundstellung oder einer von Hand eingegebenen Stellung und verfolgt ab dann die Züge.
- Bei sehr ähnlichen Farben (dunkle Figur auf dunklem Holz) fragt sie öfter nach.
- Beim Umwandeln nimmt die Kamera immer eine Dame an. Andere Figuren: Zug zurück, dann antippen.

## Aufbau
| Datei | Aufgabe |
|---|---|
| `src/main.js` | Ablauf, Controller, Tafel |
| `src/vision.js` | Gitter einrasten, Farben und Maserung lernen, Stellungen bewerten |
| `src/tracker.js` | Welcher legale Zug erklärt das Bild? |
| `src/camera-model.js` | Kameralage im Headset, stellt sich am Brett selbst nach |
| `src/engine.js` | Stockfish 19 Lite (WASM) |

Der Ordner ist die fertige Website (braucht https). `npm run build` packt alles in eine Datei, `brettblick.html`, die sich auch direkt vom Gerät öffnen lässt.

## Entwickeln
`npm install`, dann `npm start` (http://localhost:8080). `npm test` spielt den Ablauf im simulierten Headset durch (braucht Playwright).

## Lizenz
GPL-3.0, weil Stockfish enthalten ist. Weitere Lizenzen liegen in `vendor/`.

## Kamera freigeben

Die Quest erlaubt dem Browser zuerst nur „Virtuelle Kameras“. Zum Brettsehen braucht die App die **Headset-Kameras** (Headset cameras), entweder im Kamera-Fenster anhaken oder später unter Einstellungen > Datenschutz und Sicherheit > Browser einschalten. Nur Quest 3 und 3S.

Ohne Kamera geht es auch: Figur antippen, dann das Zielfeld. Das klappt auf dem echten Brett, mit gedrückter Taste ziehen, mit der Controller-Spitze berühren oder auf dem kleinen Brett der Tafel. `node tests/tap.mjs` prüft alle diese Wege.
