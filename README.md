# Kalorien-Coach 🌱

Eine kleine Web-App zum sanften Kalorien-Tracking – mit einem Claude-Coach, der Essen und Sport aus Text oder Fotos schätzt, alles einträgt und freundlich, aber ehrlich begleitet. Gedacht für Dani und Nina.

**Aufbau**

| Teil | Wo | Aufgabe |
|---|---|---|
| Oberfläche (`public/`) | Cloudflare (statische Dateien) | Mobile-first Web-App: Coach-Chat, Übersicht, Protokoll, Profil. Lässt sich am Handy zum Home-Bildschirm hinzufügen. |
| Server (`worker/worker.js`) | Cloudflare Workers (kostenloser Plan) | Anmeldung, Datenspeicher (KV), Verbindung zu Claude. Hier liegt der API-Schlüssel – nie im Repository. |
| Konfiguration (`wrangler.jsonc`) | Repository | Sagt Cloudflare, was veröffentlicht wird, und verbindet den Speicher `DB`. |
| Claude | Anthropic API | Schätzt Kalorien/Eiweiß, coacht, schreibt den Wochenrückblick |

Oberfläche und Server laufen unter **einer** Adresse (`https://kalorien-coach.<konto>.workers.dev`). Cloudflare ist mit diesem Repository verbunden: Jeder Push auf `main` wird automatisch veröffentlicht.

Die Gesundheitsdaten liegen **nicht** auf GitHub, sondern geschützt im Cloudflare-Speicher. Jede Person sieht nur ihre eigenen Daten (Name + PIN).

---

## Einrichtung

### 1. Anthropic-API-Schlüssel

1. In der **Claude Console** auf <https://platform.claude.com> anmelden oder registrieren (eigenes Konto, unabhängig vom Claude-Abo).
2. Unter **Billing** Guthaben (Prepaid) aufladen. Abgerechnet wird nach Verbrauch.
3. Unter **Limits** ein Monatslimit setzen (z. B. 10 €).
4. Unter **Settings → API keys** auf **Create key** klicken und den Schlüssel kopieren (beginnt mit `sk-ant-…`). Er wird nur einmal angezeigt und gehört nur in Cloudflare (Schritt 3) und in einen Passwort-Manager.

### 2. Cloudflare (erledigt am 8.12.2026)

- Kostenloses Konto auf <https://dash.cloudflare.com>
- KV-Speicher `kalorien-coach-db` angelegt (ID steht in `wrangler.jsonc`)
- Worker `kalorien-coach` mit diesem GitHub-Repository verbunden – Build command: leer, Deploy command: `npx wrangler deploy`, Root directory: `/`

### 3. Geheimnisse eintragen

Cloudflare → *Workers & Pages* → `kalorien-coach` → *Settings → Variables and Secrets → Add*. Alle drei als Typ **Secret**:

| Name | Wert |
|---|---|
| `ANTHROPIC_API_KEY` | der Schlüssel aus Schritt 1 |
| `TOKEN_SECRET` | eine lange, zufällige Zeichenkette (z. B. 40 Zeichen aus dem Passwort-Generator) |
| `USERS` | `{"dani":"PIN-für-Dani","nina":"PIN-für-Nina"}` – Namen klein, PINs frei wählbar (mind. 6 Ziffern empfohlen) |

Optional (Typ Text): `MODEL` (Standard `claude-sonnet-5-5`), `MODEL_EINFACH` (Standard `claude-haiku-5-5`), `SPARMODUS` (`aus` = immer `MODEL`), `DAILY_LIMIT` (Nachrichten pro Person und Tag, Standard `80`).

Danach unter *Deployments* einmal **Retry build** bzw. neu deployen, damit die Secrets sicher aktiv sind.

### 4. Testen

Die Adresse unter *Overview → Domains* öffnen (z. B. `https://kalorien-coach.<konto>.workers.dev`), mit einem Namen aus `USERS` und der PIN anmelden, die Einrichtung durchklicken und dem Coach eine erste Nachricht schicken.

---

## Für Dani und Nina

1. Den Link von Max öffnen (`https://kalorien-coach.<konto>.workers.dev`).
2. Mit dem Namen (`dani` bzw. `nina`) und der PIN von Max anmelden.
3. Die kurze Einrichtung ausfüllen (Alter, Größe, Gewicht, Alltag, Ziel).
4. **Tipp fürs Handy:** iPhone: in Safari *Teilen → Zum Home-Bildschirm*. Android: im Chrome-Menü *Zum Startbildschirm hinzufügen*. Dann öffnet sich der Coach wie eine richtige App, mit eigenem Symbol.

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

### Kosten sparen

- **Prompt-Caching:** Die festen Coach-Anweisungen und die Werkzeuge werden bei Anthropic zwischengespeichert. Wiederholtes Lesen kostet nur ca. 10 %. Auch die Werkzeug-Runden einer Antwort lesen Verlauf und Nachricht aus dem Cache.
- **Kürzerer Verlauf:** Claude bekommt nur die letzten 10 Chat-Nachrichten. Alles Wichtige steht ohnehin in den gespeicherten Einträgen und Notizen.
- **Sparmodus (Standard: an):** Einfache Einträge ohne Foto und ohne Frage („2 Brötchen mit Ei“, „77,1 und 22,3“) beantwortet `MODEL_EINFACH` (Haiku). Fotos, Fragen, Gefühle, Korrekturen, Gesundheit, Zyklus, Wochenrückblick und die ersten Nachrichten bleiben bei `MODEL` (Sonnet). Ist Haiku nicht erreichbar, springt automatisch Sonnet ein.
- **Ausschalten:** Variable `SPARMODUS` = `aus` → immer Sonnet. Die Prüfseite `/api/health` zeigt, ob der Sparmodus an ist.

### Nutzung pro Person

Unter `/nutzung.html` siehst du Kosten, Nachrichten, Haiku-Anteil und Cache-Anteil pro Person (heute, 7 Tage, 30 Tage, Balken für die letzten 14 Tage). Geschützt mit dem Secret `ADMIN_PIN` (in Cloudflare unter Runtime-Secrets anlegen). Die Kosten sind aus den Token geschätzt (Preise in `PREISE` in `worker/worker.js`); maßgeblich ist die Cost-Seite der Claude Console. Die Zahlen liegen in KV unter `nutzung:<datum>:<person>` und verfallen nach gut einem Jahr.

## Daten

- Unter *Profil → Meine Daten herunterladen* bekommt jede ihre Daten als JSON-Datei.
- Alle Daten liegen im KV-Speicher unter `state:<name>` und lassen sich im Cloudflare-Dashboard einsehen oder löschen.

## Wenn etwas hakt – Fehlercodes

Die App zeigt Fehler als verständliche Meldung mit einem kleinen **Fehlercode**. Damit weißt du (Max), wo du schauen musst:

| Code | Bedeutung | Was tun |
|---|---|---|
| `NETZ` | Keine Internetverbindung | Verbindung prüfen, nochmal senden |
| `TIMEOUT` | Antwort dauerte über 90 Sekunden | Nochmal senden |
| `CLAUDE_UEBERLASTET`, `CLAUDE_LIMIT` | Claude ist kurz überlastet | 1–2 Minuten warten |
| `CLAUDE_SCHLUESSEL` | API-Schlüssel ungültig oder gelöscht | `ANTHROPIC_API_KEY` bei Cloudflare neu setzen |
| `CLAUDE_GUTHABEN` | Guthaben aufgebraucht | Auf platform.claude.com aufladen |
| `CLAUDE_MODELL` | Modellname falsch | Variable `MODEL` prüfen oder löschen |
| `CLAUDE_WORKSPACE` | Schlüssel mit „Scope: Organization“ braucht eine Workspace-ID | Secret `ANTHROPIC_WORKSPACE_ID` setzen (ID aus der Claude Console unter *Workspaces*) oder einen Schlüssel mit Workspace-Scope anlegen |
| `CLAUDE_400` | Claude hat die Anfrage abgelehnt | Der Text nach dem Code nennt den genauen Grund |
| `SETUP_TOKEN`, `SETUP_API` | Secret fehlt | Unter *Runtime variables and secrets* eintragen |
| `SETUP_AI` | Workers-AI-Binding fehlt | `"ai": { "binding": "AI" }` in `wrangler.jsonc` |
| `SPRACHE_FEHLER` | Whisper gerade nicht erreichbar | wird automatisch wiederholt |
| `SETUP_ADMIN` | Secret `ADMIN_PIN` fehlt | In Cloudflare als Runtime-Secret anlegen |
| `HTTP429` | Tageslimit pro Person erreicht | `DAILY_LIMIT` erhöhen oder bis morgen warten |
| `SERVER` | Unerwarteter Fehler | Cloudflare → Worker → *Observability/Logs* ansehen |

Schnellcheck der Einrichtung: `https://kalorien-coach.max-hirschl.workers.dev/api/health`

## Spracheingabe

Die App nimmt selbst auf (`public/stimme.js`) und lässt den Text auf dem Server mit **Whisper** (Cloudflare Workers AI, `@cf/openai/whisper-large-v3-turbo`) erkennen. Die Spracherkennung des Browsers wird nicht mehr genutzt – die brach auf dem iPhone bei Pausen ab und ging vom Home-Bildschirm aus oft gar nicht.

- 🎤 antippen und frei sprechen, auch mit langen Denkpausen. Aufgenommen wird, bis man auf ✓ tippt (max. 15 Min.). ✕ verwirft die Aufnahme.
- Die Aufnahme wird an Sprechpausen in Stücke von ca. 8–30 s geschnitten. Jedes Stück wird sofort umgeschrieben, der Text erscheint also schon beim Sprechen.
- Jedes Stück liegt im Handy (IndexedDB), bis der Text da ist. Bei Netz- oder Serverproblemen wird automatisch wiederholt, auch nach dem Neuladen der App.
- Reine Stille wird nicht verschickt; typische Whisper-Fehltexte („Untertitel im Auftrag …“) werden herausgefiltert.
- Kosten: ca. 0,0005 $ pro Minute, das kostenlose Tageskontingent von Workers AI reicht locker. Die Minuten stehen in der Nutzungsübersicht.
- Einrichtung: nur das Binding `"ai": { "binding": "AI" }` in `wrangler.jsonc` (ist drin). Die Prüfseite zeigt `spracherkennung_bereit`.
- Gibt es kein Mikrofon-Recht im Browser, fällt die App auf die alte Browser-Spracherkennung bzw. das Tastatur-Mikrofon zurück.

## Neue Version ausliefern

Vor jedem Push `node tools/version.mjs` ausführen. Das zählt die Version in `public/version.json`, `app.js` und `index.html` hoch. Geöffnete Apps (auch vom Home-Bildschirm oder Lesezeichen) prüfen beim Öffnen und Zurückkehren `version.json` und laden sich dann selbst neu. Der Entwurf im Textfeld wird vorher gespeichert und bleibt erhalten.
