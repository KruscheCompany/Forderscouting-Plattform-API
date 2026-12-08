"use strict";

const mockFindMany = jest.fn();
const mockSuperCreate = jest.fn();
const mockSuperUpdate = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => {
      const base = { create: mockSuperCreate, update: mockSuperUpdate };
      return Object.setPrototypeOf(cfgFn({ strapi: { entityService: { findMany: mockFindMany } } }), base);
    },
  },
}));

const fundingController = require("../../../../src/api/funding/controllers/funding.js");

const INVALID_DE = "Die Anfrage enthält keine gültigen Daten.";
const ADMIN = { id: 1, role: { type: "admin" } };

const makeCtx = (body, user = ADMIN) => ({
  state: { user },
  params: { id: 5 },
  request: { body, headers: { "accept-language": "de" } },
  badRequest: jest.fn((msg) => ({ badRequest: msg })),
  forbidden: jest.fn((msg) => ({ forbidden: msg })),
});

beforeEach(() => {
  jest.clearAllMocks();
  mockFindMany.mockResolvedValue([{ id: 5, owner: { id: 1 } }]);
  mockSuperCreate.mockResolvedValue({ data: { id: 5 } });
  mockSuperUpdate.mockResolvedValue({ data: { id: 5 } });
});

describe.each(["create", "update"])("funding %s without data", (action) => {
  test.each([{}, { data: null }, { data: "x" }, { data: [] }])("%j is a 400, not a TypeError", async (body) => {
    const ctx = makeCtx(body);

    const result = await fundingController[action](ctx);

    expect(result).toEqual({ badRequest: INVALID_DE });
    expect(mockSuperCreate).not.toHaveBeenCalled();
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });
});

describe("funding owner is set by the server", () => {
  test("create makes the caller the owner, whatever the body says", async () => {
    const ctx = makeCtx({ data: { title: "F", owner: 99 } });

    await fundingController.create(ctx);

    expect(ctx.request.body.data.owner).toBe(ADMIN.id);
    expect(mockSuperCreate).toHaveBeenCalled();
  });

  test("update drops an owner from the body", async () => {
    const ctx = makeCtx({ data: { title: "F", owner: 99 } });

    await fundingController.update(ctx);

    expect(ctx.request.body.data).not.toHaveProperty("owner");
    expect(mockSuperUpdate).toHaveBeenCalled();
  });
});
