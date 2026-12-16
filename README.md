# CNC-CAM-Studio-MK1

Desktop-Programm (Windows-exe / Mac-App) für die **Fräsvorbereitung** und **Simulation** am eigenen Rechner,
passend zum [CNC-Dashboard-MK1](https://github.com/Scorch1262/CNC-Dashboard-MK1) für die SainSmart Genmitsu 3018-PROVer.

Du lädst eine STEP-Datei, erzeugst die Werkzeugwege, schaust dir den Materialabtrag in der Simulation an und
speicherst den **G-Code**. Das CNC-Dashboard auf dem Raspberry Pi liest die Datei ein und fräst sie ab.
Auf Wunsch schickt das Programm die Datei direkt in den Job-Speicher des Dashboards.

Es ist ein normales Programm mit eigenem Fenster, ohne Browser und ohne Internet.

![Simulation](docs/screenshot-simulation.png)

## Funktionen

**CAM (STEP → G-Code)**: derselbe Rechenkern wie im CNC-Dashboard, nur lokal auf dem PC

![CAM](docs/screenshot-cam.png)

- Liest STEP/STP, IGES und STL (OpenCascade als WebAssembly)
- Ausrichtung (welche Seite oben, Drehung um Z), Rohteil mit Überstand und Rand, Nullpunkt vorne links oder Mitte
- Planfräsen, Schruppen (mit Aufmaß, Konturgang, Rampe), Schlichten (3D, Schaft-/Kugel-/V-Fräser), **Bohren**, Kontur ausschneiden mit Haltestegen
- **Bohrer und Kontur-/Raspelfräser** (z. B. LPKF Contour Router) als eigene Werkzeugtypen – siehe [Bohren und Konturfräser](#bohren-und-konturfräser)
- Je Werkzeug eine G-Code-Datei. Schnittwerte aus den Material- und Werkzeugprofilen
- **Projekte** (`.camstudio`): Modell und alle Einstellungen in einer Datei speichern und später wieder öffnen

**Simulation (Materialabtrag)**

- Rohteil als Höhenkarte (bis ca. 1 Mio. Punkte, Raster ab 0,05 mm). Das Werkzeug (Schaft-, Kugel-, V-Fräser, Konturfräser, Bohrer mit Kegelspitze) trägt das Material Bahn für Bahn ab.
- Abspielen mit 1× bis 2000×, Schritt für Schritt, Schieberegler, „bis zum Ende“, Sprung zu jeder G-Code-Zeile
- Mehrere Dateien nacheinander auf demselben Rohteil (Werkzeugwechsel), passender Fräser je Datei
- Ansichten: **Material**, **Tiefe**, **Soll-Ist** (Vergleich mit dem Bauteil aus dem CAM: im Toleranzband / Restmaterial / Bauteil verletzt)
- **Prüfung** mit Zeilennummern zum Anklicken:
  - Eilgang (G0) im Material, Fräsen bei stehender Spindel, Schaft im Material (Tiefe größer als die Schneidenlänge)
  - Fahrt unter das Rohteil (Opferplatte), senkrechtes Eintauchen mit Schaftfräser
  - Bohrer fährt seitlich im Material (Bruchgefahr)
  - Verfahrweg größer als der Arbeitsbereich, S-Wert über $30, Vorschub über $110
  - Befehle, die GRBL 1.1 nicht kann (Bohrzyklen G81…, Radiuskorrektur G41/G42, M6/T …)
- Auswertung: Laufzeit, Fräsweg, Eilgangweg, abgetragenes Volumen, tiefster Punkt

![Soll-Ist-Vergleich](docs/screenshot-soll-ist.png)

- Funktioniert auch mit **fremdem G-Code** (z. B. aus Fusion 360, Estlcam). Das Rohteil wird dann aus dem Fräsbereich geschätzt und das Werkzeug aus den Profilen gewählt.

**Ausgabe**

- **Speichern …** mit „Speichern unter“-Dialog, mehrere Dateien auf einmal in einen Ordner. Dateiendung wählbar (.nc, .gcode, .ngc, .tap)
- **An Dashboard**: speichert die Datei im Job-Speicher des CNC-Dashboards (`/api/jobs`), auf Wunsch gleich geladen
- Mitgelieferte Profile: 24 Materialien wie im Dashboard, 24 Werkzeuge (10 Fräser wie im Dashboard, 3 Konturfräser, 11 Bohrer). Eigene Profile anlegen, importieren, exportieren und **mit dem Dashboard abgleichen** (holen/senden)
- **Eigene Werkzeugbibliothek**: Mitgelieferte Werkzeuge lassen sich einzeln oder alle auf einmal löschen (*Profile → Werkzeuge → Mitgelieferte löschen*), sodass nur noch eigene Werkzeuge zur Auswahl stehen. Sie werden nur ausgeblendet und lassen sich über *Wiederherstellen* jederzeit zurückholen. Tipp: Passende Werkzeuge vorher mit *Kopieren* als eigene übernehmen.
- **Maschinenwerte übernehmen**: Drehzahl, $30, $110/$112, sichere Höhe und Arbeitsbereich direkt aus dem Dashboard

## Installation

1. Unter **Releases** herunterladen:
   - Windows: `CNC-CAM-Studio-MK1-vX.Y.Z.exe`. Eine einzelne Datei, keine Installation nötig.
   - macOS: `CNC-CAM-Studio-MK1-vX.Y.Z-macOS.zip`. Entpacken, beim ersten Start Rechtsklick → *Öffnen* (die App ist nicht signiert).
2. Starten.

Windows braucht die **Microsoft Edge WebView2 Runtime**. Bei Windows 10/11 ist sie normalerweise schon vorhanden.
Fehlt sie, meldet das Programm das beim Start mit einem Link.

Eigene Profile und Einstellungen liegen im Ordner **`daten`** neben der exe (portabel). Ist der Ordner nicht
beschreibbar (z. B. unter *Programme*), liegen sie in `%APPDATA%\CNC-CAM-Studio-MK1`, auf dem Mac in
`~/Library/Application Support/CNC-CAM-Studio-MK1`.

## Ablauf

1. **CAM**: STEP-Datei hineinziehen, ausrichten, Rohteil und Material wählen, Bearbeitungen aktivieren, **Werkzeugwege berechnen**.
2. **Simulieren** (bzw. **Alle simulieren**): Der Reiter *Simulation* öffnet sich und spielt den Abtrag ab.
   Mit *Ende* (⏩) bis zum Schluss rechnen und dann *Prüfung* und *Soll-Ist* ansehen.
3. **Speichern …** oder **An Dashboard**.
4. Am Dashboard: Job laden, Werkzeug einspannen, Nullpunkt XY setzen, Z antasten, *Rahmen abfahren*, **START**.
   Bei mehreren Dateien nach jedem Werkzeugwechsel Z neu antasten.

Tasten in der Simulation: **Leertaste** Start/Pause · **→** nächste Bewegung · **Pos1** Anfang · **Ende** bis zum Schluss.

## Bohren und Konturfräser

**Werkzeugtypen** (*Profile → Werkzeuge → + Neues Profil → Typ*):

| Typ | Einsatz | Besonderheit |
|---|---|---|
| Schaftfräser | Planfräsen, Schruppen, Schlichten, Kontur | flache Stirn |
| Kugelfräser | 3D-Schlichten | runde Spitze |
| V-Fräser / Stichel | Gravieren, Schlichten | Spitzenwinkel, Spitzen-Ø |
| **Kontur-/Raspelfräser** | Kontur ausschneiden, Durchbrüche, Taschen | Kreuz-/Raspelverzahnung (z. B. LPKF Contour Router), wird wie ein Schaftfräser gerechnet |
| **Bohrer** | nur *Bohren* | Spitzenwinkel (118° HSS, 130° Platinenbohrer), Schneidenlänge = Spirallänge |

Mitgeliefert sind Konturfräser Ø1,0 und Ø2,0 mm (Bauart LPKF Contour Router) und Ø3,0 mm, Platinenbohrer
(VHM 130°) Ø0,6–3,0 mm und HSS-Bohrer (118°) Ø2–5 mm.

**Herstellerwerte**: Bei jedem Werkzeug lassen sich Drehzahl, Vorschub und Eintauch-/Bohrvorschub laut Hersteller
eintragen (0 = aus dem Materialprofil). Konturfräser und Platinenbohrer sind für Hochfrequenzspindeln
(20 000–60 000 U/min) gedacht. Das Programm rechnet die Vorschübe auf die Höchstdrehzahl der Fräse um
(gleicher Vorschub je Umdrehung), z. B. Konturfräser Ø1,0: 800 mm/min bei 48 000 U/min → 170 mm/min bei 10 000 U/min.

**Bearbeitung „Bohren“** (im CAM zwischen Schlichten und Kontur):

- Erkennt runde Bohrungen im Teil – Durchgangsbohrungen, Sacklöcher und Senkungen, auch auf tieferen Absätzen.
  Durchmesser und Mitte stammen bei STEP/IGES exakt aus der Zylinderfläche, bei STL aus den Punkten der Bohrungswand.
- **Automatisch**: Jede Bohrung bekommt den passenden Bohrer aus der Bibliothek (Ø ± Toleranz, Standard ±0,1 mm).
  Je Durchmesser zählt ein Bohrer: eigene zuerst, bei Platinenmaterial der Platinenbohrer, sonst der HSS-Bohrer.
  Je Bohrer entsteht eine eigene Datei (`…_drill-D1.nc`), kleine Bohrer zuerst. Alternativ einen festen Bohrer wählen.
- Bohren nur senkrecht, mit **Spanbruch** (Zustellung × Ø, danach Rückzug über das Material) und Durchbohren um
  Spitzenlänge + Zugabe bei Durchgangsbohrungen. Bei Sacklöchern fährt die Spitze bis zum Grund.
- Optional werden größere Bohrungen mittig vorgebohrt. Bohrungen ohne passenden Bohrer werden gemeldet.
- **Gebohrte Löcher beim Konturschnitt auslassen**: Die Kontur fräst nur noch Außenkontur und Durchbrüche, die nicht gebohrt wurden.
- Erkannte Bohrungen erscheinen in der Vorschau als Kreis (türkis = Bohrer zugeordnet, gelb = kein passender Bohrer).
- Bohrer lassen sich in Fräsbearbeitungen nicht auswählen. Die Simulation bildet die Kegelspitze ab und meldet,
  wenn ein Bohrer seitlich durchs Material fährt.

GRBL 1.1 kennt keine Bohrzyklen (G81/G83), deshalb wird jeder Bohrhub als einfache G0/G1-Bewegung ausgegeben.

## Zusammenspiel mit dem CNC-Dashboard

Der erzeugte G-Code entspricht genau dem, was das CAM des Dashboards selbst erzeugt:

```
(CNC-CAM-Studio-MK1 v1.2.0 – teil.stp)
(Datei 1/2 – Werkzeug: Schaftfräser 3,175 mm 2-Schneider, D=3.175 mm)
(Werkzeugdaten: typ=flat d=3.175 schneiden=2 schneide=12 winkel=0 spitze=0)
(Teillage: x=5 y=5 oben=-1 masse=60x40x12 lage=+Z/0)
(Material: MDF)
(Rohteil: 70 x 50 x 14 mm, Nullpunkt: Oberkante Rohteil, vorne links)
(Bearbeitungen: Planfräsen, Schruppen)
G21 G90 G94 G17
G54
G0 Z5
M3 S1000
G4 P3
…
M5
G0 X0 Y0
M2
```

- Millimeter, absolut, Nullpunkt G54 mit **Z0 = Oberkante Rohteil**, Spindel über `M3 S…` (umgerechnet mit $30 und der max. Drehzahl)
- Keine Werkzeugwechsel-Befehle: Je Werkzeug gibt es eine eigene Datei.
- Die Kommentarzeilen ignoriert GRBL. Die Simulation liest daraus Rohteil, Fräser und Teillage, damit eine gespeicherte Datei später wieder genauso simuliert werden kann.
- Die Verbindung zum Dashboard läuft über dessen vorhandene REST-API (Port 8096). Am Dashboard muss dafür nichts geändert werden.
- Werkzeugnamen mit Klammern stehen im G-Code in eckigen Klammern, weil GRBL keine verschachtelten Kommentare liest.
- Beim Abgleich der Profile werden Bohrer und Konturfräser mit übertragen. Das CAM des Dashboards selbst kennt diese
  Werkzeugtypen nicht – Bohrdateien daher im CAM-Studio erzeugen.

## Grenzen

- 3 Achsen, nur von oben. Die Höhenkarte bildet keine Hinterschneidungen ab.
- Die Laufzeit ist eine Schätzung ohne Beschleunigungsrampen (+15 % Zuschlag wie im Dashboard).
- Bohrungserkennung nur für senkrechte, runde Bohrungen von oben; sehr kleine Bohrungen brauchen ein feines Raster (Ø ab etwa 3,5 × Raster).
- Bögen in G18/G19 und Bohrzyklen werden als Fehler gemeldet, aber nicht simuliert (GRBL 1.1 kann keine Bohrzyklen).
- Die Profilwerte sind **Richtwerte**. Neues Material oder neuen Fräser zuerst mit einem Testschnitt ausprobieren.

## Selbst bauen

**GitHub Actions** baut bei jedem Push die Windows-exe, die Mac-App und das Offline-Build-Kit (unter *Actions → Artefakte*).
Bei einem Tag `v*` entsteht automatisch ein Release:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

**Lokal**:

```bash
pip install -r requirements-build.txt
python build.py                     # → dist/CNC-CAM-Studio-MK1.exe bzw. .app
```

**Ohne Internet**: siehe [offline-build-kit/README.md](offline-build-kit/README.md).

## Entwicklung & Tests

```bash
pip install -r requirements.txt pytest
python run.py                       # Programmfenster
python run.py --browser             # zum Entwickeln im Standard-Browser
python -m pytest -q tests           # Backend, Profile, Dashboard-Verbindung (nachgebildetes Dashboard)
node tests/cam_test.js              # CAM: STEP → G-Code
node tests/sim_test.mjs             # Simulation: Abtrag, Kollisionen, Soll-Ist-Vergleich
node tests/drill_test.mjs           # Bohren: Bohrungen erkennen, Bohrer zuordnen, Konturfräser, Simulation
```

`CAM_STUDIO_DASHBOARD=http://<pi>:8096 python -m pytest -q tests -k dashboard` prüft gegen ein echtes Dashboard
(legt dort eine Testdatei `camstudio_test.nc` und ein Testmaterial an).

## Aufbau

```
run.py                             Start
build.py                           PyInstaller-Bau (exe / app)
cam_studio/main.py                 Programmfenster (pywebview: WebView2 / WebKit)
cam_studio/server.py               lokaler Programmkern (nur 127.0.0.1, mit Sitzungs-Token)
cam_studio/dashboard.py            Verbindung zum CNC-Dashboard (REST)
cam_studio/store.py                Einstellungen, Material- und Werkzeugprofile
cam_studio/defaults/               mitgelieferte Profile (wie im Dashboard)
cam_studio/static/js/cam-worker.js CAM-Rechenkern (aus dem Dashboard, ergänzt)
cam_studio/static/js/sim-engine.js Simulationskern (G-Code lesen, Höhenkarte, Prüfungen)
cam_studio/static/js/sim.js        Simulation: 3D-Anzeige, Abspielen, Auswertung
cam_studio/static/js/cam.js        CAM-Oberfläche, Speichern, Senden, Projekte
offline-build-kit/                 Bau ohne Internet
tests/                             Tests + Test-STEP-Datei
```

## Drittanbieter

- [three.js](https://threejs.org): MIT-Lizenz (`cam_studio/static/vendor/license.three.txt`)
- [occt-import-js](https://github.com/kovacsv/occt-import-js) mit [Open CASCADE Technology](https://dev.opencascade.org): LGPL-2.1 (`cam_studio/static/vendor/license.occt*.txt`)
- [pywebview](https://pywebview.flowrl.com): BSD-Lizenz · [Flask](https://flask.palletsprojects.com): BSD-Lizenz
