"use strict";

const mockFindMany = jest.fn();
const mockSuperCreate = jest.fn();
const mockSuperUpdate = jest.fn();
const mockSuperDelete = jest.fn();
const mockIsProjectInScope = jest.fn();

jest.mock("../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../src/utils/scope-resolver"),
  isProjectInScope: (...args) => mockIsProjectInScope(...args),
}));

const mockStrapi = {
  entityService: { findMany: mockFindMany },
  plugins: { email: { services: { email: { send: jest.fn() } } } },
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

const SINGLE_TARGET_DE = "Eine Anfrage muss sich auf genau ein Dokument beziehen.";
const NOT_ALLOWED_DE = "Sie sind nicht berechtigt, diese Anfrage anzunehmen.";

function makeCtx({ role = "authenticated", userId = 7, data = {}, id } = {}) {
  return {
    state: { user: { id: userId, role: { type: role } } },
    params: { id },
    request: { body: { data }, headers: { "accept-language": "de" } },
    forbidden: jest.fn((msg) => ({ forbidden: msg })),
    badRequest: jest.fn((msg) => ({ badRequest: msg })),
    throw: jest.fn((status, msg) => {
      throw Object.assign(new Error(msg), { status });
    }),
  };
}

const requestRow = ({ funding = null, project = null } = {}) => ({
  id: 5,
  type: "edit",
  approved: false,
  user: { id: 42, username: "req", email: "req@example.com", user_detail: {}, role: { type: "authenticated" } },
  funding,
  project,
});

let acceptFunding;
let acceptProject;

beforeEach(() => {
  mockFindMany.mockReset();
  mockSuperCreate.mockReset();
  mockSuperDelete.mockReset();
  mockIsProjectInScope.mockReset();
  acceptFunding = jest.spyOn(requestController, "acceptFunding").mockResolvedValue();
  acceptProject = jest.spyOn(requestController, "acceptProject").mockResolvedValue();
});

afterEach(() => jest.restoreAllMocks());

describe("request controller - create() names exactly one document", () => {
  test("a request naming both a project and a funding is refused", async () => {
    mockIsProjectInScope.mockResolvedValue(true);
    const ctx = makeCtx({ data: { project: 3, funding: 9, type: "edit" } });

    await requestController.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith(SINGLE_TARGET_DE);
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("a request naming neither is refused", async () => {
    const ctx = makeCtx({ data: { type: "view" } });

    await requestController.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith(SINGLE_TARGET_DE);
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("a funding in a non-id relation form is refused", async () => {
    const ctx = makeCtx({ data: { funding: { connect: [9] }, type: "view" } });

    await requestController.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith(SINGLE_TARGET_DE);
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("a funding-only request is stored as { id }", async () => {
    mockFindMany.mockResolvedValue([]);
    const ctx = makeCtx({ data: { funding: "9", type: "view" } });

    await requestController.create(ctx);

    expect(ctx.request.body.data.funding).toEqual({ id: 9 });
    expect(mockSuperCreate).toHaveBeenCalled();
  });
});

describe("request controller - update() checks the owner of the document it grants", () => {
  test("owning the project does not let you approve access to someone else's funding", async () => {
    mockFindMany
      .mockResolvedValueOnce([
        requestRow({
          funding: { id: 9, title: "F", owner: { id: 99 } },
          project: { id: 3, title: "P", owner: { id: 7 } },
        }),
      ])
      .mockResolvedValue([]);
    const ctx = makeCtx({ id: 5, data: { approved: true } });

    await requestController.update(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith(NOT_ALLOWED_DE);
    expect(acceptFunding).not.toHaveBeenCalled();
    expect(acceptProject).not.toHaveBeenCalled();
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });

  test("the funding owner approves a funding request", async () => {
    mockFindMany
      .mockResolvedValueOnce([requestRow({ funding: { id: 9, title: "F", owner: { id: 7 } } })])
      .mockResolvedValue([]);
    const ctx = makeCtx({ id: 5, data: { approved: true } });

    await requestController.update(ctx);

    expect(acceptFunding).toHaveBeenCalled();
    expect(mockSuperDelete).toHaveBeenCalled();
  });

  test("the project owner approves a project request", async () => {
    mockFindMany
      .mockResolvedValueOnce([requestRow({ project: { id: 3, title: "P", owner: { id: 7 } } })])
      .mockResolvedValue([]);
    const ctx = makeCtx({ id: 5, data: { approved: true } });

    await requestController.update(ctx);

    expect(acceptProject).toHaveBeenCalled();
    expect(acceptFunding).not.toHaveBeenCalled();
  });
});
