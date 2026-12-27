"use strict";

jest.mock("../../../src/utils/socket", () => ({ emitToUser: jest.fn() }));
const { emitToUser } = require("../../../src/utils/socket");
const { notifyMunicipality, notifyGuest } = require("../../../src/api/guest-idea/notify");
const { createFakeStrapi } = require("./fake-strapi");

let fake;
let send;
let idea;
beforeEach(() => {
  jest.clearAllMocks();
  process.env.VORPRUEFUNG_REVIEW_PAGE = "https://x.de/review";
  fake = createFakeStrapi();
  send = jest.fn(async () => {});
  fake.strapi.plugins = { email: { services: { email: { send } } } };
  global.strapi = fake.strapi;
  idea = fake.addIdea();
});

const recipients = () => send.mock.calls.map(([mail]) => mail.to);
const TOAST = ["notification", { type: "guestIdea", ideaId: expect.any(Number) }];
const settings = (app, email) => ({ app: { guestIdea: app }, email: { guestIdea: email } });

describe("notifyMunicipality", () => {
  test("only the leader of that municipality, by mail and toast", async () => {
    await notifyMunicipality(fake.strapi, idea, "created");
    expect(recipients()).toEqual(["user6@example.de"]);
    expect(emitToUser.mock.calls).toEqual([[6, ...TOAST]]);
  });

  test("older data with two leaders: both, each in their own language", async () => {
    fake.user(16).user_detail.municipality = fake.municipalities[0];
    fake.user(16).user_detail.preferences = { language: "en" };
    await notifyMunicipality(fake.strapi, idea, "created");
    expect(recipients().sort()).toEqual(["user16@example.de", "user6@example.de"]);
    const htmlFor = (to) => send.mock.calls.find(([mail]) => mail.to === to)[0].html;
    expect(htmlFor("user6@example.de")).toContain("Guten Tag Name 6,");
    expect(htmlFor("user16@example.de")).toContain("Hello Name 16,");
  });

  test.each([
    [settings(true, false), 0, 1],
    [settings(false, true), 1, 0],
    [settings(false, false), 0, 0],
    [settings(null, null), 1, 1],
    [{ app: null, email: null }, 1, 1],
    [null, 1, 1],
  ])("settings %j -> %i mails, %i toasts", async (notifications, mails, toasts) => {
    fake.user(6).user_detail.notifications = notifications;
    await notifyMunicipality(fake.strapi, idea, "created");
    expect(send).toHaveBeenCalledTimes(mails);
    expect(emitToUser).toHaveBeenCalledTimes(toasts);
  });
});

describe("notifyGuest", () => {
  const MESSAGE = { decision: "accepted", text: "Ja" };

  test("mail and toast, whatever the guest's settings say", async () => {
    fake.user(5).user_detail.notifications = settings(false, false);
    await notifyGuest(fake.strapi, idea, "decision", MESSAGE);
    await notifyGuest(fake.strapi, idea, "leaderReply", { text: "Ja" });
    expect(recipients()).toEqual(["user5@example.de", "user5@example.de"]);
    expect(emitToUser).toHaveBeenCalledTimes(2);
  });

  test("in the guest's language", async () => {
    fake.user(5).user_detail.preferences = { language: "en" };
    await notifyGuest(fake.strapi, idea, "decision", MESSAGE);
    expect(send.mock.calls[0][0].html).toContain("Hello Name 5,");
  });

  test("deleted owner or owner with another role: nothing is sent", async () => {
    await notifyGuest(fake.strapi, { ...idea, owner: null }, "decision", MESSAGE);
    await notifyGuest(fake.strapi, { ...idea, owner: fake.user(1) }, "decision", MESSAGE);
    expect(send).not.toHaveBeenCalled();
    expect(emitToUser).not.toHaveBeenCalled();
  });
});

test("a failing mail or lookup is logged and never rejects", async () => {
  send.mockRejectedValue(new Error("smtp"));
  await expect(notifyMunicipality(fake.strapi, idea, "created")).resolves.toBeUndefined();
  await expect(notifyGuest(fake.strapi, idea, "leaderReply", { text: "x" })).resolves.toBeUndefined();
  fake.strapi.entityService.findMany.mockRejectedValue(new Error("db"));
  await expect(notifyMunicipality(fake.strapi, idea, "created")).resolves.toBeUndefined();
  expect(fake.strapi.log.error).toHaveBeenCalledTimes(3);
});
