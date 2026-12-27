"use strict";

const { ideaLink, buildIdeaEmail } = require("../../../src/api/guest-idea/email");
const de = require("../../../de.json");
const en = require("../../../en.json");

const { VORPRUEFUNG_REVIEW_PAGE } = process.env;
beforeEach(() => {
  process.env.VORPRUEFUNG_REVIEW_PAGE = "https://x.de/review/";
  global.strapi = { log: { error: jest.fn() } };
});
afterAll(() => {
  if (VORPRUEFUNG_REVIEW_PAGE === undefined) delete process.env.VORPRUEFUNG_REVIEW_PAGE;
  else process.env.VORPRUEFUNG_REVIEW_PAGE = VORPRUEFUNG_REVIEW_PAGE;
});

const mail = (changes) =>
  buildIdeaEmail({
    event: "created", language: "de", recipientName: "Lea", ideaId: 3, title: "Spielplatz", guestName: "Max", ...changes,
  });
const MEETING = {
  decision: "meeting", text: "Gern", wantsPhoneCall: true, wantsOnsiteMeeting: true,
  suggestedDates: ["2027-01-10T09:30:00.000Z", "2027-07-10T09:30:00.000Z"],
};

test("the link uses the host of the review page", () => {
  expect(ideaLink(3)).toBe("https://x.de/ideas/3");
  expect(mail().html).toContain('href="https://x.de/ideas/3"');
});

test.each([undefined, "", "not a url", "javascript:alert(1)"])("review page %p -> mail without a button, logged", (page) => {
  if (page === undefined) delete process.env.VORPRUEFUNG_REVIEW_PAGE;
  else process.env.VORPRUEFUNG_REVIEW_PAGE = page;
  expect(ideaLink(3)).toBeNull();
  expect(mail().html).not.toContain("<a ");
  expect(global.strapi.log.error).toHaveBeenCalled();
});

test("everything a user typed is escaped in the body", () => {
  const evil = "<b>x</b>";
  const { html } = mail({ event: "guestReply", title: evil, guestName: evil, recipientName: evil, message: { text: evil } });
  expect(html).not.toContain(evil);
  expect(html.match(/&lt;b&gt;x&lt;\/b&gt;/g).length).toBeGreaterThanOrEqual(4);
});

test("line breaks: none in the subject, kept in the message", () => {
  const { subject, html } = mail({ event: "guestReply", title: "a\r\nBcc: x@y.de", message: { text: "eins\nzwei" } });
  expect(subject).not.toMatch(/[\r\n]/);
  expect(html).toContain("eins<br />zwei");
});

test("a meeting lists contact options and dates in German local time", () => {
  const { html } = mail({ event: "decision", message: MEETING });
  expect(html).toContain("10.01.2027, 10:30");
  expect(html).toContain("10.07.2027, 11:30");
  expect(html).toContain(de.guestIdeaMailPhone);
  expect(html).toContain(de.guestIdeaMailOnsite);
});

const CASES = [
  ["created"], ["edited"], ["guestReply", { text: "Hallo" }], ["leaderReply", { text: "Hallo" }],
  ["decision", { decision: "accepted", text: "Hallo" }], ["decision", { decision: "rejected", text: "Hallo" }],
  ["decision", MEETING],
];
test.each(["de", "en"])("every event has a subject and a text in %s", (language) => {
  const subjects = CASES.map(([event, message]) => {
    const { subject, html } = mail({ event, language, message });
    expect(`${subject}${html}`).not.toMatch(/guestIdea|undefined|\{\w+\}/);
    expect(subject).toContain("Spielplatz");
    if (message) expect(html).toContain(message.text);
    return subject;
  });
  expect(new Set(subjects).size).toBe(CASES.length);
});

test("English mails are English", () => {
  expect(mail({ language: "en" }).html).toContain("Hello Lea,");
  expect(mail({ language: "en" }).html).not.toMatch(/Guten Tag|Vielen Dank/);
});

test("all texts of the feature exist in both languages, flat and without dots", () => {
  const keys = (dict) => Object.keys(dict).filter((key) => /^guestIdea/.test(key));
  expect(keys(de).length).toBeGreaterThan(20);
  expect(keys(en).sort()).toEqual(keys(de).sort());
  keys(de).forEach((key) => {
    expect(key).not.toContain(".");
    expect(typeof de[key]).toBe("string");
    expect(typeof en[key]).toBe("string");
  });
});

test("every error key the input checks can return has a text", () => {
  const fs = require("fs");
  const path = require("path");
  ["input", "files", "controllers/guest-idea"].forEach((file) => {
    const source = fs.readFileSync(path.join(__dirname, "../../../src/api/guest-idea", `${file}.js`), "utf8");
    const used = [...source.matchAll(/"(guestIdeas?[A-Z]\w+|invalidRequestData)"/g)].map(([, key]) => key);
    used.filter((key) => key !== "guestIdeasEnabled").forEach((key) => expect(de).toHaveProperty([key]));
  });
});
