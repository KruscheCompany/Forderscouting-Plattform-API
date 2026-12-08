"use strict";

const mockFindMany = jest.fn();
const mockSuperCreate = jest.fn();
const mockIsProjectInScope = jest.fn();
const mockProjectScopeClause = jest.fn();
const mockSuperUpdate = jest.fn();
const mockCount = jest.fn();

jest.mock("../../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../../src/utils/scope-resolver"),
  isProjectInScope: (...args) => mockIsProjectInScope(...args),
  projectScopeClause: (...args) => mockProjectScopeClause(...args),
}));

const mockStrapi = {
  entityService: { findMany: mockFindMany },
  db: { query: () => ({ count: mockCount }) },
};

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => {
      const base = { create: mockSuperCreate, update: mockSuperUpdate };
      const own = cfgFn({ strapi: mockStrapi });
      return Object.setPrototypeOf(own, base);
    },
  },
}));

const watchlistController = require("../../../../src/api/watchlist/controllers/watchlist.js");

const OUT_OF_SCOPE_DE = "Sie sind nicht berechtigt, diese Projektidee zu merken";
const OUT_OF_SCOPE_EN = "You are not authorized to add this project idea to your watchlist";
const SINGLE_DOCUMENT_DE = "Ein Merklisteneintrag muss sich auf genau ein Dokument beziehen.";
const READ_ONLY_DE = "Merklisteneinträge können nicht geändert werden.";

function makeCtx({ role = "landkreis_user", userId = 7, data = {}, lang = "de", id } = {}) {
  return {
    state: { user: { id: userId, role: { type: role } } },
    params: { id },
    request: { body: { data }, headers: { "accept-language": lang } },
    forbidden: jest.fn((msg) => ({ forbidden: msg })),
    badRequest: jest.fn((msg) => ({ badRequest: msg })),
  };
}

beforeEach(() => {
  mockFindMany.mockReset();
  mockSuperCreate.mockReset();
  mockIsProjectInScope.mockReset();
  mockProjectScopeClause.mockReset();
  mockSuperUpdate.mockReset();
  mockCount.mockReset();
});

describe("watchlist controller - create() project scope", () => {
  test("a project outside the user's scope cannot be watched", async () => {
    mockIsProjectInScope.mockResolvedValue(false);
    const ctx = makeCtx({ data: { project: 3 } });

    await watchlistController.create(ctx);

    expect(mockIsProjectInScope).toHaveBeenCalledWith(mockStrapi, ctx.state.user, 3);
    expect(ctx.forbidden).toHaveBeenCalledWith(OUT_OF_SCOPE_DE);
    expect(mockSuperCreate).not.toHaveBeenCalled();
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  test("accepts the project as { id }", async () => {
    mockIsProjectInScope.mockResolvedValue(false);
    const ctx = makeCtx({ data: { project: { id: 3 } } });

    await watchlistController.create(ctx);

    expect(mockIsProjectInScope).toHaveBeenCalledWith(mockStrapi, ctx.state.user, 3);
    expect(ctx.forbidden).toHaveBeenCalled();
  });

  test("a project in scope is watched as before", async () => {
    mockIsProjectInScope.mockResolvedValue(true);
    mockFindMany.mockResolvedValueOnce([]);
    mockSuperCreate.mockResolvedValue({ data: { id: 1 } });
    const ctx = makeCtx({ role: "landkreis_leader", data: { project: 3 } });

    const result = await watchlistController.create(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(mockFindMany.mock.calls[0][1].filters).toEqual({ owner: { id: 7 }, project: { id: 3 } });
    expect(result).toEqual({ data: { id: 1 } });
  });

  test("an already watched project in scope is still a bad request", async () => {
    mockIsProjectInScope.mockResolvedValue(true);
    mockFindMany.mockResolvedValueOnce([{ id: 99 }]);
    const ctx = makeCtx({ data: { project: 3 } });

    await watchlistController.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalled();
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("a funding is stored as the parsed { id } without a project scope check", async () => {
    mockFindMany.mockResolvedValueOnce([]);
    mockSuperCreate.mockResolvedValue({ data: { id: 2 } });
    const ctx = makeCtx({ data: { funding: "4" } });

    await watchlistController.create(ctx);

    expect(mockIsProjectInScope).not.toHaveBeenCalled();
    expect(ctx.request.body.data.funding).toEqual({ id: 4 });
    expect(mockFindMany.mock.calls[0][1].filters).toEqual({ owner: { id: 7 }, funding: { id: 4 } });
    expect(mockSuperCreate).toHaveBeenCalledWith(ctx);
  });

  test.each([
    ["both a project and a funding", { project: 3, funding: 4 }],
    ["neither", {}],
    ["a funding in a non-id relation form", { funding: { connect: [4] } }],
  ])("an entry naming %s is refused", async (_, data) => {
    mockIsProjectInScope.mockResolvedValue(true);
    const ctx = makeCtx({ data });

    await watchlistController.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith(SINGLE_DOCUMENT_DE);
    expect(mockSuperCreate).not.toHaveBeenCalled();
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
    const ctx = makeCtx({ data: { project } });

    await watchlistController.create(ctx);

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
    const ctx = makeCtx({ data: { project } });

    await watchlistController.create(ctx);

    expect(mockIsProjectInScope).toHaveBeenCalledWith(mockStrapi, ctx.state.user, 3);
    expect(ctx.request.body.data.project).toEqual({ id: 3 });
    expect(mockSuperCreate).toHaveBeenCalledWith(ctx);
  });

  test("the out-of-scope message resolves in English", async () => {
    mockIsProjectInScope.mockResolvedValue(false);
    const ctx = makeCtx({ data: { project: 3 }, lang: "en" });

    await watchlistController.create(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(OUT_OF_SCOPE_EN);
  });
});

describe("watchlist controller - entries of other users stay out of reach", () => {
  test("update is refused, so an entry cannot be moved to another owner or document", async () => {
    const ctx = makeCtx({ id: 11, data: { owner: 7, project: 999 } });

    await watchlistController.update(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(READ_ONLY_DE);
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });

  test("findOne only returns the caller's own entry", async () => {
    mockFindMany.mockResolvedValue([]);
    const ctx = makeCtx({ id: 11 });
    ctx.notFound = jest.fn(() => ({ notFound: true }));

    await watchlistController.findOne(ctx);

    expect(mockFindMany.mock.calls[0][1].filters).toEqual({ id: 11, owner: { id: 7 } });
    expect(ctx.notFound).toHaveBeenCalled();
  });

  test("findOne returns the caller's own entry", async () => {
    mockFindMany.mockResolvedValue([{ id: 11 }]);
    const ctx = makeCtx({ id: 11 });

    expect(await watchlistController.findOne(ctx)).toEqual({ id: 11 });
  });

  test("count only counts the caller's entries", async () => {
    mockCount.mockResolvedValue(2);
    const ctx = makeCtx();

    expect(await watchlistController.count(ctx)).toBe(2);
    expect(mockCount).toHaveBeenCalledWith({ where: { owner: { id: 7 } } });
  });

  test("find limits watched projects to the caller's project scope", async () => {
    const scope = { municipality: { id: { $in: [6] } } };
    mockProjectScopeClause.mockResolvedValue(scope);
    mockFindMany.mockResolvedValue([]);
    const ctx = makeCtx();

    await watchlistController.find(ctx);

    expect(mockProjectScopeClause).toHaveBeenCalledWith(mockStrapi, ctx.state.user);
    expect(mockFindMany.mock.calls[0][1].filters).toEqual({
      owner: { id: 7 },
      $or: [{ funding: { archived: false } }, { project: { $and: [{ archived: false }, scope] } }],
    });
  });

  test("an admin's watched projects are not scope-limited", async () => {
    mockProjectScopeClause.mockResolvedValue(null);
    mockFindMany.mockResolvedValue([]);

    await watchlistController.find(makeCtx({ role: "admin" }));

    expect(mockFindMany.mock.calls[0][1].filters.$or[1]).toEqual({ project: { $and: [{ archived: false }] } });
  });
});
