"use strict";

// Seam test: the body request.create hands to super.create is what the
// request lifecycle's afterCreate receives as params.data.

const mockFindOne = jest.fn();
const mockFindMany = jest.fn();
const mockEmailSend = jest.fn();
const mockGetEntry = jest.fn();
const mockIsProjectInScope = jest.fn();

jest.mock("../../../src/utils/socket", () => ({ emitToUser: jest.fn() }));
jest.mock("../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../src/utils/scope-resolver"),
  isProjectInScope: (...args) => mockIsProjectInScope(...args),
}));

global.strapi = {
  entityService: { findOne: mockFindOne, findMany: mockFindMany },
  plugins: { email: { services: { email: { send: mockEmailSend } } } },
  controller: () => ({ getEntry: mockGetEntry }),
};

const lifecycles = require("../../../src/api/request/content-types/request/lifecycles.js");

// super.create stands in for Strapi: it fires afterCreate with the body.
jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => {
      const base = {
        create: async (ctx) => {
          // eslint-disable-next-line global-require
          const hooks = require("../../../src/api/request/content-types/request/lifecycles.js");
          await hooks.afterCreate({ params: { data: ctx.request.body.data } });
          return { data: { id: 1 } };
        },
      };
      return Object.setPrototypeOf(cfgFn({ strapi: global.strapi }), base);
    },
  },
}));

const requestController = require("../../../src/api/request/controllers/request.js");

const notifications = { email: { dataRequests: true }, app: { dataRequests: false } };

function makeCtx(role, data) {
  return {
    state: { user: { id: 7, role: { type: role } } },
    request: { body: { data }, headers: {} },
    forbidden: jest.fn(),
    throw: jest.fn(),
  };
}

beforeEach(() => {
  [mockFindOne, mockFindMany, mockEmailSend, mockGetEntry, mockIsProjectInScope].forEach((m) => m.mockReset());
  mockIsProjectInScope.mockResolvedValue(true);
  mockFindMany.mockResolvedValue([]);
  mockGetEntry.mockResolvedValue([{ fullName: "Requester" }]);
  mockFindOne.mockResolvedValue({
    title: "Doc",
    owner: { id: 2, username: "owner", email: "o@example.com", role: { type: "authenticated" }, user_detail: { notifications } },
  });
  process.env.DEF_FROM = "noreply@example.com";
});

test.each([[3], ["3"], [{ id: 3 }]])(
  "a project request (%p) reaches afterCreate with project { id } and the pinned user",
  async (project) => {
    const ctx = makeCtx("landkreis_user", { project, type: "view", user: { id: 999 } });

    await requestController.create(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(mockFindOne).toHaveBeenCalledWith("api::project.project", 3, expect.anything());
    expect(mockGetEntry).toHaveBeenCalledWith({ state: { user: { id: 7 } } }, false);
    expect(mockEmailSend).toHaveBeenCalledWith(expect.objectContaining({ to: "o@example.com" }));
  }
);

test("a funding request reaches afterCreate with funding { id }", async () => {
  const ctx = makeCtx("authenticated", { funding: { id: 4 }, type: "view" });

  await requestController.create(ctx);

  expect(mockFindOne).toHaveBeenCalledWith("api::funding.funding", 4, expect.anything());
  expect(mockGetEntry).toHaveBeenCalledWith({ state: { user: { id: 7 } } }, false);
});

test("lifecycles module is the one under test", () => {
  expect(typeof lifecycles.afterCreate).toBe("function");
});
