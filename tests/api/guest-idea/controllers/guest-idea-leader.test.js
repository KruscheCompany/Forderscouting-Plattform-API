"use strict";

jest.mock("../../../../src/api/guest-idea/notify", () => ({
  notifyMunicipality: jest.fn(async () => {}),
  notifyGuest: jest.fn(async () => {}),
}));

const { notifyGuest } = require("../../../../src/api/guest-idea/notify");
const createController = require("../../../../src/api/guest-idea/controllers/guest-idea");
const { createFakeStrapi, makeCtx } = require("../fake-strapi");

let fake;
let controller;
const call = (action, userId, options = {}) =>
  controller[action](makeCtx({ user: fake.user(userId), ...options }));
const decide = (userId, id, body = {}) =>
  call("decide", userId, {
    params: { id },
    body: { decisionType: "positiv", responseText: "Gute Idee", contentVersion: 1, currentStatus: "open", ...body },
  });
const PHONE = { decisionType: "ruecksprache", wantsPhoneCall: true, suggestedDates: ["2027-01-10T10:00:00.000Z"] };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, "now").mockReturnValue(Date.parse("2027-01-01T00:00:00.000Z"));
  fake = createFakeStrapi();
  controller = createController({ strapi: fake.strapi });
});

afterEach(() => jest.restoreAllMocks());

describe("decide", () => {
  // A guest reply that arrived while the leader was writing must stay unread.
  test("sets the status, records it, tells the guest and leaves the own unread flag", async () => {
    const idea = fake.addIdea({ unreadForMunicipality: true });
    const res = await decide(6, idea.id);
    expect(idea).toMatchObject({ status: "accepted", contentVersion: 1, unreadForGuest: true, unreadForMunicipality: true });
    expect(fake.messages[0]).toMatchObject({
      kind: "decision", decision: "accepted", text: "Gute Idee", fromGuest: false, authorName: "Name 6",
    });
    expect(res).toMatchObject({ status: "accepted", messages: [{ decision: "accepted" }] });
    expect(notifyGuest).toHaveBeenCalledWith(
      fake.strapi, expect.objectContaining({ id: idea.id }), "decision",
      expect.objectContaining({ decision: "accepted", text: "Gute Idee" })
    );
  });

  test("the guest edited in the meantime -> conflict, nothing changes", async () => {
    const idea = fake.addIdea({ contentVersion: 2 });
    expect(await decide(6, idea.id)).toMatchObject({ refused: "conflict" });
    expect(idea.status).toBe("open");
    expect(fake.messages).toHaveLength(0);
    expect(notifyGuest).not.toHaveBeenCalled();
  });

  test("an edit between reading and writing is caught as well", async () => {
    const idea = fake.addIdea();
    const { findMany } = fake.strapi.entityService;
    const original = findMany.getMockImplementation();
    findMany.mockImplementation(async (uid, options) => {
      const rows = (await original(uid, options)).map((row) => ({ ...row }));
      if (uid === "api::guest-idea.guest-idea") idea.contentVersion = 2;
      return rows;
    });
    expect(await decide(6, idea.id)).toMatchObject({ refused: "conflict" });
    expect(idea.status).toBe("open");
  });

  test("a later decision replaces the first", async () => {
    const idea = fake.addIdea({ status: "meeting" });
    await decide(6, idea.id, { decisionType: "negativ", currentStatus: "meeting" });
    expect(idea.status).toBe("rejected");
  });

  test("someone else answered in the meantime -> conflict, the first answer stays", async () => {
    const idea = fake.addIdea();
    await decide(6, idea.id);
    expect(await decide(9, idea.id, { decisionType: "negativ" })).toMatchObject({ refused: "conflict" });
    expect(idea.status).toBe("accepted");
    expect(fake.messages).toHaveLength(1);
    expect(notifyGuest).toHaveBeenCalledTimes(1);
  });

  test("another municipality's leader and an employee get notFound, a guest is refused", async () => {
    const idea = fake.addIdea();
    expect(await decide(16, idea.id)).toMatchObject({ refused: "notFound" });
    expect(await decide(1, idea.id)).toMatchObject({ refused: "forbidden" });
    expect(await decide(5, idea.id)).toMatchObject({ refused: "forbidden" });
    expect(idea.status).toBe("open");
  });

  test("an admin may decide", async () => {
    const idea = fake.addIdea();
    await decide(9, idea.id);
    expect(idea.status).toBe("accepted");
  });

  test("works after the guest's account was deleted", async () => {
    const idea = fake.addIdea({ owner: null });
    expect(await decide(6, idea.id)).toMatchObject({ status: "accepted", ownerName: "Name 5", guestState: "deleted" });
  });

  test("a phone call needs the guest's number", async () => {
    const idea = fake.addIdea();
    expect(await decide(6, idea.id, PHONE)).toMatchObject({ status: "meeting" });
    fake.user(5).user_detail.phone = "  ";
    expect(await decide(6, idea.id, PHONE)).toMatchObject({ refused: "badRequest" });
  });
});

describe("updateSettings", () => {
  const save = (userId, body) => call("updateSettings", userId, { body });

  test("a leader switches only their own municipality", async () => {
    expect(await save(6, { enabled: false, municipality: 8, id: 8 })).toEqual({ enabled: false });
    expect(fake.municipalities.map((m) => m.guestIdeasEnabled)).toEqual([false, true]);
  });

  test.each(["true", 1, null, undefined])("enabled %p is refused", async (enabled) => {
    expect(await save(6, { enabled })).toMatchObject({ refused: "badRequest" });
    expect(fake.municipalities[0].guestIdeasEnabled).toBe(true);
  });

  test.each([5, 1, 9])("user %i cannot use it", async (id) => {
    expect(await save(id, { enabled: false })).toMatchObject({ refused: "forbidden" });
  });
});

test("fixed paths come before /guest-ideas/:id and every handler exists", () => {
  const { routes } = require("../../../../src/api/guest-idea/routes/guest-idea");
  const at = (method, path) => routes.findIndex((r) => r.method === method && r.path === path);
  expect(at("GET", "/guest-ideas/summary")).toBeLessThan(at("GET", "/guest-ideas/:id"));
  expect(at("PUT", "/guest-ideas/settings")).toBeLessThan(at("PUT", "/guest-ideas/:id"));
  routes.forEach(({ handler }) => expect(controller[handler.split(".")[1]]).toBeInstanceOf(Function));
  expect(routes).toHaveLength(9);
});
