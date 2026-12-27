"use strict";

const mockProjectFindMany = jest.fn();
const mockPriorityFindMany = jest.fn();

const USER_DETAILS = {
  5: { id: 50, municipality: { id: 10 } },
  9: { id: 90, landkreis: { id: 3 } },
  12: { id: 120, location: "Musterdorf", assignedLocation: { id: 7, title: "Musterdorf", municipality: { id: 10 } } },
  14: { id: 140 },
};

const mockStrapi = {
  entityService: {
    findMany: jest.fn(async (uid, options) => {
      if (uid === "api::user-detail.user-detail") {
        const detail = USER_DETAILS[options.filters.user.id];
        return detail ? [detail] : [];
      }
      if (uid === "api::project.project") return mockProjectFindMany(options);
      if (uid === "api::prioritized-project.prioritized-project") return mockPriorityFindMany(options);
      throw new Error(`unexpected findMany ${uid}`);
    }),
    findOne: jest.fn(async (uid, id) => {
      if (uid === "api::municipality.municipality") return { id, landkreise: [], locations: [] };
      if (uid === "api::landkreis.landkreis") {
        return { id, federalStates: [], municipalities: [{ id: 10, locations: [] }, { id: 11, locations: [] }] };
      }
      throw new Error(`unexpected findOne ${uid}`);
    }),
  },
  log: { error: jest.fn() },
};

jest.mock("@strapi/strapi", () => ({
  factories: { createCoreController: (uid, cfgFn) => cfgFn({ strapi: mockStrapi }) },
}));

const controller = require("../../../../src/api/project/controllers/project.js");
const { routes } = require("../../../../src/api/project/routes/custom-project.js");

const makeCtx = (userId, role, query = {}) => ({
  query,
  state: { user: { id: userId, role: { type: role } } },
  request: { headers: {} },
  forbidden: jest.fn((msg) => ({ forbidden: true, msg })),
  throw: jest.fn((status, msg) => {
    throw new Error(`${status} ${msg}`);
  }),
});

const PROJECT = {
  id: 1,
  status: "grantNotice",
  projectStatus: null,
  plannedStart: "2026-01-01",
  plannedEnd: "2027-01-01",
  sentToFundingAt: "2026-01-01T00:00:00.000Z",
  grantNoticeAt: "2026-01-11T00:00:00.000Z",
  categories: [{ id: 1, title: "Klimaschutz" }],
  municipality: { id: 10, title: "Musterdorf" },
  financialPlan: { costAndFinance: [{ title: "Fördermittel", value: "600,00" }] },
};

const usedFilters = () => mockProjectFindMany.mock.calls.at(-1)[0].filters.$and;
const ownClauses = (id) => [{ owner: { id } }, { editors: { id } }, { readers: { id } }];

beforeEach(() => {
  global.strapi = mockStrapi;
  mockProjectFindMany.mockReset().mockResolvedValue([PROJECT]);
  mockPriorityFindMany.mockReset().mockResolvedValue([]);
});

describe.each(["regionDashboard", "regionDashboardCategories", "regionDashboardProjects"])("%s", (action) => {
  test("has a route", () => {
    expect(routes.some((route) => route.handler === `project.${action}`)).toBe(true);
  });

  test("leaves archived projects out", async () => {
    await controller[action](makeCtx(1, "admin"));
    expect(usedFilters()).toContainEqual({ archived: false });
  });

  test("a municipality leader is limited to their municipality", async () => {
    await controller[action](makeCtx(5, "leader"));
    expect(usedFilters()).toContainEqual({ $or: [{ municipality: { id: { $in: [10] } } }, ...ownClauses(5)] });
  });

  test("a district role gets its municipalities and the district's own projects", async () => {
    await controller[action](makeCtx(9, "landkreis_user"));
    expect(usedFilters()).toContainEqual({
      $or: [{ municipality: { id: { $in: [10, 11] } } }, { landkreis: { id: 3 } }, ...ownClauses(9)],
    });
  });

  test("a user without an anchor is refused", async () => {
    const result = await controller[action](makeCtx(14, "leader"));
    expect(result.forbidden).toBe(true);
    expect(mockProjectFindMany).not.toHaveBeenCalled();
  });

  test("a database error becomes a 500", async () => {
    mockProjectFindMany.mockRejectedValue(new Error("db"));
    await expect(controller[action](makeCtx(1, "admin"))).rejects.toThrow("500");
  });
});

describe("overview", () => {
  test.each(["leader", "landkreis_leader", "admin"])("%s sees the approval time", async (role) => {
    const result = await controller.regionDashboard(makeCtx(role === "leader" ? 5 : 9, role));
    expect(result.banners.approvalTime).toEqual({ averageDays: 10, projects: 1 });
  });

  test.each([
    [5, "authenticated"],
    [9, "landkreis_user"],
    [12, "guest"],
  ])("user %i (%s) does not", async (id, role) => {
    const result = await controller.regionDashboard(makeCtx(id, role));
    expect(result.banners).not.toHaveProperty("approvalTime");
  });

  test("ignores the bar chart's filters", async () => {
    const result = await controller.regionDashboard(
      makeCtx(9, "landkreis_leader", { municipality: "11", status: "completed", startYear: "1999" })
    );
    expect(JSON.stringify(usedFilters())).not.toContain('{"municipality":{"id":{"$in":[11]}}}');
    expect(result.banners.totalProjects).toBe(1);
  });
});

describe("category bars", () => {
  test("a district role can narrow to one municipality", async () => {
    await controller.regionDashboardCategories(makeCtx(9, "landkreis_leader", { municipality: "11" }));
    expect(usedFilters()).toContainEqual({ municipality: { id: { $in: [11] } } });
  });

  test("a municipal role cannot use the municipality filter", async () => {
    await controller.regionDashboardCategories(makeCtx(5, "leader", { municipality: "11" }));
    expect(usedFilters()).not.toContainEqual({ municipality: { id: { $in: [11] } } });
  });

  test("year and status filters reach the bars", async () => {
    const hit = await controller.regionDashboardCategories(makeCtx(1, "admin", { completionYear: "2027", status: "grantNotice" }));
    expect(hit).toEqual([{ id: 1, title: "Klimaschutz", projects: 1, requestedFunding: 600, grantedFunding: 600 }]);
    expect(await controller.regionDashboardCategories(makeCtx(1, "admin", { completionYear: "2020" }))).toEqual([]);
  });
});

describe("guests", () => {
  test.each(["regionDashboard", "regionDashboardCategories"])("%s is limited to their location", async (action) => {
    await controller[action](makeCtx(12, "guest"));
    expect(usedFilters()).toContainEqual({ $or: [{ $and: [{ info: { location: "Musterdorf" } }, { municipality: { id: 10 } }] }, { location: { id: 7 } }] });
  });

  test("get no project list", async () => {
    const result = await controller.regionDashboardProjects(makeCtx(12, "guest"));
    expect(result.forbidden).toBe(true);
    expect(mockProjectFindMany).not.toHaveBeenCalled();
  });
});

describe("project list", () => {
  const priorityFilters = () => mockPriorityFindMany.mock.calls[0][0].filters;

  test("puts the projects of the own priority list first", async () => {
    mockProjectFindMany.mockResolvedValue([
      { ...PROJECT, id: 1, updatedAt: "2026-05-01T00:00:00.000Z" },
      { ...PROJECT, id: 2, updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    mockPriorityFindMany.mockResolvedValue([{ project: null }, { project: { id: 2 } }]);
    const rows = await controller.regionDashboardProjects(makeCtx(5, "leader"));
    expect(rows.map(({ id }) => id)).toEqual([2, 1]);
  });

  test("a municipal role uses its municipality's list", async () => {
    await controller.regionDashboardProjects(makeCtx(5, "authenticated"));
    expect(priorityFilters()).toEqual({ municipality: { id: 10 } });
  });

  test("a district role uses its district's list", async () => {
    await controller.regionDashboardProjects(makeCtx(9, "landkreis_leader"));
    expect(priorityFilters()).toEqual({ landkreis: { id: 3 } });
  });

  test("an admin has no list of their own", async () => {
    await controller.regionDashboardProjects(makeCtx(1, "admin"));
    expect(mockPriorityFindMany).not.toHaveBeenCalled();
  });
});
