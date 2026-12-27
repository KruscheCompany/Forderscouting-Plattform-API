"use strict";

const { buildEmailHtml } = require("../../src/utils/email-template");

describe("buildEmailHtml", () => {
  test("uses the default greeting when none is given", () => {
    const html = buildEmailHtml({ bodyHtml: "<p>Hallo Welt</p>" });
    expect(html).toContain("Hallo,");
  });

  test("uses a custom greeting when given", () => {
    const html = buildEmailHtml({ greeting: "Guten Tag Anna,", bodyHtml: "<p>x</p>" });
    expect(html).toContain("Guten Tag Anna,");
    expect(html).not.toContain(">Hallo,<");
  });

  test("includes the body content verbatim", () => {
    const html = buildEmailHtml({ bodyHtml: "<p>Ein Test-Inhalt</p>" });
    expect(html).toContain("Ein Test-Inhalt");
  });

  test("omits any button/link markup when no cta is given", () => {
    const html = buildEmailHtml({ bodyHtml: "<p>x</p>" });
    expect(html).not.toContain("Falls der Button nicht funktioniert");
  });

  test("renders the cta button and fallback link when given", () => {
    const html = buildEmailHtml({
      bodyHtml: "<p>x</p>",
      cta: { label: "Zur Vorprüfung", url: "https://app.example.com/review/tok-1" },
    });
    expect(html).toContain("Zur Vorprüfung");
    expect(html).toContain("https://app.example.com/review/tok-1");
    expect(html).toContain("Falls der Button nicht funktioniert");
  });

  test("always includes the platform header and footer disclaimer", () => {
    const html = buildEmailHtml({ bodyHtml: "<p>x</p>" });
    expect(html).toContain("Projektkompass Kommune");
    expect(html).toContain(
      "Diese E-Mail wurde automatisch von der Interkommunalen Förderscouting-Plattform Nordfriesland versendet."
    );
  });
});

describe("language", () => {
  const input = { bodyHtml: "<p>x</p>", cta: { label: "L", url: "https://a.de/1" } };

  test("German stays the default and exactly as it was", () => {
    const hash = require("crypto").createHash("sha256").update(buildEmailHtml(input)).digest("hex");
    expect(hash).toBe("49e31cbf14a51a4a1333707ad204f412d1cdf2861b00a17e5965151ab9ae3751");
    expect(buildEmailHtml({ ...input, language: "de" })).toBe(buildEmailHtml(input));
  });

  test("English has no German left", () => {
    const html = buildEmailHtml({ ...input, language: "en" });
    expect(html).toContain(">Hello,<");
    expect(html).toContain("Thank you!");
    expect(html).not.toMatch(/Hallo|Falls der|Vielen Dank|automatisch/);
  });
});
