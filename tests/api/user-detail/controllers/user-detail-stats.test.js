"use strict";

const mockCounts = {
  "plugin::users-permissions.user": 7,
  "api::watchlist.watchlist": 12,
  "api::project.project": 5,
  "api::funding.funding": 4,
  "api::municipality.municipality": 3,
};
const mockCount = jest.fn();
const mockFindMany = jest.fn();
const mockControllers = {};
const mockStrapi = {
  entityService: { findMany: mockFindMany },
  db: { query: (uid) => ({ count: (...args) => mockCount(uid, ...args), findMany: async () => [] }) },
  controller: (uid) => mockControllers[uid],
};

jest.mock("@strapi/strapi", () => ({
  factories: { createCoreController: (uid, cfgFn) => cfgFn({ strapi: mockStrapi }) },
}));

// The real controllers, so a method that needs a ctx fails here as it does live.
["project", "funding", "watchlist", "municipality"].forEach((name) => {
  mockControllers[`api::${name}.${name}`] = require(`../../../../src/api/${name}/controllers/${name}.js`);
});
const controller = require("../../../../src/api/user-detail/controllers/user-detail.js");

const makeCtx = (role) => ({
  state: { user: { id: 1, role: { type: role } } },
  request: { headers: {} },
  forbidden: jest.fn((message) => ({ forbidden: message })),
});

describe("user-detail controller - statsAndArchive()", () => {
  beforeEach(() => {
    mockCount.mockReset().mockImplementation(async (uid) => mockCounts[uid]);
    mockFindMany.mockReset().mockResolvedValue([]);
  });

  test("gives an admin platform-wide numbers", async () => {
    const { stats, table } = await controller.statsAndArchive(makeCtx("admin"));

    expect(stats).toMatchObject({ users: 7, watchlists: 12, projects: 5, fundings: 4, municipalities: 3 });
    expect(table).toEqual({ projects: [], fundings: [] });
  });

  test("counts every user's watchlist entries", async () => {
    await controller.statsAndArchive(makeCtx("admin"));

    const watchlistCalls = mockCount.mock.calls.filter(([uid]) => uid === "api::watchlist.watchlist");
    expect(watchlistCalls).toEqual([["api::watchlist.watchlist"]]);
  });

  test.each(["api::project.project", "api::funding.funding"])(
    "loads the Landkreis of the owners of archived %s entries",
    async (uid) => {
      await controller.statsAndArchive(makeCtx("admin"));

      const [, options] = mockFindMany.mock.calls.find(([calledUid]) => calledUid === uid);
      expect(options.populate.owner.populate.user_detail.populate).toEqual({
        municipality: { fields: ["title"] },
        landkreis: { fields: ["title"] },
      });
    }
  );

  test.each(["leader", "authenticated", "landkreis_leader", "landkreis_user", "guest"])("refuses a %s", async (role) => {
    const ctx = makeCtx(role);
    await controller.statsAndArchive(ctx);

    expect(ctx.forbidden).toHaveBeenCalled();
    expect(mockCount).not.toHaveBeenCalled();
  });
});

describe("user-detail controller - marketingStats()", () => {
  test("sums financial plans saved in German and in English", async () => {
    const granted = (investmentTitle, fundingTitle) => ({
      title: fundingTitle,
      status: "grantNotice",
      projectStatus: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      financialPlan: {
        costAndFinance: [
          { title: investmentTitle, value: "1.000,00" },
          { title: fundingTitle, value: "600,00" },
        ],
      },
    });
    mockFindMany.mockReset().mockImplementation(async (uid) =>
      uid === "api::project.project"
        ? [granted("Gesamtinvestition", "Fördermittel"), granted("Total Investment", "Grants")]
        : []
    );

    const { funding } = await controller.marketingStats(makeCtx("admin"));

    expect(funding).toEqual({ totalInvestment: 2000, requestedFunding: 1200, securedFunding: 1200 });
  });
});
