"use strict";

const mockFindMany = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) =>
      cfgFn({ strapi: { entityService: { findMany: mockFindMany } } }),
  },
}));

const fundingController = require("../../../../src/api/funding/controllers/funding.js");

const EXPECTED_POPULATE = {
  fields: ["key", "title"],
  populate: { logo: { fields: ["url", "name"] } },
};

const adminCtx = (query = {}) => ({
  state: { user: { id: 1, role: { type: "admin" } } },
  request: { headers: {} },
  query,
  params: { id: 5 },
});

beforeEach(() => {
  mockFindMany.mockReset();
  mockFindMany.mockResolvedValue([{ id: 5, owner: { id: 1 } }]);
});

describe("funding reads expose the funding sources", () => {
  test("the funding list populates fundingSources", async () => {
    await fundingController.find(adminCtx());

    expect(mockFindMany.mock.calls[0][1].populate.fundingSources).toEqual(EXPECTED_POPULATE);
  });

  test("the archive listing populates fundingSources", async () => {
    await fundingController.find(adminCtx({ withArchived: "true" }));

    expect(mockFindMany.mock.calls[0][1].populate.fundingSources).toEqual(EXPECTED_POPULATE);
  });

  test("a single funding populates fundingSources", async () => {
    jest.spyOn(fundingController, "getRequests").mockResolvedValue({ id: 5 });

    await fundingController.findOne(adminCtx());

    expect(mockFindMany.mock.calls[0][1].populate.fundingSources).toEqual(EXPECTED_POPULATE);
  });
});
