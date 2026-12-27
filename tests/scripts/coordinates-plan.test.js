"use strict";

const { utm32ToLatLng, parsePlaces, planCoordinates } = require("../../scripts/locations/coordinates-plan");

const place = (overrides) => ({
  type: "AX_Ortslage",
  name: "Neukirchen",
  gemeinde: "Neukirchen",
  administration: "Südtondern",
  east: 500000,
  north: 6000000,
  ...overrides,
});
const location = (overrides) => ({
  id: 1,
  title: "Neukirchen",
  municipality: "Amt Südtondern",
  latitude: null,
  ...overrides,
});

test("converts UTM 32N to latitude and longitude", () => {
  // Reference values: zone centre, and the UTM example of the Kölner Dom.
  expect(utm32ToLatLng(500000, 6000000).longitude).toBe(9);
  const cologne = utm32ToLatLng(356386, 5645298);
  expect(cologne.latitude).toBeCloseTo(50.9413, 2);
  expect(cologne.longitude).toBeCloseTo(6.9572, 2);
});

test("reads places from the CSV and skips other objects", () => {
  const csv = [
    "\uFEFFNNID;OBA;NAME;GEMEINDE;VERWGEM;RECHTS;HOCH",
    "1;AX_Ortslage;Viöl;Viöl;Viöl;512000.5;6045000.5",
    "2;AX_Gewaesser;Arlau;;;1;2",
    "",
  ].join("\r\n");
  expect(parsePlaces(csv)).toEqual([
    { type: "AX_Ortslage", name: "Viöl", gemeinde: "Viöl", administration: "Viöl", east: 512000.5, north: 6045000.5 },
  ]);
});

test("the administration decides between villages of the same name", () => {
  const elsewhere = place({ administration: "Oldenburg-Land", east: 630000 });
  const { updates } = planCoordinates([location()], [elsewhere, place()]);
  expect(updates).toHaveLength(1);
  expect(updates[0].longitude).toBe(9);
});

test("a village of the same name in another administration is no match", () => {
  const { updates, notFound } = planCoordinates([location()], [place({ administration: "Oldenburg-Land", gemeinde: "Borna" })]);
  expect(updates).toEqual([]);
  expect(notFound).toHaveLength(1);
});

test("the village beats the municipality of the same name", () => {
  const { updates } = planCoordinates([location()], [place({ type: "AX_Gemeinde", east: 510000 }), place()]);
  expect(updates[0].longitude).toBe(9);
});

test.each([
  ["List", "List auf Sylt"],
  ["Kampen", "Kampen (Sylt)"],
])("%s is found as %s", (title, name) => {
  const row = location({ title, municipality: "Gemeinde Sylt/Amt Landschaft Sylt" });
  const { updates } = planCoordinates([row], [place({ name, gemeinde: name, administration: "Landschaft Sylt" })]);
  expect(updates).toHaveLength(1);
});

test("two equally good places are left to an admin", () => {
  const { updates, ambiguous } = planCoordinates([location()], [place(), place({ east: 520000 })]);
  expect(updates).toEqual([]);
  expect(ambiguous).toHaveLength(1);
});

test("coordinates that are set stay as they are", () => {
  const { updates, alreadySet } = planCoordinates([location({ latitude: 54.8 })], [place()]);
  expect(updates).toEqual([]);
  expect(alreadySet).toBe(1);
});
