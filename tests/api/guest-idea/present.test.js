"use strict";

const { presentListItem, presentIdea, reopenedBy } = require("../../../src/api/guest-idea/present");
const { createFakeStrapi } = require("./fake-strapi");

const fake = createFakeStrapi();
const [GUEST, LEADER, ADMIN] = [5, 6, 9].map(fake.user);

test("contact is exactly email and phone, for leader and admin only", () => {
  const idea = fake.addIdea();
  [LEADER, ADMIN].forEach((viewer) => {
    const shown = presentIdea(idea, [], viewer);
    expect(shown.contact).toEqual({ email: "user5@example.de", phone: "0123" });
    expect(shown.guestState).toBe("active");
  });
  const own = presentIdea(idea, [], GUEST);
  expect(own).not.toHaveProperty("contact");
  expect(own).not.toHaveProperty("guestState");
});

test("no record leaks through: owner, author, municipality and user_detail are never returned", () => {
  const idea = fake.addIdea({ files: [{ id: 1, name: "a", url: "/a", ext: ".pdf", size: 2, hash: "secret", provider: "local" }] });
  const message = { id: 1, kind: "reply", text: "x", fromGuest: false, authorName: "L", author: LEADER, createdAt: "2027" };
  const shown = presentIdea(idea, [message], LEADER);
  expect(Object.keys(shown).sort()).toEqual([
    "contact", "content", "contentVersion", "createdAt", "files", "financialPlan", "goals", "guestState", "id",
    "lastActivityAt", "links", "location", "media", "messages", "ownerName", "startingCondition", "status",
    "timeline", "title", "unread", "uploadDescription", "valuesAndBenefits",
  ]);
  expect(shown.files).toEqual([{ id: 1, name: "a", url: "/a", ext: ".pdf", size: 2 }]);
  expect(shown.messages[0]).not.toHaveProperty("author");
  expect(shown.location).toEqual({ id: 11, title: "Löwenstedt" });
});

test("deleted account: name stays, contact goes", () => {
  expect(presentIdea(fake.addIdea({ owner: null }), [], LEADER)).toMatchObject({
    ownerName: "Name 5", contact: null, guestState: "deleted",
  });
});

test("owner with another role: contact goes", () => {
  expect(presentIdea(fake.addIdea({ owner: fake.user(1) }), [], LEADER)).toMatchObject({
    contact: null, guestState: "roleChanged",
  });
});

test("a missing phone number is null", () => {
  const owner = { ...GUEST, user_detail: { phone: " " } };
  expect(presentIdea(fake.addIdea({ owner }), [], LEADER).contact).toEqual({ email: "user5@example.de", phone: null });
});

test("the list shows the viewer's own unread flag and no contact details", () => {
  const idea = fake.addIdea({ unreadForGuest: true });
  expect(presentListItem(idea, GUEST).unread).toBe(true);
  expect(presentListItem(idea, LEADER).unread).toBe(false);
  expect(presentListItem({ ...idea, unreadForMunicipality: true }, ADMIN).unread).toBe(false);
  expect(Object.keys(presentListItem(idea, LEADER)).sort()).toEqual([
    "createdAt", "excerpt", "id", "image", "lastActivityAt", "location", "ownerName", "reopened", "status", "title", "unread",
  ]);
});

describe("list preview", () => {
  test("excerpt is one line, cut at a word", () => {
    expect(presentListItem(fake.addIdea({ startingCondition: " Der Platz\n\nist zu. " }), LEADER).excerpt).toBe("Der Platz ist zu.");
    const { excerpt } = presentListItem(fake.addIdea({ startingCondition: "Wort ".repeat(200) }), LEADER);
    expect(excerpt.length).toBeLessThanOrEqual(301);
    expect(excerpt).toMatch(/Wort…$/);
    expect(presentListItem(fake.addIdea({ startingCondition: "x".repeat(400) }), LEADER).excerpt).toHaveLength(301);
  });

  test("image is the first one, in the small size if there is one", () => {
    const media = [{ id: 1, name: "a.jpg", url: "/a", hash: "h", formats: { small: { url: "/small_a" } } }, { id: 2, name: "b", url: "/b" }];
    expect(presentListItem(fake.addIdea({ media }), LEADER).image).toEqual({ id: 1, name: "a.jpg", url: "/small_a" });
    expect(presentListItem(fake.addIdea({ media: media.slice(1) }), LEADER).image).toEqual({ id: 2, name: "b", url: "/b" });
    expect(presentListItem(fake.addIdea(), LEADER).image).toBeNull();
  });
});

test("reopenedBy: the last decision that an edit came after", () => {
  const decision = (value) => ({ kind: "decision", decision: value });
  const edited = (createdAt) => ({ kind: "edited", createdAt });
  expect(reopenedBy([])).toBeNull();
  expect(reopenedBy([edited("1")])).toBeNull();
  expect(reopenedBy([decision("rejected")])).toBeNull();
  expect(reopenedBy([decision("rejected"), edited("1"), edited("2")])).toEqual({ decision: "rejected", at: "2" });
  expect(reopenedBy([decision("rejected"), edited("1"), decision("meeting"), edited("3")])).toEqual({ decision: "meeting", at: "3" });
});

test("a message says whether the viewer wrote it, not who did", () => {
  const messages = [{ id: 1, author: { id: 6 } }, { id: 2, author: { id: 16 } }, { id: 3, author: null }];
  expect(presentIdea(fake.addIdea(), messages, LEADER).messages.map(({ own }) => own)).toEqual([true, false, false]);
});

describe("guest list", () => {
  const decision = { id: 1, kind: "decision", decision: "meeting", text: "Gern.\n\nWann?", wantsPhoneCall: false, wantsOnsiteMeeting: true, suggestedDates: ["2027-01-11"], fromGuest: false, authorName: "Leitung", author: LEADER, createdAt: "1" };
  const reply = { id: 2, kind: "reply", text: "Bitte mit Lageplan", fromGuest: false, authorName: "Leitung", createdAt: "2" };
  const own = { id: 3, kind: "reply", text: "Ja", fromGuest: true, createdAt: "3" };

  test("the answer, and what is new from the municipality, without names", () => {
    const shown = presentListItem(fake.addIdea({ status: "meeting", unreadForGuest: true }), GUEST, [decision, reply, own]);
    expect(shown.answer).toEqual({ kind: "decision", decision: "meeting", text: "Gern. Wann?", wantsPhoneCall: false, wantsOnsiteMeeting: true, suggestedDates: ["2027-01-11"], createdAt: "1" });
    expect(shown.news).toMatchObject({ kind: "reply", text: "Bitte mit Lageplan", createdAt: "2" });
    expect(shown).not.toHaveProperty("reopened");
  });

  test("read: no news; open again: the old answer no longer counts", () => {
    expect(presentListItem(fake.addIdea({ status: "meeting", unreadForGuest: false }), GUEST, [decision]).news).toBeNull();
    expect(presentListItem(fake.addIdea({ status: "open", unreadForGuest: false }), GUEST, [decision])).toMatchObject({ answer: null, news: null });
  });

  test("leader and admin do not get these fields", () => {
    [LEADER, ADMIN].forEach((viewer) => expect(presentListItem(fake.addIdea(), viewer, [decision])).not.toHaveProperty("answer"));
  });
});
