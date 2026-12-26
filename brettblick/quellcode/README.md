# Brettblick

Stockfish schaut auf dein echtes Schachbrett und zeigt den besten Zug direkt auf den Feldern.
Läuft im Browser der Meta Quest 3 / 3S (WebXR), ohne Installation. Für Training und Analyse gedacht, nicht für gewertete Partien.

## Benutzen
1. Seite über **https** im Quest-Browser öffnen, Kamera erlauben, AR starten.
2. Grundstellung aufbauen und aufs Brett schauen. Die App findet es von selbst.
3. Den Kopf ein paar Sekunden langsam im Kreis bewegen. So misst sie die Lage genau aus, danach liegt jede Linie auf dem Brett. Beim nächsten Start geht es schneller.
4. Losspielen. Die App erkennt die Grundstellung von selbst, liest danach ständig mit und zeigt nach jedem Zug den nächsten Tipp. Die Live-Anzeige auf der Tafel sagt, was gerade fehlt (du ziehst gerade, zu hoch geschaut). Antippen oder Taste A/X liest sofort, **Live an** schaltet um. `node tests/live.mjs` spielt eine Partie ohne einen einzigen Knopfdruck.

Ist sich die App unsicher, fragt sie nach. Züge lassen sich auch antippen: erst Figur, dann Zielfeld.

## Grenzen
- Nach dem Matt geht es von selbst weiter: Zug zurücknehmen, neu aufstellen, auch mit getauschten Seiten oder schon gespielten Zügen.
- „Drehen“ auf der Tafel wechselt jederzeit zwischen Weiß und Schwarz. Dreht jemand das Brett auf dem Tisch um, merkt die App das nach ein paar Sekunden selbst.
- Im Zweifel ändert die App nichts. Verschwinden Figuren oder steht plötzlich vieles anders, fragt sie nach, denn oft liegt nur ein Arm darüber. Ein einzelner unerlaubter Zug wird nach ein paar ruhigen Sekunden übernommen.
- Gibt es eine neue Version (`version.json`), lädt sich die Seite selbst neu, nie während AR läuft. Nach dem Beenden zeigt sie einen Bericht für die Fehlersuche, der auf dem Headset bleibt.
- Rochade: Reihenfolge egal. Steht erst der König, wartet die App auf den Turm.
- Greifen mit bloßen Händen zählt über dem Brett nicht als Klick. Knöpfe auf der Tafel gehen weiter mit der Fingergeste.
- Hängt etwas (Kamera, Bildleser, Stockfish), startet dieser Teil von selbst neu. Verpasste Züge und eine neu aufgebaute Grundstellung erkennt die App ebenfalls. `node tests/special.mjs` prüft diese Fälle.
- Die App liest keine beliebige Stellung aus einem einzelnen Bild. Sie startet aus der Grundstellung oder einer von Hand eingegebenen Stellung und verfolgt ab dann die Züge.
- Bei sehr ähnlichen Farben (dunkle Figur auf dunklem Holz) fragt sie öfter nach.
- Beim Umwandeln nimmt die Kamera immer eine Dame an. Andere Figuren: Zug zurück, dann antippen.

## Aufbau
| Datei | Aufgabe |
|---|---|
| `src/main.js` | Ablauf, Controller, Tafel |
| `src/vision.js` | Gitter einrasten, Farben und Maserung lernen, Stellungen bewerten |
| `src/find-board.js` | Findet das Schachbrett von selbst im Kamerabild |
| `src/tracker.js` | Welcher legale Zug erklärt das Bild? |
| `src/reader.js` | Deutet ein Brettbild: schneller Blick und gründliches Suchen |
| `src/referee.js` | Schiedsrichter: führt die Partie und entscheidet, wann ein Bild als Zug gilt |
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
