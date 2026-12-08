"use strict";

const mockFindMany = jest.fn();
const mockSuperCreate = jest.fn();
const mockIsProjectInScope = jest.fn();

jest.mock("../../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../../src/utils/scope-resolver"),
  isProjectInScope: (...args) => mockIsProjectInScope(...args),
}));

const mockStrapi = { entityService: { findMany: mockFindMany } };

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => {
      const base = { create: mockSuperCreate };
      const own = cfgFn({ strapi: mockStrapi });
      return Object.setPrototypeOf(own, base);
    },
  },
}));

const watchlistController = require("../../../../src/api/watchlist/controllers/watchlist.js");

const OUT_OF_SCOPE_DE = "Sie sind nicht berechtigt, diese Projektidee zu merken";
const OUT_OF_SCOPE_EN = "You are not authorized to add this project idea to your watchlist";

function makeCtx({ role = "landkreis_user", userId = 7, data = {}, lang = "de" } = {}) {
  return {
    state: { user: { id: userId, role: { type: role } } },
    request: { body: { data }, headers: { "accept-language": lang } },
    forbidden: jest.fn((msg) => ({ forbidden: msg })),
    badRequest: jest.fn((msg) => ({ badRequest: msg })),
  };
}

beforeEach(() => {
  mockFindMany.mockReset();
  mockSuperCreate.mockReset();
  mockIsProjectInScope.mockReset();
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

  test("fundings are not scope-checked", async () => {
    mockFindMany.mockResolvedValueOnce([]);
    mockSuperCreate.mockResolvedValue({ data: { id: 2 } });
    const ctx = makeCtx({ data: { funding: 4 } });

    await watchlistController.create(ctx);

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
