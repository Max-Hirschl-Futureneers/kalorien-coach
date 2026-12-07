# Kalorien-Coach 🌱

Eine kleine Web-App zum sanften Kalorien-Tracking – mit einem Claude-Coach, der Essen und Sport aus Text oder Fotos schätzt, alles einträgt und freundlich, aber ehrlich begleitet. Gedacht für Dani und Nina.

**Aufbau**

| Teil | Wo | Aufgabe |
|---|---|---|
| Web-App (`index.html`, `app.js`, `style.css`, `config.js`) | GitHub Pages | Oberfläche im Browser: Coach-Chat, Übersicht, Protokoll, Profil |
| Server (`worker/worker.js`) | Cloudflare Workers (kostenlos) | Anmeldung, Datenspeicher (KV), Verbindung zu Claude. Hier liegt der API-Schlüssel – nie im Repository. |
| Claude | Anthropic API | Schätzt Kalorien/Eiweiß, coacht, schreibt den Wochenrückblick |

Die Gesundheitsdaten liegen **nicht** auf GitHub, sondern geschützt im Cloudflare-Speicher. Jede Person sieht nur ihre eigenen Daten (Name + PIN).

---

## Einrichtung (einmalig, ca. 15–20 Minuten)

### 1. Anthropic-API-Schlüssel

1. In der **Claude Console** auf <https://platform.claude.com> anmelden oder registrieren (früher console.anthropic.com; eigenes Konto, unabhängig vom Claude-Abo).
2. Unter **Billing** Guthaben (Prepaid) aufladen. Abgerechnet wird nach Verbrauch.
3. Unter **Limits** ein Monatslimit setzen (z. B. 10 €), damit nichts aus dem Ruder läuft.
4. Unter **Settings → API keys** auf **Create key** klicken, Namen vergeben (z. B. `kalorien-coach`) und den Schlüssel kopieren (beginnt mit `sk-ant-…`). Er wird nur einmal angezeigt.

### 2. Server bei Cloudflare

1. Kostenloses Konto auf <https://dash.cloudflare.com> anlegen.
2. **Speicher anlegen:** *Storage & Databases → Workers KV → Create* – Name: `kalorien-coach-db`.
3. **Worker anlegen:** *Workers & Pages → Create → Create Worker* – Name: `kalorien-coach` → *Deploy*.
4. **Code einfügen:** Beim neuen Worker auf *Edit code* klicken, den gesamten Inhalt von [`worker/worker.js`](worker/worker.js) hineinkopieren (alten Code ersetzen) → *Deploy*.
5. **Speicher verbinden:** Worker → *Settings → Bindings → Add → KV namespace*
   - Variable name: `DB`
   - KV namespace: `kalorien-coach-db`
6. **Geheimnisse und Einstellungen:** Worker → *Settings → Variables and Secrets → Add*

   | Name | Typ | Wert |
   |---|---|---|
   | `ANTHROPIC_API_KEY` | Secret | der Schlüssel aus Schritt 1 |
   | `TOKEN_SECRET` | Secret | eine lange, zufällige Zeichenkette (z. B. 40 beliebige Buchstaben und Zahlen) |
   | `USERS` | Secret | `{"dani":"PIN-für-Dani","nina":"PIN-für-Nina"}` – Namen klein schreiben, PINs frei wählbar (mind. 6 Ziffern empfohlen) |
   | `ALLOWED_ORIGIN` | Text | `https://max-hirschl-futureneers.github.io` |
   | `MODEL` | Text (optional) | Standard ist `claude-sonnet-5-5`; günstiger: `claude-haiku-5-5` |
   | `DAILY_LIMIT` | Text (optional) | Nachrichten pro Person und Tag, Standard `80` |

7. Die Adresse des Workers kopieren (steht oben, z. B. `https://kalorien-coach.DEINNAME.workers.dev`).

### 3. Web-App mit dem Server verbinden

In [`config.js`](config.js) die Worker-Adresse eintragen:

```js
window.COACH_CONFIG = {
  API_URL: "https://kalorien-coach.DEINNAME.workers.dev",
};
```

(Direkt auf GitHub: Datei öffnen → Stift-Symbol → ändern → *Commit changes*. Oder Claude die Adresse schicken.)

### 4. GitHub Pages einschalten

Repository → *Settings → Pages* → *Build and deployment*: Source **Deploy from a branch**, Branch **main**, Ordner **/ (root)** → *Save*.

Nach 1–2 Minuten ist die App erreichbar unter:
**<https://max-hirschl-futureneers.github.io/kalorien-coach/>**

### 5. Testen

Die Adresse öffnen, mit einem Namen aus `USERS` und der PIN anmelden, die Einrichtung durchklicken und dem Coach eine erste Nachricht schicken.

---

## Für Dani und Nina

1. Link öffnen: <https://max-hirschl-futureneers.github.io/kalorien-coach/>
2. Mit dem Namen (`dani` bzw. `nina`) und der PIN von Max anmelden.
3. Die kurze Einrichtung ausfüllen (Alter, Größe, Gewicht, Alltag, Ziel).
4. **Tipp fürs Handy:** Im Browser *Teilen → Zum Home-Bildschirm* – dann sieht die App aus wie eine richtige App.

**So trackst du:**
- Morgens nach dem Aufstehen wiegen und dem Coach das Gewicht schicken.
- Über den Tag schreiben, was du gegessen und getrunken hast – gern mit Uhrzeit, oder einfach ein Foto 📷.
- Bewegung mit Dauer und Intensität: „1 h spazieren“, „45 Min. Yoga, ruhig“.
- Etwas falsch geschätzt? Einfach dem Coach sagen.
- In der **Übersicht** gibt es Wochenschnitt, Verlauf und einen sanften **Wochenrückblick** – inklusive einer freundlichen Antwort an den inneren Kritiker.

---

## Wie gerechnet wird

- **Grundumsatz** nach Mifflin-St Jeor (Frauen: 10 × kg + 6,25 × cm − 5 × Alter − 161).
- **Alltagsverbrauch** = Grundumsatz × 1,2 (sitzend) / 1,3 (gemischt) / 1,4 (viel auf den Beinen).
- **Sport** wird nur zu 70 % angerechnet, weil Schätzungen meist zu hoch liegen.
- **Ziel-Bilanz laut Rechnung:** Abnehmen −350 bis −550 kcal, Halten −100 bis −250 kcal. Die Aufnahme soll nie unter ca. 1.200 kcal bzw. 95 % des Grundumsatzes fallen – bei kleinen Werten wird das Defizit automatisch kleiner.
- **Eiweiß:** 1,4–1,7 g pro kg Körpergewicht.
- Bewertet wird der **7-Tage-Schnitt**, nicht der einzelne Tag.

## Sicherheit und Kosten

- Der API-Schlüssel liegt nur als Secret beim Cloudflare-Worker, nie im Browser oder im Repository.
- Anmeldung mit Name und PIN; nach falscher PIN wird kurz gebremst.
- Pro Person gilt ein Tageslimit (`DAILY_LIMIT`), zusätzlich schützt das Monatslimit in der Anthropic-Console.
- Fotos werden im Browser verkleinert und nur zur Auswertung an Claude geschickt, nicht gespeichert.

## Daten

- Unter *Profil → Meine Daten herunterladen* bekommt jede ihre Daten als JSON-Datei.
- Alle Daten liegen im KV-Speicher unter `state:<name>` und lassen sich im Cloudflare-Dashboard einsehen oder löschen.
