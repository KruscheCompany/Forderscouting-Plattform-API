"use strict";

const mockFindMany = jest.fn();
const mockSuperCreate = jest.fn();
const mockSuperUpdate = jest.fn();
const mockSuperDelete = jest.fn();
const mockEmailSend = jest.fn();
const mockIsProjectInScope = jest.fn();

jest.mock("../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../src/utils/scope-resolver"),
  isProjectInScope: (...args) => mockIsProjectInScope(...args),
}));

const mockStrapi = {
  entityService: { findMany: mockFindMany },
  plugins: { email: { services: { email: { send: mockEmailSend } } } },
};

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => {
      const base = { create: mockSuperCreate, update: mockSuperUpdate, delete: mockSuperDelete };
      const own = cfgFn({ strapi: mockStrapi });
      return Object.setPrototypeOf(own, base);
    },
  },
}));

const requestController = require("../../../src/api/request/controllers/request.js");

const OUT_OF_SCOPE_DE = "Sie sind nicht berechtigt, für diese Projektidee eine Anfrage zu stellen";
const OUT_OF_SCOPE_EN = "You are not authorized to submit a request for this project idea";

function makeCtx({ role = "landkreis_user", userId = 7, data = {}, lang = "de", id } = {}) {
  return {
    state: { user: { id: userId, role: { type: role } } },
    params: { id },
    request: { body: { data }, headers: { "accept-language": lang } },
    forbidden: jest.fn((msg) => ({ forbidden: msg })),
    throw: jest.fn((status, msg) => {
      throw Object.assign(new Error(msg), { status });
    }),
  };
}

beforeEach(() => {
  mockFindMany.mockReset();
  mockSuperCreate.mockReset();
  mockSuperUpdate.mockReset();
  mockSuperDelete.mockReset();
  mockEmailSend.mockReset();
  mockIsProjectInScope.mockReset();
  process.env.DEF_FROM = "noreply@example.com";
});

describe("request controller - create() project scope", () => {
  test("a district user cannot request access to a project outside their scope", async () => {
    mockIsProjectInScope.mockResolvedValue(false);
    const ctx = makeCtx({ data: { project: 3, type: "view" } });

    await requestController.create(ctx);

    expect(mockIsProjectInScope).toHaveBeenCalledWith(mockStrapi, ctx.state.user, 3);
    expect(ctx.forbidden).toHaveBeenCalledWith(OUT_OF_SCOPE_DE);
    expect(mockSuperCreate).not.toHaveBeenCalled();
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  test("accepts the project as { id }", async () => {
    mockIsProjectInScope.mockResolvedValue(false);
    const ctx = makeCtx({ data: { project: { id: 3 }, type: "view" } });

    await requestController.create(ctx);

    expect(mockIsProjectInScope).toHaveBeenCalledWith(mockStrapi, ctx.state.user, 3);
    expect(ctx.forbidden).toHaveBeenCalled();
  });

  test("a project in scope is created as before", async () => {
    mockIsProjectInScope.mockResolvedValue(true);
    mockFindMany.mockResolvedValueOnce([]);
    mockSuperCreate.mockResolvedValue({ data: { id: 1 } });
    const ctx = makeCtx({ role: "landkreis_leader", data: { project: 3, type: "edit" } });

    const result = await requestController.create(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(mockSuperCreate).toHaveBeenCalledWith(ctx);
    expect(result).toEqual({ data: { id: 1 } });
  });

  test("a municipal user is scope-checked the same way", async () => {
    mockIsProjectInScope.mockResolvedValue(false);
    const ctx = makeCtx({ role: "authenticated", data: { project: 3, type: "view" } });

    await requestController.create(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(OUT_OF_SCOPE_DE);
  });

  test("funding requests are not scope-checked", async () => {
    mockFindMany.mockResolvedValueOnce([]);
    mockSuperCreate.mockResolvedValue({ data: { id: 2 } });
    const ctx = makeCtx({ data: { funding: 4, type: "view" } });

    await requestController.create(ctx);

    expect(mockIsProjectInScope).not.toHaveBeenCalled();
    expect(mockSuperCreate).toHaveBeenCalledWith(ctx);
  });

  test.each([
    [{ connect: [5] }],
    [{ set: [5] }],
    [[5]],
    [{ id: 5, connect: [6] }],
    [{ id: 5, set: [6] }],
    [{}],
    ["5a"],
  ])("a project relation in the form %p is refused without a scope lookup", async (project) => {
    mockIsProjectInScope.mockResolvedValue(true);
    const ctx = makeCtx({ data: { project, type: "view" } });

    await requestController.create(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(OUT_OF_SCOPE_DE);
    expect(mockIsProjectInScope).not.toHaveBeenCalled();
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test.each([
    [{ id: 3 }],
    ["3"],
    [3],
  ])("the stored project relation is rewritten to the checked id (%p)", async (project) => {
    mockIsProjectInScope.mockResolvedValue(true);
    mockFindMany.mockResolvedValueOnce([]);
    const ctx = makeCtx({ data: { project, type: "view" } });

    await requestController.create(ctx);

    expect(mockIsProjectInScope).toHaveBeenCalledWith(mockStrapi, ctx.state.user, 3);
    expect(ctx.request.body.data.project).toEqual({ id: 3 });
    expect(mockFindMany.mock.calls[0][1].filters.project).toEqual({ id: 3 });
    expect(mockSuperCreate).toHaveBeenCalledWith(ctx);
  });

  test("a null project is not scope-checked", async () => {
    mockFindMany.mockResolvedValueOnce([]);
    const ctx = makeCtx({ data: { project: null, funding: 4, type: "view" } });

    await requestController.create(ctx);

    expect(mockIsProjectInScope).not.toHaveBeenCalled();
    expect(mockSuperCreate).toHaveBeenCalledWith(ctx);
  });

  test("the out-of-scope message resolves in English", async () => {
    mockIsProjectInScope.mockResolvedValue(false);
    const ctx = makeCtx({ data: { project: 3, type: "view" }, lang: "en" });

    await requestController.create(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(OUT_OF_SCOPE_EN);
  });
});

describe("request controller - create() pins server-side fields", () => {
  beforeEach(() => {
    mockIsProjectInScope.mockResolvedValue(true);
    mockFindMany.mockResolvedValue([]);
  });

  test("client-sent user, guest, leaderApproved and approved are overwritten", async () => {
    const ctx = makeCtx({
      role: "landkreis_user",
      data: { project: { id: 3 }, type: "edit", user: { id: 999 }, guest: true, leaderApproved: true, approved: true },
    });

    await requestController.create(ctx);

    expect(ctx.request.body.data).toEqual({
      project: { id: 3 },
      type: "edit",
      user: { id: 7 },
      guest: false,
      leaderApproved: false,
      approved: false,
    });
    expect(mockSuperCreate).toHaveBeenCalledWith(ctx);
  });

  test("a guest is stored as a guest even if the client says otherwise", async () => {
    const ctx = makeCtx({ role: "guest", data: { project: 3, type: "view", user: 999, guest: false } });

    await requestController.create(ctx);

    expect(ctx.request.body.data.guest).toBe(true);
    expect(ctx.request.body.data.user).toEqual({ id: 7 });
  });

  test("a bare user id from the client is replaced too", async () => {
    const ctx = makeCtx({ role: "authenticated", data: { funding: { id: 4 }, type: "view", user: 999 } });

    await requestController.create(ctx);

    expect(ctx.request.body.data.user).toEqual({ id: 7 });
  });

  test("the duplicate check is keyed on user, type and project only", async () => {
    const ctx = makeCtx({
      data: { project: { id: 3 }, type: "view", user: { id: 999 }, approved: true, leaderApproved: true, extra: "x" },
    });

    await requestController.create(ctx);

    const [uid, query] = mockFindMany.mock.calls[0];
    expect(uid).toBe("api::request.request");
    expect(query.filters).toEqual({ user: { id: 7 }, type: "view", project: { id: 3 } });
  });

  test("the duplicate check is keyed on user, type and funding for funding requests", async () => {
    const ctx = makeCtx({ data: { funding: { id: 4 }, type: "edit", user: { id: 999 } } });

    await requestController.create(ctx);

    expect(mockFindMany.mock.calls[0][1].filters).toEqual({ user: { id: 7 }, type: "edit", funding: { id: 4 } });
  });

  test("an existing request is still a bad request", async () => {
    mockFindMany.mockResolvedValueOnce([{ id: 1 }]);
    const ctx = makeCtx({ data: { project: { id: 3 }, type: "view" } });

    await expect(requestController.create(ctx)).rejects.toMatchObject({ status: 400 });
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });
});

describe("request controller - update() as a district leader", () => {
  const ownedRequest = () => [
    {
      approved: false,
      type: "view",
      user: {
        id: 9,
        username: "requester",
        email: "r@example.com",
        user_detail: { municipality: null, landkreis: { id: 10 }, assignedLocation: null },
        role: { type: "landkreis_user" },
      },
      funding: null,
      project: { id: 3, title: "P", owner: { id: 7 } },
    },
  ];

  test("approving a request on an owned project uses the owner path, not guest pre-approval", async () => {
    mockFindMany.mockResolvedValueOnce(ownedRequest()).mockResolvedValueOnce([]);
    mockSuperDelete.mockResolvedValue({ data: { id: 5 } });
    const spy = jest.spyOn(requestController, "acceptProject").mockResolvedValue();
    const ctx = makeCtx({ role: "landkreis_leader", data: { approved: true }, id: 5 });

    await requestController.update(ctx);

    expect(mockSuperUpdate).not.toHaveBeenCalled();
    expect(ctx.request.body.data.leaderApproved).toBeUndefined();
    const [uid, query] = mockFindMany.mock.calls[0];
    expect(uid).toBe("api::request.request");
    expect(query.filters.$or).toEqual([{ project: { owner: 7 } }, { funding: { owner: 7 } }]);
    expect(spy).toHaveBeenCalledWith(ctx, ownedRequest()[0], []);
    expect(mockSuperDelete).toHaveBeenCalledWith(ctx);
    spy.mockRestore();
  });

  test("a district requester's accepted request notifies the district leader of their landkreis", async () => {
    const districtLeader = [{ id: 2, username: "lk-leader", email: "lk@example.com" }];
    mockFindMany.mockResolvedValueOnce(ownedRequest()).mockResolvedValueOnce(districtLeader);
    const spy = jest.spyOn(requestController, "acceptProject").mockResolvedValue();
    const ctx = makeCtx({ role: "landkreis_leader", data: { approved: true }, id: 5 });

    await requestController.update(ctx);

    const [uid, leaderQuery] = mockFindMany.mock.calls[1];
    expect(uid).toBe("plugin::users-permissions.user");
    expect(leaderQuery.filters).toEqual({
      role: { type: "landkreis_leader" },
      user_detail: { landkreis: { id: 10 } },
    });
    expect(spy).toHaveBeenCalledWith(ctx, expect.anything(), districtLeader);
    spy.mockRestore();
  });

  test("a legacy landkreis-only authenticated requester also notifies the district leader", async () => {
    const row = ownedRequest();
    row[0].user.role.type = "authenticated";
    mockFindMany.mockResolvedValueOnce(row).mockResolvedValueOnce([]);
    const spy = jest.spyOn(requestController, "acceptProject").mockResolvedValue();

    await requestController.update(makeCtx({ role: "authenticated", data: { approved: true }, id: 5 }));

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({
      role: { type: "landkreis_leader" },
      user_detail: { landkreis: { id: 10 } },
    });
    spy.mockRestore();
  });

  test("a district leader not owning the document is refused", async () => {
    mockFindMany.mockResolvedValueOnce([]);
    const ctx = makeCtx({ role: "landkreis_leader", data: { approved: true }, id: 5 });

    await requestController.update(ctx);

    expect(mockSuperUpdate).not.toHaveBeenCalled();
    expect(mockSuperDelete).not.toHaveBeenCalled();
    expect(ctx.forbidden).toHaveBeenCalled();
  });

  test("a municipal leader still pre-approves (guest flow unchanged)", async () => {
    mockSuperUpdate.mockResolvedValue({ data: { id: 5 } });
    const ctx = makeCtx({ role: "leader", data: { approved: true }, id: 5 });

    await requestController.update(ctx);

    expect(ctx.request.body.data).toEqual({ approved: false, leaderApproved: true });
    expect(mockSuperUpdate).toHaveBeenCalledWith(ctx);
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});
