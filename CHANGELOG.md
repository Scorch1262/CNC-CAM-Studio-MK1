# Änderungen

## v1.1.0 – 2026-12-12
- Werkzeugbibliothek: Mitgelieferte Werkzeuge lassen sich einzeln oder alle auf einmal löschen („Mitgelieferte löschen“), um nur mit eigenen Werkzeugen zu arbeiten
- Gelöschte mitgelieferte Werkzeuge werden nur ausgeblendet (Datei `tools_ausgeblendet.json` im Datenordner) und lassen sich einzeln oder alle wiederherstellen
- Leere Werkzeugbibliothek: Hinweis im Reiter Profile, Platzhalter in der CAM-Werkzeugauswahl, verständliche Fehlermeldung beim Berechnen
- Eigene Werkzeuge in der CAM-Auswahl mit ★ markiert
- Import: Werkzeuge mit dem Namen eines gelöschten mitgelieferten Werkzeugs werden als eigene übernommen

## v1.0.0 – 2026-12-12
- Erste Version: eigenständiges Programm (Windows-exe, Mac-App) für Fräsvorbereitung und Simulation zum CNC-Dashboard-MK1
- CAM mit dem Rechenkern des Dashboards: STEP/IGES/STL, Ausrichtung, Rohteil, Planfräsen, Schruppen, Schlichten, Kontur mit Haltestegen
- G-Code speichern (Dialog, mehrere Dateien in einen Ordner) und direkt an das CNC-Dashboard senden (optional gleich laden)
- Projekte (.camstudio) mit Modell und allen Einstellungen
- Simulation: Materialabtrag als Höhenkarte für Schaft-, Kugel- und V-Fräser, Abspielen 1×–2000×, Zeilensprung, mehrere Dateien nacheinander
- Prüfung: Eilgang im Material, Spindel aus, Schaft im Material, Fahrt unter das Rohteil, Arbeitsbereich, GRBL-1.1-Befehle
- Soll-Ist-Vergleich mit dem Bauteil (Toleranzband, Restmaterial, Verletzung)
- Profile wie im Dashboard, Import/Export, Abgleich mit dem Dashboard, Maschinenwerte vom Dashboard übernehmen
- GitHub Actions: Tests, Windows-exe, Mac-App, Offline-Build-Kit, Release bei Tag
