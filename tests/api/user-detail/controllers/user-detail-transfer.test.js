"use strict";

const mockFindOne = jest.fn();
const mockUpdate = jest.fn();
const mockDbFindOne = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) =>
      cfgFn({
        strapi: {
          entityService: { findOne: mockFindOne, update: mockUpdate },
          db: { query: () => ({ findOne: mockDbFindOne }) },
        },
      }),
  },
}));

const controller = require("../../../../src/api/user-detail/controllers/user-detail.js");

const user = (id, roleType, userDetail) => ({ id, role: { type: roleType }, user_detail: userDetail });
const inMunicipality = (id, roleType = "authenticated", municipalityId = 100) =>
  user(id, roleType, { municipality: { id: municipalityId } });
const inLandkreis = (id, roleType, landkreisId = 10) => user(id, roleType, { landkreis: { id: landkreisId } });

// entityService.findOne for users: answer by id from the given list.
const stubUsers = (...users) => {
  mockFindOne.mockImplementation(async (uid, id) => users.find((u) => String(u.id) === String(id)) ?? null);
};

function makeCtx({ userId, role, toId, fromId, body } = {}) {
  const query = { data: "project" };
  if (fromId !== undefined) query.fromId = fromId;
  return {
    state: { user: { id: userId, role: { type: role } } },
    request: { headers: {}, query, body },
    params: { id: toId },
    forbidden: jest.fn((message) => ({ forbidden: message })),
    badRequest: jest.fn((message) => ({ badRequest: message })),
    notFound: jest.fn((message) => ({ notFound: message })),
  };
}

beforeEach(() => {
  mockFindOne.mockReset();
  mockUpdate.mockReset();
  mockDbFindOne.mockReset();
});

describe("user-detail controller - transferData() source user", () => {
  beforeEach(() => {
    jest.spyOn(controller, "countAndGetTransferableData").mockResolvedValue({ count: {} });
    jest.spyOn(controller, "transferDataToUser").mockResolvedValue();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each([
    ["authenticated", inMunicipality(1, "authenticated"), inMunicipality(2), inMunicipality(5)],
    ["leader", inMunicipality(1, "leader"), inMunicipality(2), inMunicipality(5)],
    ["landkreis_user", inLandkreis(1, "landkreis_user"), inLandkreis(2, "landkreis_user"), inLandkreis(5, "landkreis_leader")],
    ["landkreis_leader", inLandkreis(1, "landkreis_leader"), inLandkreis(2, "landkreis_user"), inLandkreis(5, "landkreis_user")],
  ])("a %s cannot move another user's data", async (role, caller, victim, target) => {
    stubUsers(caller, victim, target);
    const ctx = makeCtx({ userId: 1, role, toId: 5, fromId: 2 });

    await controller.transferData.call(controller, ctx);

    expect(ctx.forbidden).toHaveBeenCalled();
    expect(controller.transferDataToUser).not.toHaveBeenCalled();
  });

  test("a user moves their own data to a colleague (no fromId)", async () => {
    stubUsers(inMunicipality(1), inMunicipality(5));
    const ctx = makeCtx({ userId: 1, role: "authenticated", toId: 5 });

    await controller.transferData.call(controller, ctx);

    expect(controller.transferDataToUser).toHaveBeenCalledWith(ctx, { count: {} }, 1);
  });

  test("a user may name themselves as fromId", async () => {
    stubUsers(inMunicipality(1), inMunicipality(5));
    const ctx = makeCtx({ userId: 1, role: "authenticated", toId: 5, fromId: "1" });

    await controller.transferData.call(controller, ctx);

    expect(controller.transferDataToUser).toHaveBeenCalled();
  });

  test("an admin moves another user's data", async () => {
    stubUsers(user(1, "admin", {}), inMunicipality(2), inMunicipality(5));
    const ctx = makeCtx({ userId: 1, role: "admin", toId: 5, fromId: 2 });

    await controller.transferData.call(controller, ctx);

    expect(controller.transferDataToUser).toHaveBeenCalledWith(ctx, { count: {} }, 2);
  });

  test.each([
    ["a leader", { userId: 1, role: "leader", toId: 5 }, inMunicipality(1, "leader")],
    ["an admin", { userId: 1, role: "admin", toId: 5, fromId: 2 }, user(1, "admin", {})],
  ])("%s cannot move data to a guest of the same municipality", async (_label, request, caller) => {
    const guest = user(5, "guest", {
      municipality: { id: 100 },
      assignedLocation: { id: 1000, municipality: { id: 100 } },
    });
    stubUsers(caller, inMunicipality(2), guest);
    const ctx = makeCtx(request);

    await controller.transferData.call(controller, ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(require("../../../../de.json").dataTransferToGuest);
    expect(require("../../../../de.json").dataTransferToGuest).toEqual(expect.any(String));
    expect(controller.transferDataToUser).not.toHaveBeenCalled();
  });

  test("a missing target user is refused", async () => {
    stubUsers(inMunicipality(1));
    const ctx = makeCtx({ userId: 1, role: "authenticated", toId: 5 });

    await controller.transferData.call(controller, ctx);

    expect(ctx.notFound).toHaveBeenCalled();
    expect(controller.transferDataToUser).not.toHaveBeenCalled();
  });

  test("a missing source user is refused", async () => {
    stubUsers(user(1, "admin", {}), inMunicipality(5));
    const ctx = makeCtx({ userId: 1, role: "admin", toId: 5, fromId: 2 });

    await controller.transferData.call(controller, ctx);

    expect(ctx.notFound).toHaveBeenCalled();
    expect(controller.transferDataToUser).not.toHaveBeenCalled();
  });

  test("data cannot be moved to its own owner", async () => {
    stubUsers(inMunicipality(1));
    const ctx = makeCtx({ userId: 1, role: "authenticated", toId: 1 });

    await controller.transferData.call(controller, ctx);

    expect(ctx.badRequest).toHaveBeenCalled();
    expect(controller.transferDataToUser).not.toHaveBeenCalled();
  });
});

describe("user-detail controller - changeOwnership() new owner", () => {
  const ownershipCtx = ({ userId = 1, role = "authenticated", newOwnerId = 5 } = {}) =>
    makeCtx({ userId, role, body: { type: "project", id: 77, newOwnerId } });

  test("the new owner must be in the owner's administration", async () => {
    mockDbFindOne.mockResolvedValue({ id: 77 });
    stubUsers(inMunicipality(1), inMunicipality(5, "authenticated", 200));
    const ctx = ownershipCtx();

    await controller.changeOwnership.call(controller, ctx);

    expect(ctx.forbidden).toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test("a district user hands a project to a colleague of the same Landkreis", async () => {
    mockDbFindOne.mockResolvedValue({ id: 77 });
    stubUsers(inLandkreis(1, "landkreis_user"), inLandkreis(5, "landkreis_leader"));
    const ctx = ownershipCtx({ role: "landkreis_user" });

    await controller.changeOwnership.call(controller, ctx);

    expect(mockUpdate).toHaveBeenCalledWith("api::project.project", 77, { data: { owner: 5 } });
  });

  test("a colleague of the same municipality can become owner", async () => {
    mockDbFindOne.mockResolvedValue({ id: 77 });
    stubUsers(inMunicipality(1), inMunicipality(5));
    const ctx = ownershipCtx();

    await controller.changeOwnership.call(controller, ctx);

    expect(mockUpdate).toHaveBeenCalledWith("api::project.project", 77, { data: { owner: 5 } });
  });

  test.each([
    ["a leader", "leader", inMunicipality(1, "leader")],
    ["an admin", "admin", user(1, "admin", {})],
  ])("%s cannot make a guest the owner", async (_label, role, caller) => {
    mockDbFindOne.mockResolvedValue({ id: 77 });
    stubUsers(caller, user(5, "guest", { assignedLocation: { id: 1000, municipality: { id: 100 } } }));
    const ctx = ownershipCtx({ role });

    await controller.changeOwnership.call(controller, ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(require("../../../../de.json").dataTransferToGuest);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test("an admin owner may hand a document to any user", async () => {
    mockDbFindOne.mockResolvedValue({ id: 77 });
    stubUsers(user(1, "admin", {}), inMunicipality(5, "authenticated", 200));
    const ctx = ownershipCtx({ role: "admin" });

    await controller.changeOwnership.call(controller, ctx);

    expect(mockUpdate).toHaveBeenCalled();
  });

  test("an admin hands over a project they do not own", async () => {
    // The stored owner is user 9; the query only finds it without an owner filter.
    mockDbFindOne.mockImplementation(async ({ where }) => (JSON.stringify(where).includes("owner") ? null : { id: 77 }));
    stubUsers(user(1, "admin", {}), inMunicipality(5));
    const ctx = ownershipCtx({ role: "admin" });

    await controller.changeOwnership.call(controller, ctx);

    expect(mockUpdate).toHaveBeenCalledWith("api::project.project", 77, { data: { owner: 5 } });
  });

  test("a non-admin cannot hand over a project they do not own", async () => {
    mockDbFindOne.mockImplementation(async ({ where }) => (JSON.stringify(where).includes("owner") ? null : { id: 77 }));
    stubUsers(inMunicipality(1), inMunicipality(5));
    const ctx = ownershipCtx();

    await controller.changeOwnership.call(controller, ctx);

    expect(ctx.notFound).toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test("a document the caller does not own is not found", async () => {
    mockDbFindOne.mockResolvedValue(null);
    stubUsers(inMunicipality(1), inMunicipality(5));
    const ctx = ownershipCtx();

    await controller.changeOwnership.call(controller, ctx);

    expect(ctx.notFound).toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
