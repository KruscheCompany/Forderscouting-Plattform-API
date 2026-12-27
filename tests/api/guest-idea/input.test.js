"use strict";

const { parseIdea, parseKeepIds, checkFiles, parseDecision, parseReply } = require("../../../src/api/guest-idea/input");

const VALID = {
  title: "Spielplatz",
  startingCondition: "Alt",
  goals: "Neu",
  content: "Bauen",
  valuesAndBenefits: "Freude",
};
const idea = (changes) => parseIdea({ data: { ...VALID, ...changes } });

describe("parseIdea", () => {
  test("accepts an object and the JSON string a multipart form sends", () => {
    expect(parseIdea({ data: JSON.stringify(VALID) }).data).toMatchObject(VALID);
    expect(idea().data).toMatchObject(VALID);
  });

  test.each(["title", "startingCondition", "goals", "content", "valuesAndBenefits"])(
    "%s is required, blanks do not count",
    (field) => {
      expect(idea({ [field]: "   " })).toEqual({ error: "guestIdeaRequiredFields" });
      expect(idea({ [field]: undefined })).toEqual({ error: "guestIdeaRequiredFields" });
    }
  );

  test("optional fields are cleared when missing, so an edit can empty them", () => {
    expect(idea().data).toEqual({ ...VALID, timeline: null, uploadDescription: null, financialPlan: null, links: [] });
  });

  test("anything the guest may not set is dropped", () => {
    const { data } = idea({
      id: 9, status: "accepted", owner: 1, municipality: 2, location: 3, unreadForGuest: true, contentVersion: 7, ownerName: "X",
    });
    expect(Object.keys(data).sort()).toEqual(
      ["content", "financialPlan", "goals", "links", "startingCondition", "timeline", "title", "uploadDescription", "valuesAndBenefits"]
    );
  });

  test("financial plan and links keep only their known fields", () => {
    const { data } = idea({
      financialPlan: { id: 4, description: "Plan", costAndFinance: [{ id: 1, title: "Eigenmittel", value: "10", x: 1 }] },
      links: [{ id: 5, title: "Seite", link: "https://example.de", x: 1 }],
    });
    expect(data.financialPlan).toEqual({ description: "Plan", costAndFinance: [{ title: "Eigenmittel", value: "10" }] });
    expect(data.links).toEqual([{ title: "Seite", link: "https://example.de" }]);
  });

  test.each([["broken JSON", "{oops"], ["array", "[]"], ["null", "null"], ["missing", undefined]])(
    "%s is refused",
    (_name, data) => expect(parseIdea({ data })).toEqual({ error: "invalidRequestData" })
  );

  test("an object where a text belongs is refused", () => {
    expect(idea({ title: { $ne: 1 } })).toEqual({ error: "invalidRequestData" });
    expect(idea({ timeline: ["a"] })).toEqual({ error: "invalidRequestData" });
    expect(idea({ links: "x" })).toEqual({ error: "invalidRequestData" });
    expect(idea({ financialPlan: "x" })).toEqual({ error: "invalidRequestData" });
  });

  test.each(["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "www.example.de", ""])(
    "link %p is refused",
    (link) => expect(idea({ links: [{ title: "a", link }] })).toEqual({ error: "guestIdeaInvalidLink" })
  );

  test("http and https links pass", () => {
    const links = [{ title: "a", link: "http://a.de" }, { title: "b", link: "https://b.de/x?y=1" }];
    expect(idea({ links }).data.links).toEqual(links);
  });

  test("length limits", () => {
    expect(idea({ title: "x".repeat(200) }).data).toBeDefined();
    expect(idea({ title: "x".repeat(201) })).toEqual({ error: "guestIdeaTooLong" });
    expect(idea({ goals: "x".repeat(20001) })).toEqual({ error: "guestIdeaTooLong" });
    expect(idea({ financialPlan: { description: "x".repeat(20001) } })).toEqual({ error: "guestIdeaTooLong" });
  });
});

describe("parseKeepIds", () => {
  test("reads both lists and drops what is not an id", () => {
    expect(parseKeepIds({ data: JSON.stringify({ keepMedia: [1, "2", "x", -1], keepFiles: [3] }) })).toEqual({
      media: [1, 2],
      files: [3],
    });
    expect(parseKeepIds({ data: "{}" })).toEqual({ media: [], files: [] });
  });
});

const MB = 1024 * 1024;
const PDF = { name: "plan.pdf", type: "application/pdf", size: 1000 };
const JPG = { name: "Foto.JPG", type: "image/jpeg", size: 1000 };

describe("checkFiles", () => {
  test("takes single files and lists", () => {
    expect(checkFiles({ "files.media": JPG, "files.files": [PDF, PDF] }, 0)).toEqual({ media: [JPG], files: [PDF, PDF] });
    expect(checkFiles(undefined, 0)).toEqual({ media: [], files: [] });
  });

  test.each(["a.svg", "a.html", "a.pdf.exe", "noext"])("%s is refused", (name) => {
    expect(checkFiles({ "files.files": { ...PDF, name } }, 0)).toEqual({ error: "guestIdeaFileType" });
  });

  test("extension and reported type must both fit", () => {
    expect(checkFiles({ "files.files": { ...PDF, type: "text/html" } }, 0)).toEqual({ error: "guestIdeaFileType" });
  });

  test("images and documents cannot be swapped", () => {
    expect(checkFiles({ "files.files": JPG }, 0)).toEqual({ error: "guestIdeaFileType" });
    expect(checkFiles({ "files.media": PDF }, 0)).toEqual({ error: "guestIdeaFileType" });
  });

  test("one bad file refuses all", () => {
    expect(checkFiles({ "files.files": [PDF, { ...PDF, name: "x.html" }] }, 0)).toEqual({ error: "guestIdeaFileType" });
  });

  test("an unknown file field is refused", () => {
    expect(checkFiles({ "files.owner": PDF }, 0)).toEqual({ error: "invalidRequestData" });
  });

  test("at most 10, counting the kept ones", () => {
    expect(checkFiles({ "files.files": [PDF, PDF] }, 8).error).toBeUndefined();
    expect(checkFiles({ "files.files": [PDF, PDF, PDF] }, 8)).toEqual({ error: "guestIdeaTooManyFiles" });
  });

  test("10 MB passes, one byte more does not", () => {
    expect(checkFiles({ "files.files": { ...PDF, size: 10 * MB } }, 0).error).toBeUndefined();
    expect(checkFiles({ "files.files": { ...PDF, size: 10 * MB + 1 } }, 0)).toEqual({ error: "guestIdeaFileTooLarge" });
  });
});

describe("parseDecision", () => {
  const base = { decisionType: "positiv", responseText: "Gut", contentVersion: 2, currentStatus: "open" };

  beforeEach(() => jest.spyOn(Date, "now").mockReturnValue(Date.parse("2027-01-01T00:00:00.000Z")));
  afterEach(() => jest.restoreAllMocks());

  test("dates must be texts in the future", () => {
    const withDate = (date) => parseDecision({ ...base, decisionType: "ruecksprache", wantsOnsiteMeeting: true, suggestedDates: [date] }, { hasPhone: true });
    expect(withDate("2026-12-31T10:00:00.000Z")).toEqual({ error: "guestIdeaDatePast" });
    expect(withDate(null)).toEqual({ error: "guestIdeaDecisionIncomplete" });
    expect(withDate(1893456000000)).toEqual({ error: "guestIdeaDecisionIncomplete" });
    expect(withDate("2027-01-02T10:00:00.000Z")).toHaveProperty("data");
  });

  test("without the status the person saw it is refused", () => {
    expect(parseDecision({ ...base, currentStatus: undefined }, { hasPhone: true })).toEqual({ error: "invalidRequestData" });
    expect(parseDecision({ ...base, currentStatus: { $ne: "x" } }, { hasPhone: true })).toEqual({ error: "invalidRequestData" });
  });

  const meeting = {
    ...base, decisionType: "ruecksprache", wantsPhoneCall: true, suggestedDates: ["2027-01-10T10:00:00.000Z"],
  };
  const withPhone = { hasPhone: true };

  test.each([["positiv", "accepted"], ["negativ", "rejected"]])("%s -> %s", (decisionType, decision) => {
    expect(parseDecision({ ...base, decisionType }, withPhone)).toEqual({
      data: { decision, text: "Gut", wantsPhoneCall: false, wantsOnsiteMeeting: false, suggestedDates: null, contentVersion: 2, currentStatus: "open" },
    });
  });

  test("ruecksprache -> meeting with dates", () => {
    expect(parseDecision(meeting, withPhone).data).toMatchObject({
      decision: "meeting", wantsPhoneCall: true, suggestedDates: meeting.suggestedDates,
    });
  });

  test("the phone option needs a phone number", () => {
    expect(parseDecision(meeting, { hasPhone: false })).toEqual({ error: "guestIdeaNoPhone" });
    expect(parseDecision({ ...meeting, wantsPhoneCall: false, wantsOnsiteMeeting: true }, { hasPhone: false }).data).toBeDefined();
  });

  test("contact options are ignored outside a meeting request", () => {
    expect(parseDecision({ ...base, wantsPhoneCall: true }, { hasPhone: false }).data.wantsPhoneCall).toBe(false);
  });

  test("an explanation is required and limited", () => {
    expect(parseDecision({ ...base, responseText: "  " }, withPhone)).toEqual({ error: "guestIdeaDecisionIncomplete" });
    expect(parseDecision({ ...base, responseText: { a: 1 } }, withPhone)).toEqual({ error: "invalidRequestData" });
    expect(parseDecision({ ...base, responseText: "x".repeat(20001) }, withPhone)).toEqual({ error: "guestIdeaTooLong" });
  });

  test("without contentVersion it is refused", () => {
    expect(parseDecision({ ...base, contentVersion: undefined }, withPhone)).toEqual({ error: "invalidRequestData" });
  });
});

describe("parseReply", () => {
  test("trims, requires and limits the text", () => {
    expect(parseReply({ text: " Danke " })).toEqual({ text: "Danke" });
    expect(parseReply({ text: " " })).toEqual({ error: "guestIdeaReplyRequired" });
    expect(parseReply({})).toEqual({ error: "guestIdeaReplyRequired" });
    expect(parseReply({ text: { a: 1 } })).toEqual({ error: "guestIdeaReplyRequired" });
    expect(parseReply({ text: "x".repeat(20001) })).toEqual({ error: "guestIdeaTooLong" });
  });
});
