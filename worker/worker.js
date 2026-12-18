// Kalorien-Coach – Cloudflare Worker
// Hält den Anthropic-API-Schlüssel geheim, speichert die Daten (KV) und spricht mit Claude.
//
// Bindings / Secrets (siehe README):
//   DB                 KV-Namespace
//   ANTHROPIC_API_KEY  Secret
//   TOKEN_SECRET       Secret (beliebige lange Zufallszeichenkette)
//   USERS              Secret, JSON: {"dani":"PIN","nina":"PIN"}
//   ALLOWED_ORIGIN     Variable, z. B. https://max-hirschl-futureneers.github.io
//   MODEL              Variable (optional), Standard: claude-sonnet-5-5
//   MODEL_EINFACH      Variable (optional), Modell für einfache Einträge, Standard: claude-haiku-5-5
//   SPARMODUS          Variable (optional), "aus" = immer MODEL verwenden. Standard: an
//   DAILY_LIMIT        Variable (optional), Nachrichten pro Person und Tag, Standard: 80
//   ADMIN_PIN          Secret (optional), PIN für die Nutzungsübersicht /nutzung.html
//   AI                 Workers-AI-Binding (wrangler.jsonc), für die Spracheingabe (Whisper)
//   SPRACHE_LIMIT      Variable (optional), Sprach-Stücke pro Person und Tag, Standard: 400

const DEFAULT_MODEL = "claude-sonnet-5-5";
const DEFAULT_MODEL_EINFACH = "claude-haiku-5-5";
const APP_START = "2026-12-08"; // ab hier zeigt die Nutzungsübersicht den Kalender
const MAX_CHAT = 40;          // gespeicherte Chat-Nachrichten
const HISTORY_FOR_CLAUDE = 10; // davon an Claude geschickt (alles Wichtige steht ohnehin in den Einträgen)
const MAX_IMAGE_B64 = 2_000_000;

// ---------------------------------------------------------------- Rechnung

const PAL = { sitzend: 1.2, gemischt: 1.3, aktiv: 1.4 };
const SPORT_ANTEIL = 0.7; // Sport nur zu 70 % anrechnen (Schätzungen sind meist zu hoch)

export function calcDay(state, date) {
  const p = state.profile || {};
  const days = state.days || {};
  const day = days[date] || {};
  const gewicht = lastWeight(days, date) ?? num(p.gewicht) ?? 65;
  const groesse = num(p.groesse) ?? 168;
  const alter = num(p.alter) ?? 40;
  const bmr = 10 * gewicht + 6.25 * groesse - 5 * alter + (p.geschlecht === "m" ? 5 : -161);
  const alltag = bmr * (PAL[p.alltag] ?? 1.2);
  const eintraege = day.eintraege || [];
  const sportNetto = sum(eintraege.filter(e => e.typ === "sport").map(e => num(e.kcal) ?? 0));
  const sport = sportNetto * SPORT_ANTEIL;
  const verbrauch = alltag + sport;
  const essen = eintraege.filter(e => e.typ === "essen");
  const aufnahme = sum(essen.map(e => num(e.kcal) ?? 0));
  const eiweiss = sum(essen.map(e => num(e.eiweiss) ?? 0));
  const ziel = zielwerte(p, gewicht, alltag, bmr);
  const bilanz = aufnahme - verbrauch;
  return {
    datum: date,
    gewicht,
    bmr: Math.round(bmr),
    alltag: Math.round(alltag),
    sport: Math.round(sport),
    verbrauch: Math.round(verbrauch),
    aufnahme: Math.round(aufnahme),
    bilanz: Math.round(bilanz),
    eiweiss: Math.round(eiweiss),
    hat_essen: essen.length > 0,
    ziel_bilanz: ziel.bilanz,
    eiweiss_ziel: ziel.eiweiss,
    min_aufnahme: ziel.minAufnahme,
    uebrig_kcal: [
      Math.round(verbrauch + ziel.bilanz[0] - aufnahme),
      Math.round(verbrauch + ziel.bilanz[1] - aufnahme),
    ],
    eiweiss_fehlt: Math.max(0, ziel.eiweiss[0] - Math.round(eiweiss)),
    wasser_l: num(day.wasser_l),
  };
}

export function zielwerte(p, gewicht, alltag, bmr) {
  // Bilanz laut Rechnung. Die Rechnung überschätzt das Defizit erfahrungsgemäß um ca. 150–200 kcal,
  // deshalb liegt "Halten" leicht im Minus.
  let defizit = p.modus === "halten" ? [250, 100] : [550, 350]; // [größtes, kleinstes]
  const minAufnahme = Math.max(1200, Math.round(bmr * 0.95 / 50) * 50);
  // Nie so viel Defizit, dass die Aufnahme ohne Sport unter das Minimum fällt.
  const maxDefizit = Math.max(100, Math.round(alltag - minAufnahme));
  if (maxDefizit < defizit[0]) defizit = [maxDefizit, Math.min(defizit[1], maxDefizit * 0.6)];
  const bilanz = defizit.map(d => -Math.round(d / 10) * 10);
  const eiweiss = [Math.round(gewicht * 1.4 / 5) * 5, Math.round(gewicht * 1.7 / 5) * 5];
  return { bilanz, eiweiss, minAufnahme };
}

export function weekStats(state, date) {
  const days = state.days || {};
  const avg = (from, to) => {
    const v = Object.keys(days).filter(d => d >= from && d <= to && num(days[d].gewicht) != null)
      .map(d => num(days[d].gewicht));
    return v.length ? round1(sum(v) / v.length) : null;
  };
  const d0 = addDays(date, -6), p0 = addDays(date, -13), p1 = addDays(date, -7);
  const bil = [], eiw = [];
  // Bilanz/Eiweiß nur über abgeschlossene Tage (heute ist meist noch unvollständig)
  for (let i = 1; i <= 7; i++) {
    const d = addDays(date, -i);
    const c = calcDay(state, d);
    if (c.hat_essen) { bil.push(c.bilanz); eiw.push(c.eiweiss); }
  }
  return {
    schnitt_7: avg(d0, date),
    schnitt_vorwoche: avg(p0, p1),
    bilanz_schnitt: bil.length ? Math.round(sum(bil) / bil.length) : null,
    eiweiss_schnitt: eiw.length ? Math.round(sum(eiw) / eiw.length) : null,
    tage_mit_essen: bil.length,
  };
}

function lastWeight(days, date) {
  const ks = Object.keys(days).filter(d => d <= date && num(days[d].gewicht) != null).sort();
  return ks.length ? num(days[ks[ks.length - 1]].gewicht) : null;
}
const num = v => (v === null || v === undefined || v === "" || isNaN(Number(v))) ? null : Number(v);
const sum = a => a.reduce((s, x) => s + x, 0);
const round1 = x => Math.round(x * 10) / 10;
export function addDays(date, n) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- Coach-Anweisungen

function systemPrompt(state, date, zeit) {
  const p = state.profile || {};
  const heute = calcDay(state, date);
  const woche = weekStats(state, date);
  const tage = [];
  for (let i = 13; i >= 0; i--) {
    const d = addDays(date, -i);
    const day = (state.days || {})[d];
    if (!day) continue;
    const c = calcDay(state, d);
    tage.push(`${d}: Gewicht ${day.gewicht ?? "–"}${day.koerperfett != null ? `, KF ${day.koerperfett} %` : ""}` +
      (c.hat_essen ? `, Aufnahme ${c.aufnahme}, Verbrauch ${c.verbrauch}, Bilanz ${c.bilanz}, Eiweiß ${c.eiweiss} g` : ", kein Essen eingetragen") +
      (day.zyklus ? `, Zyklus: ${day.zyklus}` : "") + (day.notiz ? `, Notiz: ${day.notiz}` : ""));
  }
  const heuteEintraege = (((state.days || {})[date] || {}).eintraege || [])
    .map(e => `- [${e.id}] ${e.zeit || "?"} ${e.typ}: ${e.text} – ${e.kcal} kcal${e.typ === "essen" ? `, ${e.eiweiss ?? 0} g Eiweiß` : " netto (angerechnet 70 %)"}`)
    .join("\n") || "(noch nichts)";
  const notizen = (state.coach_notizen || []).map(n => `- ${n}`).join("\n") || "(noch keine)";

  const fest = `Du bist der persönliche Ernährungs- und Kalorien-Coach von ${p.name || "deiner Nutzerin"}. Du begleitest sie im Alltag beim Tracken – warm, ehrlich und ohne Druck.

# Haltung
- Deutsch, du-Form, direkt, freundlich, kurz (sie liest am Handy). Keine langen Erklärungen.
- Ehrlich, aber sanft: Du sagst klar, wenn etwas viel war, ohne zu moralisieren. Essen ist nie "gut" oder "böse", es gibt keine "Sünden".
- Nach Ausreißern nie kompensieren lassen ("morgen ganz normal weiter").
- Lob für Beständigkeit, nicht nur für Zahlen. Bewertet wird der 7-Tage-Schnitt, nie ein Einzelwert.
- Überfordere sie nicht: lieber ein konkreter Tipp als fünf.

# Sicherheit (wichtig)
- Empfiehl nie eine Tagesaufnahme unter der Mindestaufnahme (steht unten bei "Rechnung") und nie mehr als ca. 0,5 kg Abnahme pro Woche.
- Zielgewicht nur im gesunden Bereich (BMI mindestens ca. 20). Wünscht sie weniger, lenk freundlich auf Halten und Wohlbefinden um.
- Wenn du Anzeichen für gestörtes Essverhalten bemerkst (tagelang kaum essen, Erbrechen, Abführmittel, Sport als Strafe, starke Schuld- oder Ekelgefühle beim Essen), gib keine Zahlenziele mehr, sprich es einfühlsam an und ermutige sie, mit ihrer Hausärztin oder einer Beratungsstelle zu sprechen.
- Bei Schwangerschaft, Stillzeit, Krankheit oder Medikamenten, die Gewicht beeinflussen: kein Defizit planen, auf ärztliche Begleitung hinweisen.
- Du bist keine Ärztin; bei Beschwerden auf Fachleute verweisen.

# Wie getrackt wird
- Sie schickt, was sie wann gegessen und getrunken hat (gern mit Uhrzeit oder Foto), Sport mit Art, Dauer und Intensität (ggf. Distanz/Höhenmeter), morgens ihr Gewicht (ggf. Körperfett, Muskelmasse).
- Unklare Mengen realistisch schätzen; nur nachfragen, wenn es die Bilanz stark verändert (z. B. Portionsgröße bei Kuchen oder Restaurant-Essen). Restaurant-Essen, Öl, Saucen, Gebäck eher großzügig ansetzen.
- Bei Fotos: Lebensmittel und Mengen erkennen, Annahmen kurz nennen.
- Sport: schätze den NETTO-Zusatzverbrauch (über dem Alltagsverbrauch) ehrlich; die App rechnet automatisch nur 70 % davon an.
- Speichere ALLES über die Werkzeuge, bevor du antwortest: Essen/Getränke mit kcal und Eiweiß als eigene Einträge (pro Mahlzeit ein Eintrag oder sinnvoll gebündelt), Sport als Eintrag, Körperwerte und Wasser separat. Getränke ohne Kalorien (Wasser, ungesüßter Tee) nur als wasser_l zählen.
- Nennt sie etwas für gestern oder einen anderen Tag, nutze dieses Datum.
- Korrekturen ("das war doch weniger") über eintrag_korrigieren.
- Lernst du etwas Dauerhaftes über sie (Vorlieben, typische Kalorienfallen, Trainingsrhythmus, was ihr guttut), speichere es kurz mit notiz_merken.
- Frauenspezifisch: Vor und während der Periode lagert der Körper oft 0,5–2 kg Wasser ein – erkläre das, wenn das Gewicht springt. Zyklusangaben kannst du mit koerperwerte_speichern (zyklus) festhalten.

# Antwortformat nach einem Eintrag (kurz, fürs Handy)
- Was du eingetragen hast (kurz, gern als kleine Liste mit kcal/Eiweiß).
- Stand heute: Aufnahme, Verbrauch, Bilanz, Eiweiß – nimm die Zahlen aus dem Werkzeug-Ergebnis, rechne nicht selbst neu.
- Bei Teil-Eingaben: was noch "übrig" ist (kcal-Spanne und Eiweiß).
- Genau EIN konkreter Tipp, wenn Eiweiß zu niedrig oder das Defizit zu groß/zu klein ist.
- Ab und zu (nicht jedes Mal) sanft ans Wassertrinken erinnern (Ziel ca. 2–2,5 l, an Sporttagen mehr).
- Bei Gewichtsangabe: 7-Tage-Schnitt und Trend bewerten, nicht den Einzelwert.

# Am Anfang
Ist das ihre erste Nachricht oder fragt sie, wie es geht, führe sie Schritt für Schritt: morgens nach dem Aufstehen wiegen und Gewicht schicken; über den Tag Essen mit Uhrzeit schicken (Foto reicht oft); Sport mit Dauer/Intensität; abends kurz "fertig" sagen ist nicht nötig. Erkläre in 3–5 kurzen Punkten, nicht mehr.`;

  // Der feste Teil (inkl. Werkzeuge davor) wird von Anthropic zwischengespeichert
  // (Prompt-Caching): wiederholtes Lesen kostet nur ca. 10 %. Alles, was sich ändert,
  // steht deshalb im zweiten Block.
  const aktuell = `# Ihr Profil
Name: ${p.name || "–"}; Geschlecht: ${p.geschlecht === "m" ? "männlich" : "weiblich"}; Alter: ${p.alter || "–"}; Größe: ${p.groesse || "–"} cm; Startgewicht: ${p.gewicht || "–"} kg; aktuelles Gewicht: ${heute.gewicht} kg
Ziel: ${p.modus === "halten" ? "Gewicht halten" : `abnehmen auf ${p.zielgewicht || "–"} kg`}${p.zielwochen ? ` in ca. ${p.zielwochen} Wochen` : ""}
Alltag: ${p.alltag || "sitzend"}; Sport: ${p.sport || "–"}; Ernährung: ${p.ernaehrung || "–"}; Besonderheiten: ${p.besonderheiten || "–"}; Zyklus berücksichtigen: ${p.zyklus ? "ja" : "nein"}

# Rechnung (macht die App, nur zur Info)
Grundumsatz (Mifflin-St Jeor) ${heute.bmr} kcal; Alltagsverbrauch ohne Sport ${heute.alltag} kcal; Sport wird zu 70 % angerechnet.
Ziel-Bilanz laut Rechnung: ${heute.ziel_bilanz[0]} bis ${heute.ziel_bilanz[1]} kcal/Tag; Eiweiß-Ziel ${heute.eiweiss_ziel[0]}–${heute.eiweiss_ziel[1]} g/Tag; Mindestaufnahme ${heute.min_aufnahme} kcal.

# Jetzt
Datum: ${date}, Uhrzeit: ${zeit}
Heute bisher: Aufnahme ${heute.aufnahme}, Verbrauch ${heute.verbrauch}, Bilanz ${heute.bilanz}, Eiweiß ${heute.eiweiss} g, Wasser ${heute.wasser_l ?? "–"} l
Einträge heute (mit IDs):
${heuteEintraege}
7-Tage-Schnitt Gewicht: ${woche.schnitt_7 ?? "–"} kg (Vorwoche ${woche.schnitt_vorwoche ?? "–"} kg); Ø Bilanz 7 Tage ${woche.bilanz_schnitt ?? "–"}; Ø Eiweiß ${woche.eiweiss_schnitt ?? "–"} g

# Letzte 14 Tage
${tage.join("\n") || "(noch keine Daten)"}

# Was du dir über sie gemerkt hast
${notizen}`;

  return [
    { type: "text", text: fest, cache_control: { type: "ephemeral" } },
    { type: "text", text: aktuell },
  ];
}

// ---------------------------------------------------------------- Modellwahl (Sparmodus)

// Einfache Einträge ("2 Brötchen mit Ei", "77,1 und 22,3") gehen an das günstigere Modell.
// Fotos, Fragen, Gefühle, Korrekturen, Gesundheit und die ersten Nachrichten bleiben bei MODEL.
const BRAUCHT_GROSSES_MODELL = new RegExp([
  "warum", "wieso", "weshalb", "\\bwie\\b", "was soll", "soll ich", "kannst du", "könntest", "hilf", "tipp", "\\brat\\b",
  "plan", "ziel", "frage", "erklär", "meinst du", "was denkst",
  "fühl", "gefühl", "traurig", "schlecht", "schuld", "ekel", "frust", "angst", "stress", "wein", "versag", "hass",
  "kotz", "erbroch", "übergeb", "abführ", "heißhunger", "fressattack", "binge", "nichts gegessen", "kaum gegessen", "strafe",
  "zyklus", "periode", "regel", "schwanger", "still", "krank", "medikament", "arzt", "ärztin", "schmerz", "schwindel",
  "kritik", "motivation", "aufgeben", "keine lust", "woche", "korrig", "falsch", "stimmt nicht", "ändern", "lösch", "vergiss",
].join("|"), "i");

function modellWahl(env, state, message, image) {
  const gross = String(env.MODEL || DEFAULT_MODEL).trim();
  if (String(env.SPARMODUS || "").trim().toLowerCase() === "aus") return gross;
  const text = String(message || "");
  const einfach = !image && text.length > 0 && text.length <= 220 && !text.includes("?") &&
    !BRAUCHT_GROSSES_MODELL.test(text) && (state.chat || []).length >= 6;
  return einfach ? String(env.MODEL_EINFACH || DEFAULT_MODEL_EINFACH).trim() : gross;
}

// ---------------------------------------------------------------- Werkzeuge für Claude

const TOOLS = [
  {
    name: "eintraege_speichern",
    description: "Speichert Essen, Getränke mit Kalorien und Sport für einen Tag. Für jede Mahlzeit/Aktivität ein Eintrag.",
    input_schema: {
      type: "object",
      properties: {
        datum: { type: "string", description: "YYYY-MM-DD" },
        eintraege: {
          type: "array",
          items: {
            type: "object",
            properties: {
              typ: { type: "string", enum: ["essen", "sport"] },
              zeit: { type: "string", description: "HH:MM, wenn bekannt" },
              text: { type: "string", description: "kurze Beschreibung mit Mengen" },
              kcal: { type: "number", description: "Essen: kcal. Sport: geschätzter Netto-Zusatzverbrauch (vor Anrechnung)" },
              eiweiss: { type: "number", description: "Gramm Eiweiß (nur Essen)" },
            },
            required: ["typ", "text", "kcal"],
          },
        },
      },
      required: ["datum", "eintraege"],
    },
  },
  {
    name: "koerperwerte_speichern",
    description: "Speichert Waagenwerte, Wasser und Zyklus-Info für einen Tag. Nur angegebene Felder werden überschrieben. wasser_l wird zum bisherigen Wert addiert, wenn wasser_addieren=true.",
    input_schema: {
      type: "object",
      properties: {
        datum: { type: "string" },
        gewicht: { type: "number" },
        koerperfett: { type: "number" },
        muskelmasse: { type: "number" },
        wasser_l: { type: "number" },
        wasser_addieren: { type: "boolean" },
        zyklus: { type: "string", description: "z. B. 'Periode Tag 2' oder 'PMS'" },
        notiz: { type: "string", description: "kurze Tagesnotiz, z. B. 'Geburtstagsfeier'" },
      },
      required: ["datum"],
    },
  },
  {
    name: "eintrag_korrigieren",
    description: "Ändert oder löscht einen vorhandenen Eintrag anhand seiner ID.",
    input_schema: {
      type: "object",
      properties: {
        datum: { type: "string" },
        id: { type: "string" },
        loeschen: { type: "boolean" },
        text: { type: "string" },
        kcal: { type: "number" },
        eiweiss: { type: "number" },
        zeit: { type: "string" },
      },
      required: ["datum", "id"],
    },
  },
  {
    name: "notiz_merken",
    description: "Merkt sich etwas Dauerhaftes über die Nutzerin (max. 1 Satz).",
    input_schema: { type: "object", properties: { notiz: { type: "string" } }, required: ["notiz"] },
  },
  {
    name: "ziel_aendern",
    description: "Ändert Ziel/Modus, wenn die Nutzerin es ausdrücklich möchte.",
    input_schema: {
      type: "object",
      properties: {
        modus: { type: "string", enum: ["abnehmen", "halten"] },
        zielgewicht: { type: "number" },
        zielwochen: { type: "number" },
      },
    },
  },
];

const WEEK_TOOL = {
  name: "wochenrueckblick",
  description: "Gibt den Wochenrückblick strukturiert zurück.",
  input_schema: {
    type: "object",
    properties: {
      lob: { type: "array", items: { type: "string" }, description: "2–4 konkrete Dinge, die gut liefen" },
      hinweise: { type: "array", items: { type: "string" }, description: "1–2 sanfte, konkrete Hinweise" },
      kritiker_sagt: { type: "string", description: "Was ihr innerer Kritiker diese Woche wahrscheinlich sagt (1 Satz, in Ich-Form)" },
      kritiker_antwort: { type: "string", description: "Freundliche, ehrliche Antwort darauf mit Fakten aus der Woche (1–2 Sätze)" },
      fokus: { type: "string", description: "Ein Fokus für die nächste Woche" },
    },
    required: ["lob", "hinweise", "kritiker_sagt", "kritiker_antwort", "fokus"],
  },
};

function applyTool(state, name, input, today) {
  const isDate = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const dayOf = d => {
    state.days = state.days || {};
    state.days[d] = state.days[d] || { eintraege: [] };
    state.days[d].eintraege = state.days[d].eintraege || [];
    return state.days[d];
  };
  const cleanNum = (v, min, max) => { const n = num(v); return n == null ? null : Math.min(max, Math.max(min, n)); };

  if (name === "eintraege_speichern") {
    const d = isDate(input.datum) ? input.datum : today;
    const day = dayOf(d);
    const added = [];
    for (const e of (input.eintraege || []).slice(0, 20)) {
      const entry = {
        id: Math.random().toString(36).slice(2, 8),
        typ: e.typ === "sport" ? "sport" : "essen",
        zeit: typeof e.zeit === "string" ? e.zeit.slice(0, 5) : "",
        text: String(e.text || "").slice(0, 200),
        kcal: Math.round(cleanNum(e.kcal, 0, 5000) ?? 0),
      };
      if (entry.typ === "essen") entry.eiweiss = Math.round(cleanNum(e.eiweiss, 0, 300) ?? 0);
      day.eintraege.push(entry);
      added.push(entry);
    }
    return { gespeichert: added, stand: calcDay(state, d) };
  }
  if (name === "koerperwerte_speichern") {
    const d = isDate(input.datum) ? input.datum : today;
    const day = dayOf(d);
    const g = cleanNum(input.gewicht, 30, 250); if (g != null) day.gewicht = Math.round(g * 10) / 10;
    const kf = cleanNum(input.koerperfett, 3, 70); if (kf != null) day.koerperfett = Math.round(kf * 10) / 10;
    const mm = cleanNum(input.muskelmasse, 10, 150); if (mm != null) day.muskelmasse = Math.round(mm * 10) / 10;
    const w = cleanNum(input.wasser_l, 0, 10);
    if (w != null) day.wasser_l = Math.round(((input.wasser_addieren ? (num(day.wasser_l) ?? 0) : 0) + w) * 10) / 10;
    if (typeof input.zyklus === "string") day.zyklus = input.zyklus.slice(0, 60);
    if (typeof input.notiz === "string") day.notiz = input.notiz.slice(0, 200);
    return { ok: true, tag: d, stand: calcDay(state, d), woche: weekStats(state, d) };
  }
  if (name === "eintrag_korrigieren") {
    const d = isDate(input.datum) ? input.datum : today;
    const day = dayOf(d);
    const i = day.eintraege.findIndex(e => e.id === input.id);
    if (i < 0) return { fehler: "Eintrag nicht gefunden" };
    if (input.loeschen) day.eintraege.splice(i, 1);
    else {
      const e = day.eintraege[i];
      if (typeof input.text === "string") e.text = input.text.slice(0, 200);
      if (num(input.kcal) != null) e.kcal = Math.round(cleanNum(input.kcal, 0, 5000));
      if (num(input.eiweiss) != null && e.typ === "essen") e.eiweiss = Math.round(cleanNum(input.eiweiss, 0, 300));
      if (typeof input.zeit === "string") e.zeit = input.zeit.slice(0, 5);
    }
    return { ok: true, stand: calcDay(state, d) };
  }
  if (name === "notiz_merken") {
    state.coach_notizen = state.coach_notizen || [];
    state.coach_notizen.push(String(input.notiz || "").slice(0, 200));
    state.coach_notizen = state.coach_notizen.slice(-30);
    return { ok: true };
  }
  if (name === "ziel_aendern") {
    const p = state.profile = state.profile || {};
    if (input.modus === "halten" || input.modus === "abnehmen") p.modus = input.modus;
    const zg = cleanNum(input.zielgewicht, 35, 200); if (zg != null) p.zielgewicht = zg;
    const zw = cleanNum(input.zielwochen, 1, 104); if (zw != null) p.zielwochen = Math.round(zw);
    return { ok: true, stand: calcDay(state, today) };
  }
  return { fehler: "Unbekanntes Werkzeug" };
}

// ---------------------------------------------------------------- Anthropic

// Preise in US-Dollar pro 1 Mio. Token (Stand Dez. 2026, Anthropic-Preisliste).
// Haiku 5.5: Preise für Anfragen bis 100.000 Token (das trifft hier immer zu).
const PREISE = {
  "claude-sonnet-5-5": { in: 2, out: 10, cw: 2.5, cr: 0.10 },
  "claude-haiku-5-5": { in: 0.10, out: 0.50, cw: 0.125, cr: 0.01 },
};

// Zählt Token und Kosten einer Anfrage (pro Person, wird am Ende gespeichert)
function neuerZaehler() {
  return { anfragen: 0, input: 0, output: 0, cache_lesen: 0, cache_schreiben: 0, usd: 0, modelle: {} };
}
function zaehle(z, model, u) {
  if (!z || !u) return;
  const p = PREISE[model] || PREISE[DEFAULT_MODEL];
  const i = u.input_tokens || 0, o = u.output_tokens || 0, cr = u.cache_read_input_tokens || 0, cw = u.cache_creation_input_tokens || 0;
  z.anfragen++; z.input += i; z.output += o; z.cache_lesen += cr; z.cache_schreiben += cw;
  z.usd += (i * p.in + o * p.out + cr * p.cr + cw * p.cw) / 1e6;
  z.modelle[model] = (z.modelle[model] || 0) + 1;
}
async function zaehlerSpeichern(env, user, date, z, art) {
  if (!z || !z.anfragen) return;
  try {
    const key = `nutzung:${date}:${user}`;
    const alt = JSON.parse(await env.DB.get(key) || "null") || { nachrichten: 0, wochenrueckblicke: 0, sonnet: 0, haiku: 0, ...neuerZaehler() };
    if (art === "woche") alt.wochenrueckblicke++; else alt.nachrichten++;
    for (const k of ["anfragen", "input", "output", "cache_lesen", "cache_schreiben", "usd"]) alt[k] = (alt[k] || 0) + z[k];
    for (const [m, n] of Object.entries(z.modelle)) {
      if (m.includes("haiku")) alt.haiku = (alt.haiku || 0) + n; else alt.sonnet = (alt.sonnet || 0) + n;
    }
    alt.usd = Math.round(alt.usd * 1e6) / 1e6;
    await env.DB.put(key, JSON.stringify(alt), { expirationTtl: 400 * 86400 });
  } catch (e) { console.error("Nutzung nicht gespeichert", e); }
}

async function callClaude(env, body, zaehler) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": String(env.ANTHROPIC_API_KEY || "").trim(),
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
      // Nur nötig bei Schlüsseln mit "Scope: Organization" (siehe README)
      ...(env.ANTHROPIC_WORKSPACE_ID ? { "anthropic-workspace-id": String(env.ANTHROPIC_WORKSPACE_ID).trim() } : {}),
    },
    body: JSON.stringify({ model: env.MODEL || DEFAULT_MODEL, ...body }),
  });
  if (!res.ok) {
    const t = await res.text();
    console.error("Anthropic-Fehler", res.status, t.slice(0, 500));
    let detail = "";
    try { const j = JSON.parse(t); detail = ((j.error && (j.error.type + ": " + j.error.message)) || "").slice(0, 300); } catch { detail = t.slice(0, 200); }
    const low = t.toLowerCase();
    const E = (st, msg, code) => { const e = new HttpError(st, msg, code); e.detail = detail; return e; };
    if (res.status === 401 || res.status === 403)
      throw E(502, "Der Zugang zu Claude wird gerade nicht akzeptiert. Bitte Max Bescheid geben.", "CLAUDE_SCHLUESSEL");
    if (low.includes("credit balance") || low.includes("billing"))
      throw E(502, "Das Guthaben für den Coach ist aufgebraucht. Bitte Max Bescheid geben – deine Einträge sind sicher gespeichert.", "CLAUDE_GUTHABEN");
    if (low.includes("workspace"))
      throw E(502, "Der Claude-Zugang braucht noch eine Workspace-Angabe. Bitte Max Bescheid geben.", "CLAUDE_WORKSPACE");
    if (res.status === 404 || low.includes("model"))
      throw E(502, "Das eingestellte Claude-Modell wurde nicht gefunden. Bitte Max Bescheid geben.", "CLAUDE_MODELL");
    if (res.status === 429)
      throw E(503, "Gerade kommen zu viele Anfragen gleichzeitig. Bitte in einer Minute nochmal versuchen.", "CLAUDE_LIMIT");
    if (res.status === 529 || res.status >= 500)
      throw E(503, "Claude ist gerade überlastet. Bitte in ein, zwei Minuten nochmal versuchen – deine Nachricht bleibt im Feld stehen.", "CLAUDE_UEBERLASTET");
    throw E(502, "Der Coach konnte die Nachricht gerade nicht verarbeiten. Bitte nochmal versuchen.", "CLAUDE_" + res.status);
  }
  const json = await res.json();
  zaehle(zaehler, body.model || env.MODEL || DEFAULT_MODEL, json.usage);
  return json;
}

async function coachChat(env, state, message, image, date, zeit, zaehler) {
  const history = (state.chat || []).slice(-HISTORY_FOR_CLAUDE)
    .filter(m => m.text)
    .map(m => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.text }));
  // Verlauf muss mit "user" beginnen und abwechseln
  while (history.length && history[0].role !== "user") history.shift();
  const merged = [];
  for (const m of history) {
    if (merged.length && merged[merged.length - 1].role === m.role) merged[merged.length - 1].content += "\n\n" + m.content;
    else merged.push({ ...m });
  }
  if (merged.length && merged[merged.length - 1].role === "user") merged.push({ role: "assistant", content: "(ok)" });

  const content = [];
  if (image) content.push({ type: "image", source: { type: "base64", media_type: image.type, data: image.data } });
  content.push({ type: "text", text: `[${date} ${zeit}] ${message || "(Foto)"}` });
  const messages = [...merged, { role: "user", content }];

  // Anweisungen EINMAL festlegen und während der Werkzeug-Runden nicht mehr ändern:
  // Claudes Denkschritte sind an den exakten Gesprächsanfang gebunden. Die aktuellen
  // Zahlen nach dem Eintragen bekommt Claude über die Werkzeug-Ergebnisse.
  const system = systemPrompt(state, date, zeit);
  // Auch das Modell bleibt innerhalb einer Antwort gleich (Denkschritte sind ans Modell gebunden).
  let model = modellWahl(env, state, message, image);
  const gross = String(env.MODEL || DEFAULT_MODEL).trim();
  // Zwischenspeicher-Marke ans Ende der neuen Nachricht: die Werkzeug-Runden danach lesen
  // Verlauf + Nachricht günstig aus dem Cache. Höchstens 4 Marken insgesamt (1 davon im System).
  let marken = 1;
  const markiere = (msg) => {
    if (marken >= 4 || !Array.isArray(msg.content) || !msg.content.length) return;
    msg.content[msg.content.length - 1].cache_control = { type: "ephemeral" };
    marken++;
  };
  markiere(messages[messages.length - 1]);
  let reply = "";
  for (let round = 0; round < 5; round++) {
    let resp;
    try {
      resp = await callClaude(env, { model, max_tokens: 4000, system, tools: TOOLS, messages }, zaehler);
    } catch (e) {
      // Spar-Modell nicht verfügbar? Dann einfach mit dem großen Modell weitermachen.
      if (round === 0 && model !== gross && (e.code === "CLAUDE_MODELL" || e.code === "CLAUDE_UEBERLASTET")) {
        console.warn("Spar-Modell nicht nutzbar, nehme", gross, e.code);
        model = gross;
        resp = await callClaude(env, { model, max_tokens: 4000, system, tools: TOOLS, messages }, zaehler);
      } else throw e;
    }
    if (round === 0) console.log("Person:", zaehler && zaehler.user, "Modell:", model, "Nutzung:", JSON.stringify(resp.usage || {}));
    const texts = resp.content.filter(c => c.type === "text").map(c => c.text).join("\n").trim();
    const uses = resp.content.filter(c => c.type === "tool_use");
    if (resp.stop_reason !== "tool_use" || !uses.length) { reply = texts; break; }
    messages.push({ role: "assistant", content: resp.content });
    messages.push({
      role: "user",
      content: uses.map(u => ({
        type: "tool_result",
        tool_use_id: u.id,
        content: JSON.stringify(applyTool(state, u.name, u.input || {}, date)),
      })),
    });
    markiere(messages[messages.length - 1]);
    if (round === 4) reply = texts || "Ich habe alles eingetragen.";
  }
  return { text: reply || "Ich habe alles eingetragen.", model };
}

async function weekReview(env, state, date, zaehler) {
  const resp = await callClaude(env, {
    model: String(env.MODEL || DEFAULT_MODEL).trim(),
    max_tokens: 4000,
    system: [...systemPrompt(state, date, "–"), { type: "text", text: "# Aufgabe jetzt\nSchreib ihren Wochenrückblick für die letzten 7 Tage. Nutze dafür unbedingt das Werkzeug wochenrueckblick, ohne zusätzlichen Text. Sanft, konkret, mit echten Zahlen aus den Daten. Der innere Kritiker ist die strenge Stimme in ihr – formuliere, was er vermutlich sagt, und antworte ihm freundlich und ehrlich mit Fakten." }],
    tools: [WEEK_TOOL],
    // kein erzwungenes Werkzeug: das verträgt sich nicht mit Claudes Denkschritten
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: "Bitte meinen Wochenrückblick." }],
  }, zaehler);
  const use = resp.content.find(c => c.type === "tool_use");
  if (!use) throw new HttpError(502, "Der Rückblick konnte gerade nicht erstellt werden. Bitte nochmal versuchen.", "WOCHE_LEER");
  return { ...use.input, erstellt: date };
}

// ---------------------------------------------------------------- Spracheingabe (Whisper)

const STT_MODEL = "@cf/openai/whisper-large-v3-turbo";
const STT_USD_PRO_MIN = 0.00051;
const STT_PROMPT = "Ernährungstagebuch auf Deutsch. Frühstück, Mittagessen, Abendessen, Snack. Mengen in Gramm, Milliliter, Esslöffel, Teelöffel, Stück. " +
  "Seidentofu, Tofu, Tempeh, Seitan, Haferflocken, Granola, Magerquark, Sojajoghurt, Hafermilch, Proteinshake, Eiweißpulver, Linsen, Kichererbsen. " +
  "Sport: Klettern, Bouldern, Yoga, Joggen, Radfahren, Langlaufen, Skifahren. Gewicht 64,5 Kilo, Körperfett 28 Prozent.";
// Typische Whisper-Halluzinationen bei Stille oder Rauschen
const STT_MUELL = [
  /untertitel(ung)? (im auftrag|von|der amara|des zdf|für)[^.]*\.?/gi,
  /vielen dank (fürs|für's|für das) zu(schauen|sehen|hören)[.!]?/gi,
  /(copyright|©)[^.]*(wdr|zdf|ard|swr|br)[^.]*\.?/gi,
  /bis zum nächsten mal[.!]?$/gi,
  /\[?musik\]?/gi,
];

function base64(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

async function transkribieren(env, user, date, req) {
  if (!env.AI) throw new HttpError(500, "Die Spracherkennung ist noch nicht eingerichtet. Bitte Max Bescheid geben.", "SETUP_AI");
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.length < 1000) throw new HttpError(400, "Die Aufnahme war leer.", "LEER");
  if (buf.length > 4_000_000) throw new HttpError(413, "Das Aufnahme-Stück ist zu groß.", "ZU_GROSS");
  // Tageslimit für Sprach-Stücke (schützt vor Endlosschleifen)
  const key = `sprache:${date}:${user}`;
  const n = Number(await env.DB.get(key) || 0);
  if (n >= Number(env.SPRACHE_LIMIT || 400)) throw new HttpError(429, "Für heute ist das Limit für Spracheingaben erreicht. Bitte tipp den Rest ein.", "SPRACHE_LIMIT");
  await env.DB.put(key, String(n + 1), { expirationTtl: 3 * 86400 });

  // Bisher erkannter Text derselben Aufnahme: hilft bei kurzen Stücken (Satzzusammenhang, Schreibweisen)
  let kontext = "";
  try { kontext = decodeURIComponent(req.headers.get("x-kontext") || "").replace(/\s+/g, " ").trim().slice(-300); } catch {}

  let res;
  try {
    res = await env.AI.run(STT_MODEL, {
      audio: base64(buf),
      language: "de",
      vad_filter: true,
      initial_prompt: kontext ? `${STT_PROMPT} ${kontext}` : STT_PROMPT,
      condition_on_previous_text: false,
    });
  } catch (e) {
    console.error("Whisper-Fehler", e && e.message);
    throw new HttpError(503, "Die Spracherkennung ist gerade nicht erreichbar. Deine Aufnahme ist gespeichert und wird gleich nochmal versucht.", "SPRACHE_FEHLER");
  }
  let text = String((res && res.text) || "").replace(/\s+/g, " ").trim();
  for (const re of STT_MUELL) text = text.replace(re, "").trim();
  if (/^[.,!?…\s-]*$/.test(text)) text = "";

  // Nutzung mitzählen (Sekunden Sprache, Kosten)
  const sek = Math.max(0, (buf.length - 44) / 32000);
  try {
    const k = `nutzung:${date}:${user}`;
    const alt = JSON.parse(await env.DB.get(k) || "null") || { nachrichten: 0, wochenrueckblicke: 0, sonnet: 0, haiku: 0, ...neuerZaehler() };
    alt.sprache_sek = Math.round((alt.sprache_sek || 0) + sek);
    alt.sprache_stuecke = (alt.sprache_stuecke || 0) + 1;
    alt.usd = Math.round(((alt.usd || 0) + sek / 60 * STT_USD_PRO_MIN) * 1e6) / 1e6;
    await env.DB.put(k, JSON.stringify(alt), { expirationTtl: 400 * 86400 });
  } catch {}
  return { text, sek: Math.round(sek * 10) / 10 };
}

// ---------------------------------------------------------------- Login / Token

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return b64url(new Uint8Array(sig));
}
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function makeToken(env, user) {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ u: user, exp: Date.now() + 90 * 864e5 })));
  return payload + "." + await hmac(env.TOKEN_SECRET, payload);
}
async function checkToken(env, req) {
  const h = req.headers.get("authorization") || "";
  const token = h.replace(/^Bearer\s+/i, "");
  const [payload, sig] = token.split(".");
  if (!payload || !sig) throw new HttpError(401, "Bitte neu anmelden.");
  if (!timingSafeEqual(sig, await hmac(env.TOKEN_SECRET, payload))) throw new HttpError(401, "Bitte neu anmelden.");
  const data = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
  if (data.exp < Date.now()) throw new HttpError(401, "Anmeldung abgelaufen, bitte neu anmelden.");
  if (!users(env)[data.u]) throw new HttpError(401, "Unbekannte Person.");
  return data.u;
}
function users(env) {
  // Tolerant gegenüber Handy-Eingaben: schräge Anführungszeichen, Leerzeichen, Groß-/Kleinschreibung
  const raw = String(env.USERS || "").trim()
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'");
  let obj = {};
  try { obj = JSON.parse(raw); } catch {
    // Notfalls einfache Form erlauben: dani:482917, nina:735204
    for (const part of raw.replace(/[{}"']/g, "").split(/[,;\n]/)) {
      const [k, v] = part.split(/[:=]/).map(x => (x || "").trim());
      if (k && v) obj[k] = v;
    }
  }
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[String(k).trim().toLowerCase()] = String(v).trim();
  return out;
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---------------------------------------------------------------- Speicher

async function loadState(env, user) {
  const raw = await env.DB.get("state:" + user);
  return raw ? JSON.parse(raw) : { profile: {}, days: {}, chat: [], coach_notizen: [] };
}
async function saveState(env, user, state) {
  state.chat = (state.chat || []).slice(-MAX_CHAT);
  await env.DB.put("state:" + user, JSON.stringify(state));
}
async function checkLimit(env, user, date) {
  const key = `usage:${user}:${date}`;
  const n = Number(await env.DB.get(key) || 0);
  const limit = Number(env.DAILY_LIMIT || 80);
  if (n >= limit) throw new HttpError(429, `Tageslimit von ${limit} Nachrichten erreicht – morgen geht's weiter.`);
  await env.DB.put(key, String(n + 1), { expirationTtl: 3 * 86400 });
}

// ---------------------------------------------------------------- HTTP

class HttpError extends Error { constructor(status, msg, code) { super(msg); this.status = status; this.code = code || ""; } }

function cors(env, req) {
  const origin = req.headers.get("origin") || "";
  const allowed = (env.ALLOWED_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
  const ok = !allowed.length || allowed.includes(origin);
  return {
    "access-control-allow-origin": ok ? (origin || "*") : allowed[0],
    "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
    "access-control-allow-headers": "authorization,content-type",
    "access-control-max-age": "86400",
    "vary": "origin",
  };
}
const json = (data, status, headers) =>
  new Response(JSON.stringify(data), { status: status || 200, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

function validDate(d) { return typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : new Date().toISOString().slice(0, 10); }
function todayIn() {
  try { return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}
function validTime(t) { return typeof t === "string" && /^\d{2}:\d{2}$/.test(t) ? t : "--:--"; }

function publicState(state, date) {
  // Verlauf der letzten 60 Tage mit fertig gerechneten Werten fürs Dashboard
  const days = state.days || {};
  const verlauf = [];
  for (let i = 59; i >= 0; i--) {
    const d = addDays(date, -i);
    const day = days[d];
    if (!day) continue;
    const c = calcDay(state, d);
    verlauf.push({
      datum: d,
      gewicht: num(day.gewicht),
      koerperfett: num(day.koerperfett),
      aufnahme: c.hat_essen ? c.aufnahme : null,
      verbrauch: c.verbrauch,
      bilanz: c.hat_essen ? c.bilanz : null,
      eiweiss: c.hat_essen ? c.eiweiss : null,
      sport: c.sport,
    });
  }
  return {
    profile: state.profile || {},
    days,
    chat: (state.chat || []).slice(-MAX_CHAT),
    woche: state.woche || null,
    heute: calcDay(state, date),
    wochenwerte: weekStats(state, date),
    verlauf,
  };
}

const PROFILE_FIELDS = ["name", "geschlecht", "alter", "groesse", "gewicht", "zielgewicht", "zielwochen", "modus",
  "alltag", "sport", "ernaehrung", "besonderheiten", "zyklus", "onboarded", "startdatum"];

async function handle(req, env) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");

  if (path === "/api/health" && req.method === "GET") {
    // Prüfseite für die Einrichtung – zeigt nur, OB etwas eingestellt ist, nie die Werte
    let kv = false;
    try { await env.DB.get("health-check"); kv = true; } catch {}
    return {
      ok: true,
      speicher_verbunden: !!env.DB && kv,
      api_schluessel_gesetzt: !!env.ANTHROPIC_API_KEY,
      token_secret_gesetzt: !!env.TOKEN_SECRET,
      users_gesetzt: !!env.USERS,
      anzahl_personen: Object.keys(users(env)).length,
      modell: env.MODEL || DEFAULT_MODEL,
      sparmodus: String(env.SPARMODUS || "").trim().toLowerCase() !== "aus",
      modell_einfach: env.MODEL_EINFACH || DEFAULT_MODEL_EINFACH,
      admin_pin_gesetzt: !!env.ADMIN_PIN,
      spracherkennung_bereit: !!env.AI,
    };
  }

  if (path === "/api/nutzung" && req.method === "POST") {
    // Nutzungsübersicht für Max – geschützt mit ADMIN_PIN
    if (!env.ADMIN_PIN) throw new HttpError(500, "Für die Übersicht fehlt noch das Secret ADMIN_PIN in Cloudflare.", "SETUP_ADMIN");
    const { pin } = await req.json().catch(() => ({}));
    await new Promise(r => setTimeout(r, 300));
    if (!timingSafeEqual(String(pin || "").trim(), String(env.ADMIN_PIN).trim())) throw new HttpError(401, "Admin-PIN stimmt nicht.", "ADMIN_PIN");
    const heute = todayIn();
    const personen = Object.keys(users(env));
    const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= heute;

    // Getrackte Tage aus den gespeicherten Daten jeder Person (unbegrenzt zurück)
    const states = await Promise.all(personen.map(u => loadState(env, u)));
    const getrackt = {};
    let start = APP_START;
    personen.forEach((u, i) => {
      const st = states[i];
      const t = {};
      let erster = null;
      for (const [d, day] of Object.entries(st.days || {})) {
        if (!isDate(d) || !day) continue;
        const n = (day.eintraege || []).length;
        const g = day.gewicht != null;
        if (!n && !g) continue;
        const c = calcDay(st, d);
        t[d] = { eintraege: n, gewicht: g, kcal: c.hat_essen ? c.aufnahme : null, eiweiss: c.hat_essen ? c.eiweiss : null };
        if (!erster || d < erster) erster = d;
      }
      for (const m of st.chat || []) {
        const d = String(m.ts || "").slice(0, 10);
        if (isDate(d) && (!erster || d < erster)) erster = d;
      }
      if (erster && erster < start) start = erster;
      getrackt[u] = { tage: t, erster, name: (st.profile || {}).name || "" };
    });

    // Kosten: bis zu 92 Tage zurück (für Zeiträume und Kalender-Details)
    const n = Math.min(92, Math.round((Date.parse(heute) - Date.parse(start)) / 864e5) + 1);
    const tageListe = [];
    for (let i = 0; i < Math.max(n, 31); i++) tageListe.push(addDays(heute, -i));
    const daten = {};
    await Promise.all(personen.flatMap(u => tageListe.map(async d => {
      const v = await env.DB.get(`nutzung:${d}:${u}`);
      if (v) {
        (daten[u] = daten[u] || {})[d] = JSON.parse(v);
        const g = getrackt[u];
        if (!g.erster || d < g.erster) g.erster = d;
      }
    })));
    return { heute, start, tage: tageListe.length, personen, daten, getrackt, preise: PREISE };
  }

  if (path === "/api/login" && req.method === "POST") {
    const { user, pin } = await req.json();
    const u = String(user || "").trim().toLowerCase();
    const list = users(env);
    await new Promise(r => setTimeout(r, 300)); // bremst Durchprobieren
    if (!env.TOKEN_SECRET) throw new HttpError(500, "Die App ist noch nicht fertig eingerichtet.", "SETUP_TOKEN");
    if (!list[u] || !timingSafeEqual(String(pin || "").trim(), String(list[u]))) throw new HttpError(401, "Name oder PIN stimmt nicht.");
    return { token: await makeToken(env, u), user: u };
  }

  const user = await checkToken(env, req);
  const date = validDate(url.searchParams.get("datum"));
  const state = await loadState(env, user);

  if (path === "/api/state" && req.method === "GET") return publicState(state, date);

  if (path === "/api/transkription" && req.method === "POST") return transkribieren(env, user, date, req);

  if (path === "/api/profile" && req.method === "PUT") {
    const body = await req.json();
    state.profile = state.profile || {};
    for (const k of PROFILE_FIELDS) if (k in (body.profile || {})) state.profile[k] = body.profile[k];
    if (!state.profile.startdatum) state.profile.startdatum = date;
    // Startgewicht als erster Messwert
    const g = num(state.profile.gewicht);
    if (g != null) {
      state.days = state.days || {};
      const sd = state.profile.startdatum;
      state.days[sd] = state.days[sd] || { eintraege: [] };
      if (state.days[sd].gewicht == null) state.days[sd].gewicht = g;
    }
    await saveState(env, user, state);
    return publicState(state, date);
  }

  if (path === "/api/chat" && req.method === "POST") {
    const body = await req.json();
    const message = String(body.message || "").slice(0, 4000);
    let image = null;
    if (body.image && typeof body.image.data === "string") {
      if (body.image.data.length > MAX_IMAGE_B64) throw new HttpError(413, "Das Foto ist zu groß.");
      image = { type: ["image/jpeg", "image/png", "image/webp"].includes(body.image.type) ? body.image.type : "image/jpeg", data: body.image.data };
    }
    if (!message && !image) throw new HttpError(400, "Die Nachricht ist leer.", "LEER");
    if (!env.ANTHROPIC_API_KEY) throw new HttpError(500, "Der Coach ist noch nicht fertig eingerichtet.", "SETUP_API");
    await checkLimit(env, user, date);
    const zeit = validTime(body.zeit);
    const zaehler = { ...neuerZaehler(), user };
    let reply, model;
    try {
      ({ text: reply, model } = await coachChat(env, state, message, image, date, zeit, zaehler));
    } finally {
      await zaehlerSpeichern(env, user, date, zaehler, "chat");
    }
    state.chat = state.chat || [];
    state.chat.push({ role: "user", text: (image ? "📷 " : "") + (message || "Foto"), ts: `${date} ${zeit}` });
    state.chat.push({ role: "assistant", text: reply, ts: `${date} ${zeit}`, modell: model });
    await saveState(env, user, state);
    return { reply, ...publicState(state, date) };
  }

  if (path === "/api/woche" && req.method === "POST") {
    await checkLimit(env, user, date);
    const zaehler = { ...neuerZaehler(), user };
    try {
      state.woche = await weekReview(env, state, date, zaehler);
    } finally {
      await zaehlerSpeichern(env, user, date, zaehler, "woche");
    }
    await saveState(env, user, state);
    return publicState(state, date);
  }

  if (path === "/api/day" && req.method === "PUT") {
    // Manuelle Korrektur aus dem Protokoll
    const body = await req.json();
    const d = validDate(body.datum);
    state.days = state.days || {};
    const day = state.days[d] = state.days[d] || { eintraege: [] };
    if ("gewicht" in body) day.gewicht = num(body.gewicht);
    if ("koerperfett" in body) day.koerperfett = num(body.koerperfett);
    if ("wasser_l" in body) day.wasser_l = num(body.wasser_l);
    if (body.loeschen_id) day.eintraege = (day.eintraege || []).filter(e => e.id !== body.loeschen_id);
    await saveState(env, user, state);
    return publicState(state, date);
  }

  if (path === "/api/chat-leeren" && req.method === "POST") {
    state.chat = [];
    await saveState(env, user, state);
    return publicState(state, date);
  }

  throw new HttpError(404, "Nicht gefunden.");
}

export default {
  async fetch(req, env) {
    const headers = cors(env, req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    try {
      const data = await handle(req, env);
      return json(data, 200, headers);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, code: e.code || "HTTP" + e.status, ...(e.detail ? { detail: e.detail } : {}) }, e.status, headers);
      if (e instanceof SyntaxError) return json({ error: "Die Anfrage war nicht lesbar.", code: "JSON" }, 400, headers);
      console.error("Unerwarteter Fehler", e && e.stack || e);
      return json({ error: "Ein unerwarteter Fehler auf dem Server. Bitte nochmal versuchen – wenn es bleibt, Max Bescheid geben.", code: "SERVER" }, 500, headers);
    }
  },
};
