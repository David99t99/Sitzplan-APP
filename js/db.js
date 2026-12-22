// db.js – Datenmodell und alle Zugriffe auf die Datenbank.
//
// Die Daten liegen in IndexedDB (einer Datenbank im Browser, nur auf diesem Gerät).
// Dexie ist eine kleine Bibliothek, die IndexedDB deutlich angenehmer macht.
// Alle anderen Dateien greifen NUR über die Funktionen hier auf Daten zu.

import Dexie from '../lib/dexie.mjs';
import { ohneSitzplatz } from './util/raster.js';
import { LEISTUNG, schuljahrVon } from './util/beobachtung.js';
import { NOTEN_STANDARD } from './util/noten.js';

export const db = new Dexie('sitzplan');

// ---------------------------------------------------------------------------
// Schema
// In der Zeichenkette stehen nur Primärschlüssel + Felder, nach denen gesucht wird.
// Alle weiteren Felder eines Objekts werden trotzdem gespeichert.
//
// Klasse      { id, name, fach, schuljahr, sortierung, raumId (oder null), schuleId (oder null),
//               noten (ab v17: eigene Gewichtung für den Notenvorschlag, siehe util/noten.js),
//               archiviert, archivJahr (ab v17: im Archiv, 2026 = Schuljahr 2026/27) }
// Raum        { id, name, zeilen, spalten,
//               felder: { "zeile-spalte": "sitz" | "pult" | "tafel" | "tuer" } }
// Sitzplan    { id, klasseId, aktuell (1 = aktuell, 0 = alte Version), datum, bezeichnung,
//               zuordnung: { "zeile-spalte": personId } }
//               Alte Versionen enthalten zusätzlich zeilen, spalten, felder:
//               das Raster des Raums, wie es beim Speichern war.
// Person      { id, klasseId, vorname, nachname, foto (JPEG als Data-URL), notiz, farbe, archiviert,
//               noten: { "2026-sem1": 2, … } (ab v17: selbst festgelegte Noten je Schuljahr und Semester) }
//               aufgerufen: wie oft zufällig aufgerufen (ab v17)
// Beobachtung { id, personId, klasseId, zeitpunkt, kategorie, wert, text }   (ab Phase 2)
//               Leistungskontrollen zusätzlich: lkId, art, titel, bewertung   (ab v15)
// Einstellung { schluessel, wert }
// Schule      { id, name, farbe ("#eab308"), stunden: [{ von: "07:50", bis: "08:40" }, …] }   (ab v9)
// Stunde      { id, schuleId, tag (1 = Mo … 5 = Fr), stunde (1 = erste Stunde), klasseId,
//               fachId (ab v10, oder null) }                                               (ab v9)
// Fächer stehen als Liste in den Einstellungen ("faecher"): { id, name, kurz, farbe }      (ab v10)
//
// Hinweis: "aktuell" ist 1/0 statt true/false, weil IndexedDB nach
// Wahrheitswerten nicht suchen kann.
// ---------------------------------------------------------------------------
db.version(1).stores({
  klassen: 'id, sortierung',
  sitzplaene: 'id, klasseId, [klasseId+aktuell]',
  personen: 'id, klasseId',
  beobachtungen: 'id, klasseId, personId, zeitpunkt',
  vorlagen: 'id',
  einstellungen: 'schluessel',
});

// Version 2 (App v7): Räume sind eigenständig und gelten für alle Klassen, die
// darin sitzen. Vorher steckte das Raster in jedem Sitzplan, und "Raumvorlagen"
// waren nur Kopiervorlagen. Vorhandene Daten werden beim ersten Start umgestellt.
db.version(2).stores({
  raeume: 'id',
  vorlagen: null, // Tabelle entfällt, die Vorlagen werden zu Räumen
}).upgrade(async (tx) => {
  const neu = aufRaeumeUmstellen({
    klassen: await tx.table('klassen').toArray(),
    sitzplaene: await tx.table('sitzplaene').toArray(),
    vorlagen: await tx.table('vorlagen').toArray(),
  });
  await tx.table('raeume').bulkAdd(neu.raeume);
  await tx.table('klassen').bulkPut(neu.klassen);
  await tx.table('sitzplaene').bulkPut(neu.sitzplaene);
});

// Version 3 (App v9): Schulen (Farbe, Stundenzeiten) und Stundenplan.
// Klassen ohne schuleId gehören zu keiner Schule – dafür ist keine Umstellung nötig.
db.version(3).stores({
  schulen: 'id',
  stundenplan: 'id, schuleId, klasseId',
});

// Standardgröße eines neuen Rasters: 8 Spalten passen am Handy im Hochformat
// ohne seitliches Schieben in den Raum-Editor.
export const STANDARD_SPALTEN = 8;
export const STANDARD_ZEILEN = 10;

// Eindeutige IDs (Texte statt fortlaufender Zahlen -> später problemlos
// zwischen Geräten exportierbar, ohne dass sich IDs überschneiden).
export function neueId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Rückfall für unsichere Verbindungen (http im WLAN), wo randomUUID fehlt
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

const kopie = (x) => JSON.parse(JSON.stringify(x)); // tiefe Kopie (Objekte in Objekten)

// ============================ Klassen ======================================

export async function ladeKlassen() {
  return (await db.klassen.orderBy('sortierung').toArray()).filter((k) => !k.archiviert);
}

// Klassen im Archiv, das neueste Schuljahr zuerst
export async function ladeArchiv() {
  return (await db.klassen.filter((k) => k.archiviert).toArray())
    .sort((a, b) => b.archivJahr - a.archivJahr || a.name.localeCompare(b.name, 'de', { numeric: true }));
}

// Legt eine Klasse ins Archiv. Die Sitzordnung wird als Version gesichert, weil der Raum später
// umgebaut oder gelöscht werden kann; die Gewichtung der Noten wird festgehalten.
export async function archiviereKlasse(klasseId) {
  const klasse = await db.klassen.get(klasseId);
  const plan = await ladeAktuellenPlan(klasseId);
  if (Object.keys(plan.zuordnung).length) await speichereVersion(plan, 'Automatisch gesichert beim Archivieren');
  // Zu welchem Schuljahr gehört die Klasse? Zu dem ihres letzten Eintrags.
  const [letzter] = await ladeBeobachtungenKlasse(klasseId);
  await db.klassen.update(klasseId, {
    archiviert: true,
    archivJahr: schuljahrVon(letzter ? new Date(letzter.zeitpunkt) : new Date()),
    noten: await ladeNotenEinstellung(klasse),
  });
}

// Holt eine Klasse aus dem Archiv zurück, ihr Tab steht dann ganz rechts
export async function holeAusArchiv(klasseId) {
  const alle = await db.klassen.toArray();
  await db.klassen.update(klasseId, {
    archiviert: false,
    sortierung: alle.reduce((max, k) => Math.max(max, k.sortierung), 0) + 1,
  });
}

// Neues Schuljahr: neue Klasse mit denselben SuS (Name, Foto, Notiz), ohne Einträge und Noten.
// Rückgabe: die neue Klasse
export async function legeFolgeklasseAn(alteId, { name, schuljahr, personIds, mitSitzordnung, archivieren }) {
  return db.transaction('rw', db.tables, async () => {
    const alte = await db.klassen.get(alteId);
    const neu = await legeKlasseAn({
      name, schuljahr, fach: alte.fach, schuleId: alte.schuleId, raumId: mitSitzordnung ? alte.raumId : null,
    });
    // Eigene Gewichtung der Noten mitnehmen, und wenn die alte Klasse geht, auch ihren Platz in der Leiste
    const mit = {};
    if (alte.noten) mit.noten = kopie(alte.noten);
    if (archivieren) mit.sortierung = alte.sortierung;
    await db.klassen.update(neu.id, mit);

    const neueIds = new Map(); // alte personId -> neue
    for (const p of await ladePersonen(alteId)) {
      if (!personIds.includes(p.id)) continue;
      const id = neueId();
      neueIds.set(p.id, id);
      await db.personen.add({
        id, klasseId: neu.id, vorname: p.vorname, nachname: p.nachname,
        foto: p.foto, notiz: p.notiz, farbe: p.farbe, archiviert: false,
      });
    }
    if (mitSitzordnung) {
      const [alterPlan, plan] = [await ladeAktuellenPlan(alteId), await ladeAktuellenPlan(neu.id)];
      for (const [key, personId] of Object.entries(alterPlan.zuordnung)) {
        if (neueIds.has(personId)) plan.zuordnung[key] = neueIds.get(personId);
      }
      await speicherePlan(plan);
    }
    if (archivieren) await archiviereKlasse(alteId);
    return neu;
  });
}

// Legt eine Klasse an und gleich dazu einen leeren aktuellen Sitzplan.
export async function legeKlasseAn({ name, fach = '', schuljahr = '', raumId = null, schuleId = null }) {
  const alle = await db.klassen.toArray();
  const sortierung = alle.reduce((max, k) => Math.max(max, k.sortierung), 0) + 1;
  const klasse = { id: neueId(), name, fach, schuljahr, sortierung, raumId, schuleId };
  const plan = leererPlan(klasse.id);

  await db.transaction('rw', db.klassen, db.sitzplaene, async () => {
    await db.klassen.add(klasse);
    await db.sitzplaene.add(plan);
  });
  return klasse;
}

export async function speichereKlasse(klasse) {
  await db.klassen.put(klasse);
}

// Löscht eine Klasse mit ALLEM, was dazugehört (SuS, Pläne, Beobachtungen, Stunden im Stundenplan).
// Ihr Raum und ihre Schule bleiben bestehen.
export async function loescheKlasse(klasseId) {
  await db.transaction('rw', [db.klassen, db.sitzplaene, db.personen, db.beobachtungen, db.stundenplan], async () => {
    await db.stundenplan.where('klasseId').equals(klasseId).delete();
    await db.sitzplaene.where('klasseId').equals(klasseId).delete();
    await db.personen.where('klasseId').equals(klasseId).delete();
    await db.beobachtungen.where('klasseId').equals(klasseId).delete();
    await db.klassen.delete(klasseId);
  });
}

// ============================ Räume ========================================
//
// Ein Raum gehört zu keiner Klasse: Mehrere Klassen können im selben Raum sitzen
// (klasse.raumId). Wer den Raum ändert, ändert ihn für alle diese Klassen.

export async function ladeRaeume() {
  const liste = await db.raeume.toArray();
  return liste.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
}

// Ein Raum, oder null (auch wenn id leer ist: Klasse ohne Raum)
export async function ladeRaum(id) {
  return id ? (await db.raeume.get(id)) ?? null : null;
}

async function ladeRaumDerKlasse(klasseId) {
  const klasse = await db.klassen.get(klasseId);
  return ladeRaum(klasse?.raumId);
}

// Neuer Raum. Mit zeilen/spalten/felder eines anderen Raums entsteht eine Kopie.
export async function legeRaumAn({ name, zeilen = STANDARD_ZEILEN, spalten = STANDARD_SPALTEN, felder = {} }) {
  const raum = { id: neueId(), name, zeilen, spalten, felder: kopie(felder) };
  await db.raeume.add(raum);
  return raum;
}

// Speichert einen Raum. Sitzt in einer seiner Klassen jemand auf einem Feld, das
// kein Sitzplatz mehr ist, verliert die Person den Platz.
// Rückgabe: die entfernten Zuordnungen [{ klasseId, key, personId }] – damit
// lässt sich ein Versehen mit gibPlaetzeZurueck() zurücknehmen.
export async function speichereRaum(raum) {
  const entfernt = [];
  await db.transaction('rw', db.raeume, db.klassen, db.sitzplaene, async () => {
    await db.raeume.put(raum);
    const klassen = await db.klassen.filter((k) => k.raumId === raum.id && !k.archiviert).toArray();
    for (const klasse of klassen) {
      const plan = await db.sitzplaene.where({ klasseId: klasse.id, aktuell: 1 }).first();
      const weg = plan ? ohneSitzplatz(plan.zuordnung, raum) : [];
      if (weg.length === 0) continue;
      for (const key of weg) {
        entfernt.push({ klasseId: klasse.id, key, personId: plan.zuordnung[key] });
        delete plan.zuordnung[key];
      }
      await db.sitzplaene.put(plan);
    }
  });
  return entfernt;
}

// Setzt Personen zurück auf die Plätze, die sie durch speichereRaum() verloren haben
// (sofern der Platz noch frei ist und die Person inzwischen nicht woanders sitzt).
export async function gibPlaetzeZurueck(entfernt) {
  await db.transaction('rw', db.sitzplaene, async () => {
    for (const { klasseId, key, personId } of entfernt) {
      const plan = await db.sitzplaene.where({ klasseId, aktuell: 1 }).first();
      if (!plan || plan.zuordnung[key] || Object.values(plan.zuordnung).includes(personId)) continue;
      plan.zuordnung[key] = personId;
      await db.sitzplaene.put(plan);
    }
  });
}

// Nur für Räume, in denen keine Klasse mehr sitzt (das prüft die Ansicht).
export async function loescheRaum(id) {
  await db.raeume.delete(id);
}

// Teilt einer Klasse einen Raum zu (raumId = null: kein Raum).
// SuS behalten ihren Platz, wenn es ihn im neuen Raum auch gibt. Verliert jemand
// den Platz, wird die bisherige Sitzordnung vorher als Version gesichert.
export async function weiseRaumZu(klasse, raumId) {
  const plan = await ladeAktuellenPlan(klasse.id);
  const weg = ohneSitzplatz(plan.zuordnung, await ladeRaum(raumId));
  if (weg.length) await speichereVersion(plan, 'Automatisch gesichert vor Raumwechsel');
  for (const key of weg) delete plan.zuordnung[key];
  klasse.raumId = raumId;
  await db.transaction('rw', db.klassen, db.sitzplaene, async () => {
    await db.klassen.update(klasse.id, { raumId });
    await db.sitzplaene.put(plan);
  });
}

// ============================ Schulen und Stundenplan ======================
//
// Eine Schule hat eine Farbe (Strich unter den Klassen-Tabs) und ihre Stundenzeiten.
// Der Stundenplan sagt, welche Klasse an welchem Tag in welcher Stunde dran ist.
// Die Uhrzeit steht nur bei der Schule: Stunde 3 geht so lange wie schule.stunden[2].

// Stundenzeiten einer neuen Schule (50-Minuten-Stunden) – lassen sich danach anpassen
export const STANDARD_STUNDEN = [
  { von: '07:50', bis: '08:40' },
  { von: '08:45', bis: '09:35' },
  { von: '09:50', bis: '10:40' },
  { von: '10:45', bis: '11:35' },
  { von: '11:40', bis: '12:30' },
  { von: '12:35', bis: '13:25' },
];

export async function ladeSchulen() {
  const liste = await db.schulen.toArray();
  return liste.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
}

// Eine Schule, oder null (auch wenn id leer ist: Klasse ohne Schule)
export async function ladeSchule(id) {
  return id ? (await db.schulen.get(id)) ?? null : null;
}

export async function legeSchuleAn({ name, farbe, stunden = STANDARD_STUNDEN }) {
  const schule = { id: neueId(), name, farbe, stunden: kopie(stunden) };
  await db.schulen.add(schule);
  return schule;
}

export async function speichereSchule(schule) {
  await db.schulen.put(schule);
}

// Löscht eine Schule mit ihrem Stundenplan. Ihre Klassen bleiben, nur ohne Schule.
export async function loescheSchule(id) {
  await db.transaction('rw', db.schulen, db.stundenplan, db.klassen, async () => {
    await db.stundenplan.where('schuleId').equals(id).delete();
    await db.klassen.filter((k) => k.schuleId === id).modify({ schuleId: null });
    await db.schulen.delete(id);
  });
}

// (ohne Klassen im Archiv – ihre Stunden erscheinen wieder, wenn man sie zurückholt)
export async function ladeStundenplan() {
  const archiv = new Set((await ladeArchiv()).map((k) => k.id));
  return (await db.stundenplan.toArray()).filter((e) => !archiv.has(e.klasseId));
}

// Trägt eine Klasse (mit Fach) in eine Stunde ein (klasseId = null: Stunde leeren).
// Pro Schule, Tag und Stunde gibt es höchstens einen Eintrag.
export async function setzeStunde({ schuleId, tag, stunde, klasseId, fachId = null }) {
  await db.transaction('rw', db.stundenplan, async () => {
    await db.stundenplan.where('schuleId').equals(schuleId)
      .filter((e) => e.tag === tag && e.stunde === stunde).delete();
    if (klasseId) await db.stundenplan.add({ id: neueId(), schuleId, tag, stunde, klasseId, fachId });
  });
}

// Fächer (Informatik, GWB …) markieren die Stunden im Stundenplan: Kürzel und Farbe.
// Sie gelten für alle Schulen und stehen als Liste in den Einstellungen.
export async function ladeFaecher() {
  const liste = await ladeEinstellung('faecher', []);
  return liste.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export async function speichereFach(fach) {
  const liste = (await ladeFaecher()).filter((f) => f.id !== fach.id);
  if (!fach.id) fach.id = neueId();
  await speichereEinstellung('faecher', [...liste, fach]);
  return fach;
}

// Löscht ein Fach. Die Stunden bleiben im Stundenplan, nur ohne Fach.
export async function loescheFach(id) {
  await speichereEinstellung('faecher', (await ladeFaecher()).filter((f) => f.id !== id));
  await db.stundenplan.filter((e) => e.fachId === id).modify({ fachId: null });
}

// Entfernt alle Einträge einer Schule ab dieser Stunde (wenn Stunden wegfallen)
export async function loescheStundenAb(schuleId, stunde) {
  await db.stundenplan.where('schuleId').equals(schuleId).filter((e) => e.stunde >= stunde).delete();
}

// ============================ Sitzpläne ====================================
//
// Der Sitzplan einer Klasse enthält nur, WER auf welchem Feld sitzt (zuordnung).
// Wo die Plätze sind, steht im Raum der Klasse.

function leererPlan(klasseId) {
  return {
    id: neueId(),
    klasseId,
    aktuell: 1,
    datum: new Date().toISOString(),
    bezeichnung: '',
    zuordnung: {},
  };
}

// Der aktuelle Sitzplan einer Klasse (wird angelegt, falls er fehlt).
export async function ladeAktuellenPlan(klasseId) {
  let plan = await db.sitzplaene.where({ klasseId, aktuell: 1 }).first();
  if (!plan) {
    plan = leererPlan(klasseId);
    await db.sitzplaene.add(plan);
  }
  return plan;
}

export async function speicherePlan(plan) {
  await db.sitzplaene.put(plan);
}

// ============================ Personen (SuS) ===============================

// Alle (nicht archivierten) SuS einer Klasse, alphabetisch nach Nachname.
export async function ladePersonen(klasseId) {
  const liste = await db.personen.where('klasseId').equals(klasseId).toArray();
  return liste
    .filter((p) => !p.archiviert)
    .sort((a, b) =>
      (a.nachname + ' ' + a.vorname).localeCompare(b.nachname + ' ' + b.vorname, 'de'));
}

// Neue Person (ohne id) oder bestehende Person speichern.
export async function speicherePerson(person) {
  if (!person.id) {
    // Neue Person: beim Aufrufen so behandeln wie die bisher am seltensten Aufgerufenen
    const andere = (await ladePersonen(person.klasseId)).map((p) => p.aufgerufen || 0);
    person.aufgerufen = andere.length ? Math.min(...andere) : 0;
    person.id = neueId();
    // Zufällige Farbe (Farbton 0–359) für den Initialen-Kreis
    person.farbe = Math.floor(Math.random() * 360);
    person.archiviert = false;
  }
  await db.personen.put(person);
  return person;
}

// Wie oft wurde die Person zufällig aufgerufen?
export async function speichereAufrufe(personId, aufgerufen) {
  await db.personen.update(personId, { aufgerufen });
}

// Löscht eine Person, entfernt sie aus dem aktuellen Sitzplan und löscht ihre Beobachtungen.
export async function loeschePerson(person) {
  await db.transaction('rw', db.personen, db.sitzplaene, db.beobachtungen, async () => {
    const plan = await db.sitzplaene.where({ klasseId: person.klasseId, aktuell: 1 }).first();
    if (plan) {
      for (const key of Object.keys(plan.zuordnung)) {
        if (plan.zuordnung[key] === person.id) delete plan.zuordnung[key];
      }
      await db.sitzplaene.put(plan);
    }
    await db.beobachtungen.where('personId').equals(person.id).delete();
    await db.personen.delete(person.id);
  });
}

// ============================ Beobachtungen ================================
//
// Eine Beobachtung hängt an der PERSON (nicht am Platz) und übersteht daher jedes Umsetzen.
//   kategorie: 'mitarbeit' | 'verhalten' | 'notiz' | 'abwesend' | 'leistung' (Leistungskontrolle, siehe unten)
//              | 'sb-<id>' (Schnellbutton, z. B. 'sb-hue')
//   wert:      +1, -1 oder 0 (Notizen, Abwesenheit, Leistungskontrollen)
//   zeitpunkt: ISO-Zeitstempel, z. B. "2026-10-08T07:45:12.000Z" (lässt sich als Text sortieren)
//   text:      optionale Notiz

export async function legeBeobachtungAn({ personId, klasseId, kategorie, wert, text = '' }) {
  const b = { id: neueId(), personId, klasseId, kategorie, wert, text, zeitpunkt: new Date().toISOString() };
  await db.beobachtungen.add(b);
  return b;
}

// Derselbe Eintrag für mehrere Personen auf einmal (z. B. Mitarbeit ✓ für alle Anwesenden).
// "sammel" merkt sich das: Solche Einträge sagen nichts über die einzelne Person (siehe langeOhneMitarbeit).
// Rückgabe: die neuen Einträge (für "Rückgängig")
export async function legeBeobachtungFuerMehrereAn({ personIds, klasseId, kategorie, wert }) {
  const zeitpunkt = new Date().toISOString();
  const liste = personIds.map((personId) => ({ id: neueId(), personId, klasseId, kategorie, wert, text: '', zeitpunkt, sammel: true }));
  await db.beobachtungen.bulkAdd(liste);
  return liste;
}

export async function speichereBeobachtung(b) {
  await db.beobachtungen.put(b);
}

export async function loescheBeobachtung(id) {
  await db.beobachtungen.delete(id);
}

// Mehrere auf einmal löschen bzw. (für "Rückgängig") wieder speichern
export async function loescheBeobachtungen(ids) {
  await db.beobachtungen.bulkDelete(ids);
}

export async function speichereBeobachtungen(liste) {
  await db.beobachtungen.bulkPut(liste);
}

// Alle Beobachtungen einer Klasse ab einem Zeitpunkt (ISO-Text oder null = alle), neueste zuerst
export async function ladeBeobachtungenKlasse(klasseId, ab = null, bis = null) {
  const liste = await db.beobachtungen.where('klasseId').equals(klasseId).toArray();
  return liste
    .filter((b) => (!ab || b.zeitpunkt >= ab) && (!bis || b.zeitpunkt < bis))
    .sort((a, b) => b.zeitpunkt.localeCompare(a.zeitpunkt));
}

// Alle Beobachtungen einer Person, neueste zuerst
export async function ladeBeobachtungenPerson(personId) {
  const liste = await db.beobachtungen.where('personId').equals(personId).toArray();
  return liste.sort((a, b) => b.zeitpunkt.localeCompare(a.zeitpunkt));
}

export async function ladePerson(id) {
  return db.personen.get(id);
}

// ============================ Leistungskontrollen ==========================
//
// Eine Leistungskontrolle (Test, Arbeitsauftrag, Heftkontrolle …) gilt für die ganze Klasse.
// Gespeichert wird sie als eine Beobachtung pro bewerteter Person, alle mit derselben lkId:
//   { …, kategorie: 'leistung', wert: 0, lkId, art: 'Test', titel: 'Bruchrechnung', bewertung: '2' }
// So steht sie wie alles andere im Verlauf, im Backup und im CSV.

export async function ladeLeistungskontrolle(klasseId, lkId) {
  return db.beobachtungen.where('klasseId').equals(klasseId).filter((b) => b.lkId === lkId).toArray();
}

// Speichert eine Leistungskontrolle. bewertungen: Map personId -> Text ('' = nicht bewertet).
// Bestehende Einträge werden geändert, geleerte gelöscht. Einträge von Personen, die nicht in
// bewertungen stehen (archiviert), bekommen nur die neue Art, Bezeichnung und das neue Datum.
export async function speichereLeistungskontrolle({ lkId, klasseId, art, titel, zeitpunkt }, bewertungen) {
  await db.transaction('rw', db.beobachtungen, async () => {
    const vorher = await ladeLeistungskontrolle(klasseId, lkId);
    const alt = new Map(vorher.map((b) => [b.personId, b]));
    const gemeinsam = { klasseId, kategorie: LEISTUNG, wert: 0, lkId, art, titel, zeitpunkt };
    for (const [personId, bewertung] of bewertungen) {
      const b = alt.get(personId);
      if (bewertung) await db.beobachtungen.put({ text: '', ...b, ...gemeinsam, id: b?.id ?? neueId(), personId, bewertung });
      else if (b) await db.beobachtungen.delete(b.id);
    }
    for (const b of vorher) {
      if (!bewertungen.has(b.personId)) await db.beobachtungen.put({ ...b, ...gemeinsam });
    }
  });
}

// Löscht eine Leistungskontrolle. Rückgabe: die gelöschten Einträge (für "Rückgängig")
export async function loescheLeistungskontrolle(klasseId, lkId) {
  const liste = await ladeLeistungskontrolle(klasseId, lkId);
  await db.beobachtungen.bulkDelete(liste.map((b) => b.id));
  return liste;
}

// Alle bisher verwendeten Arten, alphabetisch (Vorschläge beim Eintragen)
export async function ladeLeistungsArten() {
  const liste = await db.beobachtungen.filter((b) => b.kategorie === LEISTUNG).toArray();
  return [...new Set(liste.map((b) => b.art))].sort((a, b) => a.localeCompare(b, 'de'));
}

// ============================ Noten ========================================
//
// Gewichtung für den Notenvorschlag: die eigene der Klasse, sonst die für alle Klassen.

export async function ladeNotenEinstellung(klasse) {
  return { ...NOTEN_STANDARD, ...(klasse.noten ?? await ladeEinstellung('notenStandard', {})) };
}

// fuerAlle: gilt ab jetzt für jede Klasse (eigene Gewichtungen anderer Klassen entfallen)
export async function speichereNotenEinstellung(klasse, einst, fuerAlle) {
  await db.transaction('rw', db.klassen, db.einstellungen, async () => {
    if (fuerAlle) {
      await speichereEinstellung('notenStandard', einst);
      await db.klassen.toCollection().modify((k) => { if (!k.archiviert) delete k.noten; });
    } else {
      await db.klassen.update(klasse.id, { noten: einst });
    }
  });
}

// Speichert selbst festgelegte Noten. liste: [[personId, Note oder null], …], key: "2026-sem1"
export async function speichereNoten(liste, key) {
  await db.transaction('rw', db.personen, async () => {
    for (const [id, note] of liste) {
      await db.personen.where('id').equals(id).modify((p) => {
        p.noten = { ...p.noten, [key]: note };
        if (!note) delete p.noten[key];
      });
    }
  });
}

// ============================ Schnellbuttons ===============================
//
// Die frei konfigurierbaren Knöpfe im Schnellmenü (gelten für alle Klassen).
// Gelöschte Knöpfe bleiben mit "geloescht: true" in der Liste, damit alte
// Einträge weiterhin ihren Namen anzeigen.

export const STANDARD_SCHNELLBUTTONS = [
  { id: 'hue', name: 'Hausübung vergessen', wert: -1 },
  { id: 'material', name: 'Material vergessen', wert: -1 },
];

export async function ladeSchnellbuttons() {
  return ladeEinstellung('schnellbuttons', STANDARD_SCHNELLBUTTONS);
}

export async function speichereSchnellbuttons(liste) {
  await speichereEinstellung('schnellbuttons', liste);
}

// ============================ Versionen der Sitzordnung ====================
//
// Eine Version ist eine eingefrorene Kopie des Sitzplans (aktuell = 0).
// Sie enthält auch das Raster des Raums von damals, damit die Vorschau nach
// einem Umbau oder Raumwechsel noch stimmt.

export async function ladeVersionen(klasseId) {
  const liste = await db.sitzplaene.where({ klasseId, aktuell: 0 }).toArray();
  return liste.sort((a, b) => b.datum.localeCompare(a.datum)); // neueste zuerst
}

export async function ladeVersion(id) {
  return db.sitzplaene.get(id);
}

// Speichert den übergebenen (aktuellen) Plan als neue Version
export async function speichereVersion(plan, bezeichnung = '') {
  const raum = await ladeRaumDerKlasse(plan.klasseId);
  const version = {
    ...kopie(plan),
    id: neueId(),
    aktuell: 0,
    datum: new Date().toISOString(),
    bezeichnung,
    zeilen: raum?.zeilen ?? STANDARD_ZEILEN,
    spalten: raum?.spalten ?? STANDARD_SPALTEN,
    felder: kopie(raum?.felder ?? {}),
  };
  await db.sitzplaene.add(version);
  return version;
}

// Holt eine Version zurück. Der bisherige Plan wird vorher automatisch als Version gesichert.
// Das Raster gehört dem Raum und bleibt, wie es heute ist: Wer damals auf einem
// Platz saß, den es im Raum nicht (mehr) gibt, kommt in "Ohne Platz".
export async function stelleVersionWiederHer(version) {
  const plan = await ladeAktuellenPlan(version.klasseId);
  await speichereVersion(plan, 'Automatisch gesichert vor Wiederherstellen');
  plan.zuordnung = kopie(version.zuordnung);
  const raum = await ladeRaumDerKlasse(version.klasseId);
  for (const key of ohneSitzplatz(plan.zuordnung, raum)) delete plan.zuordnung[key];
  await speicherePlan(plan);
}

export async function loescheVersion(id) {
  await db.sitzplaene.delete(id);
}

// ============================ Reihenfolge der Klassen ======================

// richtung: -1 = nach links, +1 = nach rechts
export async function verschiebeKlasse(klasseId, richtung) {
  const liste = await ladeKlassen();
  const i = liste.findIndex((k) => k.id === klasseId);
  const j = i + richtung;
  if (i < 0 || j < 0 || j >= liste.length) return;
  [liste[i].sortierung, liste[j].sortierung] = [liste[j].sortierung, liste[i].sortierung];
  await db.klassen.bulkPut([liste[i], liste[j]]);
}

// Neue Reihenfolge nach dem Ziehen der Tabs: ids = alle Klassen von links nach rechts
export async function sortiereKlassen(ids) {
  await db.transaction('rw', db.klassen, async () => {
    for (const [i, id] of ids.entries()) await db.klassen.update(id, { sortierung: i + 1 });
  });
}

// ============================ Sicherung (Export/Import) ====================

// Diese Einstellungen gehören zu den Daten und wandern mit ins Backup.
// Gerätebezogenes (PIN, letztes Backup, Ansicht) bleibt auf dem Gerät.
const EINSTELLUNGEN_IM_BACKUP = ['schnellbuttons', 'faecher', 'semester2', 'notenStandard', 'lueckeWochen'];

export async function alleDatenLesen() {
  const einstellungen = (await db.einstellungen.toArray())
    .filter((e) => EINSTELLUNGEN_IM_BACKUP.includes(e.schluessel));
  return {
    klassen: await db.klassen.toArray(),
    raeume: await db.raeume.toArray(),
    schulen: await db.schulen.toArray(),
    stundenplan: await db.stundenplan.toArray(),
    sitzplaene: await db.sitzplaene.toArray(),
    personen: await db.personen.toArray(),
    beobachtungen: await db.beobachtungen.toArray(),
    einstellungen,
  };
}

// Ersetzt ALLE Klassen-Daten durch die übergebenen (Import eines Backups).
export async function alleDatenErsetzen(daten) {
  if (!daten.raeume) daten = aufRaeumeUmstellen(daten); // Backup aus der Zeit vor den Räumen
  // Backups vor v9 haben keine Schulen und keinen Stundenplan: diese Tabellen bleiben dann leer
  const namen = ['klassen', 'raeume', 'schulen', 'stundenplan', 'sitzplaene', 'personen', 'beobachtungen'];
  await db.transaction('rw', [...namen.map((n) => db[n]), db.einstellungen], async () => {
    for (const name of namen) {
      await db[name].clear();
      await db[name].bulkAdd(daten[name] || []);
    }
    for (const e of daten.einstellungen || []) {
      if (EINSTELLUNGEN_IM_BACKUP.includes(e.schluessel)) await db.einstellungen.put(e);
    }
    await db.einstellungen.delete('letzteKlasse');
  });
}

// Löscht wirklich alles (z. B. wenn die PIN vergessen wurde)
export async function alleDatenLoeschen() {
  await db.transaction('rw', db.tables, async () => {
    for (const t of db.tables) await t.clear();
  });
}

// ============================ Umstellung auf Räume =========================
//
// Bis v6 hatte jede Klasse ihr eigenes Raster im Sitzplan und einen frei
// eingetippten Raumnamen; "Raumvorlagen" waren Kopiervorlagen. Diese Funktion
// macht daraus Räume – beim Update der Datenbank und beim Einspielen eines
// älteren Backups. Sie ändert die übergebenen Klassen und Sitzpläne.
//
// Klassen mit demselben Raster kommen in denselben Raum – außer sie hatten
// verschiedene Raumnamen eingetragen (z. B. "EDV Nord" und "EDV Süd").
// Aus jeder Vorlage wird ein Raum; die Sitzordnungen bleiben, wie sie sind.
export function aufRaeumeUmstellen(daten) {
  const raeume = (daten.vorlagen || []).map(({ id, name, zeilen, spalten, felder }) => ({ id, name, zeilen, spalten, felder }));
  const eingetragen = new Map(); // Raum -> Raumname (klein geschrieben), den seine Klassen eingetippt hatten
  const gleich = (a, b) =>
    Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);

  const planVon = new Map(daten.sitzplaene.filter((p) => p.aktuell === 1).map((p) => [p.klasseId, p]));
  const gezeichnet = (k) => Object.keys(planVon.get(k.id)?.felder || {}).length > 0;
  // Zuerst die Klassen mit gezeichnetem Raster – die übrigen finden dann deren Räume am Namen
  const klassen = [...daten.klassen].sort((a, b) => gezeichnet(b) - gezeichnet(a) || a.sortierung - b.sortierung);

  for (const klasse of klassen) {
    const plan = planVon.get(klasse.id);
    const text = (klasse.raum || '').trim();
    const felder = plan?.felder || {};

    let raum = gezeichnet(klasse)
      ? raeume.find((r) => gleich(r.felder, felder)
        && (!text || !eingetragen.has(r) || eingetragen.get(r) === text.toLowerCase()))
      : raeume.find((r) => text && eingetragen.get(r) === text.toLowerCase());

    // Kein passender Raum: einen anlegen. Nur wer weder Raster noch Raumnamen hatte, bleibt ohne Raum.
    if (!raum && (text || gezeichnet(klasse))) {
      // "12" -> "Raum 12", "EDV Nord" bleibt; ohne Angabe "Raum 5a"
      let name = !text ? `Raum ${klasse.name}` : /^\d/.test(text) ? `Raum ${text}` : text;
      if (raeume.some((r) => r.name === name)) name += ` (${klasse.name})`;
      raum = {
        id: neueId(), name,
        zeilen: plan?.zeilen ?? STANDARD_ZEILEN,
        spalten: plan?.spalten ?? STANDARD_SPALTEN,
        felder,
      };
      raeume.push(raum);
    }
    if (raum && text && !eingetragen.has(raum)) eingetragen.set(raum, text.toLowerCase());

    klasse.raumId = raum ? raum.id : null;
    delete klasse.raum;
    if (plan) { delete plan.zeilen; delete plan.spalten; delete plan.felder; }
  }

  const { vorlagen, ...rest } = daten;
  return { ...rest, raeume };
}

// ============================ Einstellungen ================================

export async function ladeEinstellung(schluessel, standard = null) {
  const eintrag = await db.einstellungen.get(schluessel);
  return eintrag ? eintrag.wert : standard;
}

export async function speichereEinstellung(schluessel, wert) {
  await db.einstellungen.put({ schluessel, wert });
}

// ============================ Speicherschutz ===============================

// Bittet den Browser, die Daten nicht automatisch zu löschen, wenn der
// Speicher knapp wird. Gibt true zurück, wenn das gewährt wurde.
export async function dauerhaftSpeichern() {
  if (!navigator.storage || !navigator.storage.persist) return false;
  if (await navigator.storage.persisted()) return true;
  return navigator.storage.persist();
}
