// Neue Version setzen: node tools/version.mjs
// Zählt die Version hoch (Datum + laufende Nummer) und trägt sie in version.json, app.js und index.html ein.
// Geöffnete Apps merken das beim nächsten Öffnen oder Zurückkehren und laden sich selbst neu.
import fs from "node:fs";
const pub = new URL("../public/", import.meta.url);
const read = f => fs.readFileSync(new URL(f, pub), "utf8");
const write = (f, s) => fs.writeFileSync(new URL(f, pub), s);
const old = JSON.parse(read("version.json")).version;
const today = new Date().toISOString().slice(0, 10);
const n = old.startsWith(today) ? Number(old.split(".").pop()) + 1 : 1;
const v = `${today}.${n}`;
write("version.json", `{ "version": "${v}" }\n`);
write("app.js", read("app.js").replace(/const APP_VERSION = "[^"]+"/, `const APP_VERSION = "${v}"`));
write("index.html", read("index.html").replace(/\?v=[\w.-]+/g, `?v=${v}`));
console.log("Version:", old, "→", v);
