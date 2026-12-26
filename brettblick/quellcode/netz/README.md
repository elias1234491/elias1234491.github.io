# Wie das Figuren-Netz entstanden ist

Zum Benutzen der App braucht man diesen Ordner nicht. Er zeigt, womit `src/eye-data.js` gemacht wurde.

Es sind zwei Netze:

- **Schnelles Netz** (`train.py`): schaut jedes der 64 Felder klein an (48×64 Bildpunkte) und sagt leer, welche Figur oder „verdeckt“. Damit prüft die App laufend jeden Zug.
- **Scharfes Netz** (`kind.py`): schaut nur Felder mit Figur an, dafür größer (64×96), und vergleicht alle Figuren eines Bretts miteinander. Damit liest die App eine ganze Stellung ab.

So geht es:

1. `mesh.py` macht aus freien 3D-Figuren `sets.json`. `gen.html` und `gen.mjs` stellen damit zufällige Bretter in verschiedene Zimmer und fotografieren sie (`syn/`). Tischbilder gehören nach `tex/`, Raumlicht nach `hdr/` (beides von Poly Haven).
2. `extract.mjs` und `extract2.mjs` schneiden mit `src/patch.js` die Felder für das schnelle und das scharfe Netz aus (`pat/` und `pat2/`), genau wie später die App. `syn` = gerechnet, `dop` = freie Fotos, `red` = Prüfbilder.
3. `train.py` übt mit `syn` und `dop` (Ergebnis `t1.pt`). `kind.py 12 k1.pt 4 2400 t1.pt` übt das scharfe Netz und fängt mit dem Wissen des schnellen an. Geprüft wird mit Fotos aus ChessReD (Figuren, die beim Üben nie dabei waren). ChessReD ist nicht für kommerzielle Nutzung freigegeben und dient deshalb nur zum Prüfen, nie zum Üben der mitgelieferten Gewichte.
4. `export.py t1.pt k1.pt ../src/eye-data.js` packt die Gewichte und das Rechenwerk `net.c` (WebAssembly) in eine Datei:
   `clang --target=wasm32 -O3 -msimd128 -ffast-math -fno-builtin -nostdlib -Wl,--no-entry -Wl,--export-dynamic -Wl,-z,stack-size=65536 -o net.wasm net.c`

Quellen und Lizenzen stehen im README eine Ebene höher.
