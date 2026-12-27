"use strict";

jest.mock("../../../../src/api/guest-idea/notify", () => ({
  notifyMunicipality: jest.fn(async () => {}),
  notifyGuest: jest.fn(async () => {}),
}));

const { notifyMunicipality, notifyGuest } = require("../../../../src/api/guest-idea/notify");
const createController = require("../../../../src/api/guest-idea/controllers/guest-idea");
const { createFakeStrapi, makeCtx, IDEA } = require("../fake-strapi");

const VALID = { title: "Radweg", startingCondition: "a", goals: "b", content: "c", valuesAndBenefits: "d" };
const PDF = { name: "plan.pdf", type: "application/pdf", size: 10 };
const JPG = { name: "foto.jpg", type: "image/jpeg", size: 10 };

let fake;
let controller;
const call = (action, userId, options = {}) =>
  controller[action](makeCtx({ user: fake.user(userId), ...options }));

beforeEach(() => {
  jest.clearAllMocks();
  fake = createFakeStrapi();
  controller = createController({ strapi: fake.strapi });
});

describe("create", () => {
  const create = (userId, data = VALID, files) =>
    call("create", userId, { body: { data: JSON.stringify(data) }, files });

  test("owner, municipality, Ort and name come from the profile, not the body", async () => {
    await create(5, { ...VALID, owner: 15, municipality: 8, location: 99, ownerName: "X", status: "accepted" });
    expect(fake.ideas).toHaveLength(1);
    expect(fake.ideas[0]).toMatchObject({
      title: "Radweg", owner: { id: 5 }, municipality: { id: 7 }, location: { id: 11 }, ownerName: "Name 5",
      status: "open", contentVersion: 1, unreadForMunicipality: true, unreadForGuest: false,
    });
    expect(fake.ideas[0].lastActivityAt).toBeTruthy();
    expect(notifyMunicipality).toHaveBeenCalledWith(fake.strapi, expect.objectContaining({ title: "Radweg" }), "created");
  });

  test("answers with the new idea", async () => {
    expect(await create(5)).toMatchObject({ title: "Radweg", status: "open", messages: [] });
  });

  test("switched off -> forbidden", async () => {
    fake.municipalities[0].guestIdeasEnabled = false;
    expect(await create(5)).toMatchObject({ refused: "forbidden" });
    expect(fake.ideas).toHaveLength(0);
    expect(notifyMunicipality).not.toHaveBeenCalled();
  });

  test("a guest without an Ort gets a clear message", async () => {
    fake.user(5).user_detail.assignedLocation = null;
    const res = await create(5);
    expect(res.refused).toBe("forbidden");
    expect(res.message).toContain("Ort");
  });

  test.each([6, 1, 9])("user %i, not a guest, cannot create", async (id) => {
    expect(await create(id)).toMatchObject({ refused: "forbidden" });
    expect(fake.ideas).toHaveLength(0);
  });

  test("files are attached to their field", async () => {
    await create(5, VALID, { "files.media": JPG, "files.files": [PDF, PDF] });
    expect(fake.ideas[0].media).toHaveLength(1);
    expect(fake.ideas[0].files).toHaveLength(2);
  });

  test("one refused file -> nothing is uploaded or saved", async () => {
    const res = await create(5, VALID, { "files.files": [PDF, { ...PDF, name: "x.html" }] });
    expect(res.refused).toBe("badRequest");
    expect(fake.upload.upload).not.toHaveBeenCalled();
    expect(fake.ideas).toHaveLength(0);
  });

  test("a corrupt image -> uploaded files are removed again, nothing is saved", async () => {
    const res = await create(5, VALID, { "files.media": [JPG, { ...JPG, corrupt: true }] });
    expect(res.refused).toBe("badRequest");
    expect(fake.upload.remove).toHaveBeenCalledTimes(1);
    expect(fake.ideas).toHaveLength(0);
  });

  test("uploads are removed when saving the idea fails", async () => {
    fake.strapi.entityService.create.mockRejectedValueOnce(new Error("db"));
    await expect(create(5, VALID, { "files.files": PDF })).rejects.toThrow("db");
    expect(fake.upload.remove).toHaveBeenCalledTimes(1);
  });
});

describe("update", () => {
  const FILES = [{ id: 1, hash: "a" }, { id: 2, hash: "b" }];
  const update = (userId, id, data = {}, files) =>
    call("update", userId, { params: { id }, body: { data: JSON.stringify({ ...VALID, contentVersion: 1, ...data }) }, files });

  test("a form opened before another edit changes nothing and drops no files", async () => {
    const idea = fake.addIdea({ contentVersion: 3, files: [{ id: 1 }, { id: 2 }] });
    const res = await update(5, idea.id, { contentVersion: 1, keepFiles: [1] }, { "files.files": PDF });
    expect(res.refused).toBe("conflict");
    expect(fake.ideas[0]).toMatchObject({ title: "Spielplatz", contentVersion: 3 });
    expect(fake.ideas[0].files.map(({ id }) => id)).toEqual([1, 2]);
    expect(fake.upload.upload).not.toHaveBeenCalled();
    expect(fake.upload.remove).not.toHaveBeenCalled();
    expect(fake.messages).toHaveLength(0);
  });

  test("of two overlapping edits only one is saved", async () => {
    const idea = fake.addIdea();
    const results = await Promise.all([
      update(5, idea.id, { title: "Eins" }, { "files.media": JPG }),
      update(5, idea.id, { title: "Zwei" }),
    ]);
    expect(results.filter(({ refused }) => refused === "conflict")).toHaveLength(1);
    expect(fake.messages).toHaveLength(1);
  });

  test("a version read while the edit is being saved is outdated afterwards", async () => {
    const idea = fake.addIdea();
    let seen;
    const save = fake.strapi.entityService.update.getMockImplementation();
    fake.strapi.entityService.update.mockImplementationOnce(async (...args) => {
      seen = fake.ideas[0].contentVersion;
      return save(...args);
    });
    await update(5, idea.id);
    expect(fake.ideas[0].contentVersion).toBeGreaterThan(seen);
  });

  test("a failed save can be tried again with the same form", async () => {
    const idea = fake.addIdea();
    fake.strapi.entityService.update.mockRejectedValueOnce(new Error("db"));
    await expect(update(5, idea.id)).rejects.toThrow("db");
    expect(await update(5, idea.id)).toMatchObject({ title: "Radweg" });
  });

  test("a dropped file that cannot be deleted does not fail the saved edit", async () => {
    const idea = fake.addIdea({ files: [{ id: 1, name: "a" }] });
    fake.upload.remove.mockRejectedValueOnce(new Error("disk"));
    expect(await update(5, idea.id, { keepFiles: [] })).toMatchObject({ title: "Radweg" });
    expect(fake.messages).toHaveLength(1);
    expect(notifyMunicipality).toHaveBeenCalled();
    expect(fake.strapi.log.error).toHaveBeenCalled();
  });

  test("a missing version is refused", async () => {
    const idea = fake.addIdea();
    expect((await update(5, idea.id, { contentVersion: undefined })).refused).toBe("badRequest");
  });

  test("reopens, raises the version, records the edit and tells the municipality", async () => {
    const idea = fake.addIdea({ status: "accepted", contentVersion: 4, unreadForGuest: true });
    await update(5, idea.id, { contentVersion: 4 });
    expect(idea.contentVersion).toBeGreaterThan(4);
    expect(idea).toMatchObject({ title: "Radweg", status: "open", unreadForMunicipality: true, unreadForGuest: true });
    expect(fake.messages).toEqual([
      expect.objectContaining({ kind: "edited", fromGuest: true, authorName: "Name 5", idea: expect.objectContaining({ id: idea.id }) }),
    ]);
    expect(notifyMunicipality).toHaveBeenCalledWith(fake.strapi, expect.objectContaining({ id: idea.id }), "edited");
  });

  test("works while the feature is off", async () => {
    fake.municipalities[0].guestIdeasEnabled = false;
    const idea = fake.addIdea();
    expect(await update(5, idea.id)).toMatchObject({ title: "Radweg" });
  });

  test("keeps listed files, removes the others, ignores foreign ids", async () => {
    const idea = fake.addIdea({ files: FILES });
    await update(5, idea.id, { keepFiles: [2, 777] });
    expect(idea.files.map((f) => f.id)).toEqual([2]);
    expect(fake.upload.remove.mock.calls.map(([f]) => f.id)).toEqual([1]);
  });

  test("foreign ids do not count towards the file limit, kept ones do", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, hash: `${i}` }));
    const idea = fake.addIdea({ files: nine });
    const keepFiles = nine.map((f) => f.id);
    expect(await update(5, idea.id, { keepFiles }, { "files.files": [PDF, PDF] })).toMatchObject({ refused: "badRequest" });
    expect(await update(5, idea.id, { keepFiles: [...keepFiles, 500, 501] }, { "files.files": PDF })).toMatchObject({ title: "Radweg" });
  });

  test.each([15, 6, 9])("user %i, not the owner, gets notFound or forbidden", async (id) => {
    const idea = fake.addIdea();
    expect(["notFound", "forbidden"]).toContain((await update(id, idea.id)).refused);
    expect(idea.title).toBe("Spielplatz");
  });
});

describe("reply", () => {
  const reply = (userId, id, text = "Hallo") => call("reply", userId, { params: { id }, body: { text } });

  test("guest: status stays, unread only for the municipality", async () => {
    const idea = fake.addIdea({ status: "meeting" });
    await reply(5, idea.id);
    expect(idea).toMatchObject({ status: "meeting", contentVersion: 1, unreadForMunicipality: true, unreadForGuest: false });
    expect(fake.messages[0]).toMatchObject({ kind: "reply", text: "Hallo", fromGuest: true, author: { id: 5 } });
    expect(notifyMunicipality).toHaveBeenCalledWith(fake.strapi, expect.anything(), "guestReply", expect.objectContaining({ text: "Hallo" }));
    expect(notifyGuest).not.toHaveBeenCalled();
  });

  test.each([6, 9])("user %i, leader or admin: unread only for the guest", async (id) => {
    const idea = fake.addIdea({ status: "accepted" });
    await reply(id, idea.id);
    expect(idea).toMatchObject({ status: "accepted", unreadForMunicipality: false, unreadForGuest: true });
    expect(fake.messages[0]).toMatchObject({ fromGuest: false, authorName: `Name ${id}` });
    expect(notifyGuest).toHaveBeenCalledWith(fake.strapi, expect.anything(), "leaderReply", expect.objectContaining({ text: "Hallo" }));
  });

  test("empty text and foreign ideas are refused", async () => {
    const idea = fake.addIdea();
    expect(await reply(5, idea.id, " ")).toMatchObject({ refused: "badRequest" });
    expect(await reply(15, idea.id)).toMatchObject({ refused: "notFound" });
    expect(await reply(16, idea.id)).toMatchObject({ refused: "notFound" });
    expect(fake.messages).toHaveLength(0);
  });
});

describe("find", () => {
  test("each role gets its own ideas, whatever filters the client sends", async () => {
    const mine = fake.addIdea();
    const other = fake.addIdea({ owner: fake.user(15) });
    const husum = fake.addIdea({ owner: fake.user(15), municipality: fake.municipalities[1] });
    const query = { filters: { id: { $gt: 0 } }, populate: "*", sort: "owner.password" };
    const ids = async (id) => (await call("find", id, { query })).data.map((i) => i.id).sort();
    expect(await ids(5)).toEqual([mine.id]);
    expect(await ids(6)).toEqual([mine.id, other.id]);
    expect(await ids(16)).toEqual([husum.id]);
    expect(await ids(9)).toEqual([mine.id, other.id, husum.id]);
    expect(await ids(1)).toEqual([]);
  });

  test("status open / answered / anything else", async () => {
    ["open", "accepted", "meeting"].forEach((status) => fake.addIdea({ status }));
    const statuses = async (status) => (await call("find", 6, { query: { status } })).data.map((i) => i.status).sort();
    expect(await statuses("open")).toEqual(["open"]);
    expect(await statuses("answered")).toEqual(["accepted", "meeting"]);
    expect(await statuses({ $ne: 1 })).toHaveLength(3);
  });

  test("own unread first, then newest activity", async () => {
    const old = fake.addIdea({ lastActivityAt: "2027-01-01", unreadForMunicipality: true });
    const mid = fake.addIdea({ lastActivityAt: "2027-01-02", unreadForGuest: true });
    const recent = fake.addIdea({ lastActivityAt: "2027-01-03" });
    const order = async (id) => (await call("find", id)).data.map((i) => i.id);
    expect(await order(6)).toEqual([old.id, recent.id, mid.id]);
    expect(await order(5)).toEqual([mid.id, recent.id, old.id]);
    expect(await order(9)).toEqual([recent.id, mid.id, old.id]);
  });

  test("an open idea edited after an answer says so, others do not", async () => {
    const edited = fake.addIdea({ contentVersion: 3 });
    const answered = fake.addIdea({ contentVersion: 3, status: "accepted" });
    const untouched = fake.addIdea();
    [edited, answered].forEach((idea, i) => fake.messages.push(
      { id: i * 2 + 1, idea, kind: "decision", decision: "rejected", createdAt: "2027-01-02" },
      { id: i * 2 + 2, idea, kind: "edited", createdAt: "2027-01-03" }
    ));
    const { data } = await call("find", 6);
    const of = ({ id }) => data.find((entry) => entry.id === id).reopened;
    expect(of(edited)).toEqual({ decision: "rejected", at: "2027-01-03" });
    expect(of(answered)).toBeNull();
    expect(of(untouched)).toBeNull();
  });

  test("a guest gets the answer and unread messages of the ideas", async () => {
    const answered = fake.addIdea({ status: "accepted", unreadForGuest: false });
    const written = fake.addIdea({ unreadForGuest: true });
    fake.messages.push(
      { id: 1, idea: answered, kind: "decision", decision: "accepted", text: "Ja", fromGuest: false, createdAt: "2027-01-02" },
      { id: 2, idea: written, kind: "reply", text: "Wo genau?", fromGuest: false, createdAt: "2027-01-03" }
    );
    const { data } = await call("find", 5);
    const of = ({ id }) => data.find((entry) => entry.id === id);
    expect(of(answered)).toMatchObject({ answer: { decision: "accepted", text: "Ja" }, news: null });
    expect(of(written)).toMatchObject({ answer: null, news: { kind: "reply", text: "Wo genau?" } });
  });

  test("20 per page, a bad page number means the first", async () => {
    for (let i = 0; i < 21; i += 1) fake.addIdea();
    expect(await call("find", 6, { query: { page: "2" } })).toMatchObject({
      data: [expect.anything()],
      meta: { pagination: { page: 2, pageSize: 20, total: 21 } },
    });
    expect((await call("find", 6, { query: { page: "-3" } })).data).toHaveLength(20);
  });
});

describe("findOne", () => {
  test("thread is oldest first", async () => {
    const idea = fake.addIdea();
    fake.messages.push(
      { id: 2, idea, kind: "reply", text: "zwei", createdAt: "2027-01-02" },
      { id: 1, idea, kind: "reply", text: "eins", createdAt: "2027-01-01" },
      { id: 3, idea: { id: 999 }, kind: "reply", text: "fremd", createdAt: "2027-01-01" }
    );
    const res = await call("findOne", 5, { params: { id: idea.id } });
    expect(res.messages.map((m) => m.text)).toEqual(["eins", "zwei"]);
  });

  test.each([15, 16, 1])("user %i without access -> notFound", async (id) => {
    const idea = fake.addIdea();
    expect(await call("findOne", id, { params: { id: idea.id } })).toMatchObject({ refused: "notFound" });
  });
});

describe("markRead", () => {
  test.each([[5, false, true], [6, true, false], [9, true, true]])(
    "user %i -> guest unread %s, municipality unread %s",
    async (id, unreadForGuest, unreadForMunicipality) => {
      const idea = fake.addIdea({ unreadForGuest: true, unreadForMunicipality: true });
      await call("markRead", id, { params: { id: idea.id } });
      expect(idea).toMatchObject({ unreadForGuest, unreadForMunicipality });
    }
  );

  test("foreign idea -> notFound", async () => {
    const idea = fake.addIdea({ unreadForMunicipality: true });
    expect(await call("markRead", 16, { params: { id: idea.id } })).toMatchObject({ refused: "notFound" });
    expect(idea.unreadForMunicipality).toBe(true);
  });
});

describe("summary", () => {
  beforeEach(() => {
    fake.addIdea({ status: "open" });
    fake.addIdea({ status: "accepted", unreadForMunicipality: true });
    fake.addIdea({ status: "accepted", unreadForGuest: true });
    fake.addIdea({ status: "rejected" });
  });

  test("leader counts open or unread, guest unread, admin nothing", async () => {
    expect(await call("summary", 6)).toEqual({ enabled: true, count: 2, hasIdeas: true });
    expect(await call("summary", 5)).toEqual({ enabled: true, count: 1, hasIdeas: true });
    expect(await call("summary", 9)).toEqual({ enabled: false, count: 0, hasIdeas: true });
  });

  test("a guest without an Ort and without ideas", async () => {
    fake.user(15).user_detail.assignedLocation = null;
    expect(await call("summary", 15)).toEqual({ enabled: false, count: 0, hasIdeas: false });
  });
});

test("ideas are never read without the caller's filter", async () => {
  const idea = fake.addIdea();
  await call("find", 5);
  await call("findOne", 5, { params: { id: idea.id } });
  const { findMany, findPage, findOne } = fake.strapi.entityService;
  [...findMany.mock.calls, ...findPage.mock.calls]
    .filter(([uid]) => uid === IDEA)
    .forEach(([, options]) => expect(JSON.stringify(options.filters)).toContain('"owner":{"id":5}'));
  expect(findOne.mock.calls.filter(([uid]) => uid === IDEA)).toHaveLength(0);
});

describe("temporary upload files", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const temp = (name) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "idea-")), name);
    fs.writeFileSync(file, "x");
    return file;
  };

  test.each([
    ["create", 5, VALID],
    ["create", 6, VALID],
    ["create", 5, {}],
    ["update", 5, VALID],
  ])("%s by user %i leaves none behind", async (action, userId, data) => {
    const paths = [temp("a.pdf"), temp("b.pdf"), temp("c.jpg")];
    await call(action, userId, {
      params: { id: 999 },
      body: { data: JSON.stringify(data) },
      files: { "files.files": [{ ...PDF, path: paths[0] }, { ...PDF, path: paths[1] }], other: { ...JPG, path: paths[2] } },
    });
    expect(paths.filter((file) => fs.existsSync(file))).toEqual([]);
  });
});
