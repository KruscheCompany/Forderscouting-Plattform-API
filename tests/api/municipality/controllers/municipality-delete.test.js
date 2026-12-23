"use strict";

const mockFindMany = jest.fn();
const mockSuperDelete = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) =>
      Object.setPrototypeOf(cfgFn({ strapi: { entityService: { findMany: mockFindMany } } }), {
        delete: mockSuperDelete,
      }),
  },
}));

const controller = require("../../../../src/api/municipality/controllers/municipality.js");
const de = require("../../../../de.json");

function makeCtx() {
  return {
    params: { id: 100 },
    request: { headers: {} },
    forbidden: jest.fn((message) => ({ forbidden: message })),
    badRequest: jest.fn((message) => ({ badRequest: message })),
  };
}

describe("municipality controller - delete()", () => {
  beforeEach(() => {
    mockFindMany.mockReset();
    mockSuperDelete.mockReset().mockResolvedValue("deleted");
  });

  test("refuses while users are linked", async () => {
    mockFindMany.mockResolvedValue([{ id: 100, user_details: [{ id: 1 }], locations: [] }]);
    expect(await controller.delete(makeCtx())).toEqual({ forbidden: de.municipalityDeleteHasUsers });
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });

  test("refuses while it still has Orte", async () => {
    mockFindMany.mockResolvedValue([{ id: 100, user_details: [], locations: [{ id: 1000 }] }]);
    expect(await controller.delete(makeCtx())).toEqual({ forbidden: de.municipalityDeleteHasLocations });
    expect(de.municipalityDeleteHasLocations).toEqual(expect.any(String));
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });

  test("loads the Orte it checks", async () => {
    mockFindMany.mockResolvedValue([{ id: 100, user_details: [], locations: [] }]);
    await controller.delete(makeCtx());
    expect(mockFindMany.mock.calls[0][1].populate).toEqual(expect.objectContaining({ locations: expect.anything() }));
  });

  test("deletes a municipality without users and Orte", async () => {
    mockFindMany.mockResolvedValue([{ id: 100, user_details: [], locations: [] }]);
    expect(await controller.delete(makeCtx())).toBe("deleted");
  });

  test("reports an unknown municipality", async () => {
    mockFindMany.mockResolvedValue([]);
    expect(await controller.delete(makeCtx())).toEqual({ badRequest: expect.any(String) });
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });
});
