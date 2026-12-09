"use strict";

const { t } = require("../../src/utils/i18n");
const de = require("../../de.json");
const en = require("../../en.json");
const { NO_PROJECTS } = require("../../src/utils/scope-resolver");

const ctxFor = (acceptLanguage) => ({ request: { headers: acceptLanguage ? { "accept-language": acceptLanguage } : {} } });
const GERMAN = ctxFor("de-DE");
const ENGLISH = ctxFor("en-US");

// Every user-facing message of the district roles, as
// the key the code passes to t(), with the German text it must resolve to.
// Keys with a final period or internal periods are dot-free camelCase keys:
// the translation sync re-nests keys on ".", and t() only resolves flat keys.
const MESSAGES = {
  "Diese Verwaltung gehört nicht zu Ihrem Landkreis": "Diese Verwaltung gehört nicht zu Ihrem Landkreis",
  projectCreateNoMunicipalityUsers:
    "Diese Verwaltung hat noch keine Benutzer*innen. Ein Projekt kann erst angelegt werden, wenn es dort Benutzer*innen gibt.",
  "Der gewählte Ort liegt nicht in Ihrem Landkreis": "Der gewählte Ort liegt nicht in Ihrem Landkreis",
  "Bitte wählen Sie eine*n Benutzer*in dieser Verwaltung aus": "Bitte wählen Sie eine*n Benutzer*in dieser Verwaltung aus",
  "Ihrem Konto ist keine Verwaltung zugewiesen": "Ihrem Konto ist keine Verwaltung zugewiesen",
  "Ihrem Konto ist kein Landkreis zugewiesen": "Ihrem Konto ist kein Landkreis zugewiesen",
  "Nur die Landkreisleitung darf die Priorisierung ändern": "Nur die Landkreisleitung darf die Priorisierung ändern",
  prioritizedProjectMunicipalityListReadOnly:
    "Die Priorisierung einer Verwaltung kann nur von deren Koordinator*in geändert werden.",
  prioritizedProjectNotInDistrict: "Diese Projektidee gehört nicht zu Ihrem Landkreis.",
  requestSingleDocument: "Eine Anfrage muss sich auf genau ein Dokument beziehen.",
  watchlistSingleDocument: "Ein Merklisteneintrag muss sich auf genau ein Dokument beziehen.",
  watchlistReadOnly: "Merklisteneinträge können nicht geändert werden.",
  "Sie sind nicht berechtigt, diese Förder-Kurzinfo zu merken": "Sie sind nicht berechtigt, diese Förder-Kurzinfo zu merken",
  "Unbekannte Rolle": "Unbekannte Rolle",
  "Sie sind nicht berechtigt, Benutzer*innen mit dieser Rolle anzulegen":
    "Sie sind nicht berechtigt, Benutzer*innen mit dieser Rolle anzulegen",
  districtLeaderSingleLeader: "Es kann nur eine*n Landkreis-Koordinator*in pro Landkreis geben.",
  "Ein*e Landkreis-Benutzer*in muss genau einem Landkreis zugeordnet sein":
    "Ein*e Landkreis-Benutzer*in muss genau einem Landkreis zugeordnet sein",
  "Bitte weisen Sie dem Benutzer eine Verwaltung zu":
    "Bitte weisen Sie dem Benutzer eine Verwaltung zu",
  "Sie sind nicht berechtigt, für diese Projektidee eine Anfrage zu stellen":
    "Sie sind nicht berechtigt, für diese Projektidee eine Anfrage zu stellen",
  "Sie sind nicht berechtigt, diese Projektidee zu merken": "Sie sind nicht berechtigt, diese Projektidee zu merken",
  "Sie sind nicht berechtigt, diese Aktion durchzuführen": "Sie sind nicht berechtigt, diese Aktion durchzuführen",
  projectOutsideLocationAccess: "Sie haben keinen Zugriff auf Projekte außerhalb Ihres Standorts.",
  "Ein Projekt kann nicht gleichzeitig einer Verwaltung und einem Landkreis zugeordnet werden":
    "Ein Projekt kann nicht gleichzeitig einer Verwaltung und einem Landkreis zugeordnet werden",
};

describe("district-role messages", () => {
  test.each(Object.entries(MESSAGES))("%s resolves to German by default and for de", (key, german) => {
    expect(t(GERMAN, key)).toBe(german);
    expect(t(ctxFor(), key)).toBe(german);
  });

  test.each(Object.keys(MESSAGES))("%s resolves to a real English string for en", (key) => {
    const english = t(ENGLISH, key);
    expect(english).not.toBe(key);
    expect(english).not.toBe(t(GERMAN, key));
    expect(english.length).toBeGreaterThan(0);
  });

  test.each(Object.keys(MESSAGES))("%s is a flat string entry in both dictionaries", (key) => {
    expect(typeof de[key]).toBe("string");
    expect(typeof en[key]).toBe("string");
  });

  test("keys with an internal or final period are not used (the sync would re-nest them)", () => {
    for (const key of Object.keys(MESSAGES)) expect(key).not.toContain(".");
  });
});

describe("NO_PROJECTS", () => {
  test("is deep-frozen so a shared match-nothing clause cannot be altered", () => {
    expect(Object.isFrozen(NO_PROJECTS)).toBe(true);
    expect(Object.isFrozen(NO_PROJECTS.id)).toBe(true);
    expect(() => {
      NO_PROJECTS.id.$lt = 1000;
    }).toThrow(TypeError);
    expect(NO_PROJECTS).toEqual({ id: { $lt: 0 } });
  });
});
