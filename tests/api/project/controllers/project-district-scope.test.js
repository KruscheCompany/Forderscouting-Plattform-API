"use strict";

// The project read endpoints restrict non-admins with projectScopeClause.
// The real scope resolver runs here against a mocked Strapi, so these tests
// check the filters the controller hands to the database end to end.

const mockProjectFindMany = jest.fn();
const mockProjectFindOne = jest.fn();
const mockCount = jest.fn();
const mockGetContactPersonInfo = jest.fn();

// user id -> user-detail record (as loadUserDetail reads it)
const USER_DETAILS = {
  5: { id: 50, municipality: { id: 10 } }, // leader of municipality 10
  6: { id: 60, municipality: { id: 10 } }, // authenticated of municipality 10
  9: { id: 90, landkreis: { id: 3 } }, // landkreis_user / landkreis_leader of district 3
  12: { id: 120, location: "Musterdorf", assignedLocation: { id: 7, title: "Musterdorf", municipality: { id: 10 } } }, // guest
  14: { id: 140 }, // no anchor at all
};

const MUNICIPALITIES = { 10: { id: 10, landkreise: [{ id: 3, federalStates: [] }], locations: [{ id: 7 }] } };
const LANDKREISE = {
  3: {
    id: 3,
    federalStates: [],
    municipalities: [
      { id: 10, locations: [{ id: 7 }] },
      { id: 11, locations: [] },
    ],
  },
};

const mockStrapi = {
  entityService: {
    findMany: jest.fn(async (uid, options) => {
      if (uid === "api::user-detail.user-detail") {
        const detail = USER_DETAILS[options.filters.user.id];
        return detail ? [detail] : [];
      }
      if (uid === "api::prioritized-project.prioritized-project") return [];
      if (uid === "api::project.project") return mockProjectFindMany(options);
      if (uid === "api::funding-suggestion.funding-suggestion") return [];
      throw new Error(`unexpected findMany ${uid}`);
    }),
    findOne: jest.fn(async (uid, id, options) => {
      if (uid === "api::municipality.municipality") return MUNICIPALITIES[id] || null;
      if (uid === "api::landkreis.landkreis") return LANDKREISE[id] || null;
      if (uid === "api::project.project") return mockProjectFindOne(id, options);
      throw new Error(`unexpected findOne ${uid}`);
    }),
  },
  db: { query: () => ({ count: mockCount }) },
  controller: () => ({ getContactPersonInfo: mockGetContactPersonInfo }),
  log: { error: jest.fn(), debug: jest.fn() },
};

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => cfgFn({ strapi: mockStrapi }),
  },
}));

const projectController = require("../../../../src/api/project/controllers/project.js");

const NO_PROJECTS = { id: { $lt: 0 } };

function makeCtx({ userId, role, params = {}, query = {} }) {
  return {
    params,
    query,
    state: { user: { id: userId, role: { type: role } } },
    request: { headers: {} },
    forbidden: jest.fn((msg) => ({ forbidden: true, msg })),
    notFound: jest.fn((msg) => ({ notFound: true, msg })),
    badRequest: jest.fn((msg) => ({ badRequest: true, msg })),
    throw: jest.fn((status, msg) => {
      throw new Error(`${status} ${msg}`);
    }),
  };
}

const lastProjectQuery = () => mockProjectFindMany.mock.calls.at(-1)[0];

const municipalScope = (userId, municipalityIds) => ({
  $or: [
    { municipality: { id: { $in: municipalityIds } } },
    { owner: { id: userId } },
    { editors: { id: userId } },
    { readers: { id: userId } },
  ],
});

const districtScope = (userId) => ({
  $or: [
    { municipality: { id: { $in: [10, 11] } } },
    { landkreis: { id: 3 } },
    { owner: { id: userId } },
    { editors: { id: userId } },
    { readers: { id: userId } },
  ],
});

const guestScope = { $or: [{ $and: [{ info: { location: "Musterdorf" } }, { municipality: { id: 10 } }] }, { location: { id: 7 } }] };

// A scope clause is one that restricts by municipality/landkreis/location or the no-match id.
const isScopeClause = (clause) =>
  JSON.stringify(clause).includes("municipality") ||
  JSON.stringify(clause).includes("landkreis") ||
  JSON.stringify(clause).includes('"location"') ||
  JSON.stringify(clause).includes("$lt");

beforeEach(() => {
  mockProjectFindMany.mockReset();
  mockProjectFindMany.mockResolvedValue([]);
  mockProjectFindOne.mockReset();
  mockCount.mockReset();
  mockCount.mockResolvedValue(0);
  mockGetContactPersonInfo.mockReset();
  mockGetContactPersonInfo.mockResolvedValue({});
});

describe("_applyScope", () => {
  test("a null clause (admin) leaves the filters untouched", () => {
    const filters = { $or: [{ a: 1 }] };
    expect(projectController._applyScope(filters, null)).toBe(filters);
    expect(filters).toEqual({ $or: [{ a: 1 }] });
  });

  test("creates $and when missing and pushes the clause", () => {
    const filters = {};
    projectController._applyScope(filters, NO_PROJECTS);
    expect(filters.$and).toEqual([NO_PROJECTS]);
  });

  test("appends to an existing $and", () => {
    const filters = { $and: [{ archived: false }] };
    projectController._applyScope(filters, { landkreis: { id: 3 } });
    expect(filters.$and).toEqual([{ archived: false }, { landkreis: { id: 3 } }]);
  });
});

describe("find (GET /api/projects)", () => {
  test("a leader of municipality 10 only gets projects matching their scope clause", async () => {
    await projectController.find(makeCtx({ userId: 5, role: "leader" }));

    const { filters, populate } = lastProjectQuery();
    expect(filters.$and).toContainEqual(municipalScope(5, [10]));
    expect(filters.$and).toContainEqual({ archived: false });
    expect(filters.$or).toEqual(expect.arrayContaining([{ visibility: "all users" }]));
    expect(populate.landkreis).toEqual({ fields: ["id", "title"] });
  });

  test("a district user is scoped to the district's municipalities and district-level projects", async () => {
    await projectController.find(makeCtx({ userId: 9, role: "landkreis_user" }));

    expect(lastProjectQuery().filters.$and).toContainEqual(districtScope(9));
  });

  test("a guest still gets the location clause", async () => {
    await projectController.find(makeCtx({ userId: 12, role: "guest" }));

    expect(lastProjectQuery().filters.$and).toContainEqual(guestScope);
  });

  test("a user without an anchor matches nothing", async () => {
    await projectController.find(makeCtx({ userId: 14, role: "authenticated" }));

    expect(lastProjectQuery().filters.$and).toContainEqual(NO_PROJECTS);
  });

  test("an admin gets no scope clause", async () => {
    await projectController.find(makeCtx({ userId: 1, role: "admin" }));

    const { filters, populate } = lastProjectQuery();
    expect(filters.$and.filter(isScopeClause)).toEqual([]);
    expect(populate.landkreis).toEqual({ fields: ["id", "title"] });
  });
});

describe("findOne (GET /api/projects/:id)", () => {
  test("a project outside the leader's scope is forbidden", async () => {
    mockProjectFindMany.mockResolvedValueOnce([]);
    const ctx = makeCtx({ userId: 5, role: "leader", params: { id: 77 } });

    const result = await projectController.findOne(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Sie sind nicht berechtigt, diese Projektdetails anzuzeigen" });
    const { filters } = lastProjectQuery();
    expect(filters.id).toBe(77);
    expect(filters.$and).toContainEqual(municipalScope(5, [10]));
  });

  test("a project inside the scope loads", async () => {
    mockProjectFindMany.mockResolvedValueOnce([{ id: 77, owner: { id: 1, user_detail: null }, info: null }]);
    const ctx = makeCtx({ userId: 9, role: "landkreis_leader", params: { id: 77 } });

    const result = await projectController.findOne(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(result.id).toBe(77);
    expect(lastProjectQuery().filters.$and).toContainEqual(districtScope(9));
  });

  test("an admin only filters by id", async () => {
    mockProjectFindMany.mockResolvedValueOnce([{ id: 77, owner: null, info: null }]);

    await projectController.findOne(makeCtx({ userId: 1, role: "admin", params: { id: 77 } }));

    expect(lastProjectQuery().filters).toEqual({ id: 77 });
  });
});

describe("getApplicationProcess", () => {
  test("a district user's filters include the district clause", async () => {
    await projectController.getApplicationProcess(makeCtx({ userId: 9, role: "landkreis_user" }));

    const { filters } = lastProjectQuery();
    const clause = filters.$and.find((c) => JSON.stringify(c).includes("landkreis"));
    expect(clause.$or).toContainEqual({ landkreis: { id: 3 } });
    expect(clause).toEqual(districtScope(9));
  });

  test("a guest's filters include the location clause", async () => {
    await projectController.getApplicationProcess(makeCtx({ userId: 12, role: "guest" }));

    expect(lastProjectQuery().filters.$and).toContainEqual(guestScope);
  });

  test("a non-admin without an anchor gets the 'Keine Gemeinde zugewiesen' 403", async () => {
    const ctx = makeCtx({ userId: 14, role: "authenticated" });

    const result = await projectController.getApplicationProcess(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.stringContaining("Keine Gemeinde zugewiesen") });
    expect(mockProjectFindMany).not.toHaveBeenCalled();
  });

  test("an admin gets no scope clause", async () => {
    await projectController.getApplicationProcess(makeCtx({ userId: 1, role: "admin" }));

    expect(lastProjectQuery().filters.$and.filter(isScopeClause)).toEqual([]);
  });
});

describe("projectDashboardStat", () => {
  test("a leader's project query carries the scope clause", async () => {
    await projectController.projectDashboardStat(makeCtx({ userId: 5, role: "leader" }));

    expect(lastProjectQuery().filters.$and).toContainEqual(municipalScope(5, [10]));
  });

  test("a non-admin without an anchor gets the 'Keine Gemeinde zugewiesen' 403", async () => {
    const ctx = makeCtx({ userId: 14, role: "leader" });

    const result = await projectController.projectDashboardStat(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.stringContaining("Keine Gemeinde zugewiesen") });
    expect(mockProjectFindMany).not.toHaveBeenCalled();
  });

  test("sums financial plans saved in German and in English", async () => {
    const titled = (...titles) => ({
      status: null,
      financialPlan: { costAndFinance: titles.map((title) => ({ title, value: "1.000,50" })) },
    });
    mockProjectFindMany.mockResolvedValue([
      titled("Gesamtinvestition", "Fördermittel", "Eigenmittel", "Drittmittel"),
      titled("Total Investment", "Grants", "Own Funds", "Third Party Funds"),
    ]);

    const { financialSums } = await projectController.projectDashboardStat(makeCtx({ userId: 5, role: "leader" }));

    expect(financialSums).toEqual({
      gesamtinvestition: "2.001,00",
      foerdermittel: "2.001,00",
      Eigenmittel: "2.001,00",
      Drittmittel: "2.001,00",
    });
  });
});

describe("findArchived", () => {
  test("a district leader skips the visibility filters but keeps the scope clause", async () => {
    await projectController.findArchived(makeCtx({ userId: 9, role: "landkreis_leader" }));

    const { filters } = lastProjectQuery();
    expect(filters.$or).toBeUndefined();
    expect(filters.archived).toBe(true);
    expect(filters.$and).toContainEqual(districtScope(9));
  });

  test("a municipal leader skips the visibility filters but keeps the scope clause", async () => {
    await projectController.findArchived(makeCtx({ userId: 5, role: "leader" }));

    const { filters } = lastProjectQuery();
    expect(filters.$or).toBeUndefined();
    expect(filters.$and).toContainEqual(municipalScope(5, [10]));
  });

  test("a district user keeps the visibility filters and the scope clause", async () => {
    await projectController.findArchived(makeCtx({ userId: 9, role: "landkreis_user" }));

    const { filters } = lastProjectQuery();
    expect(filters.$or).toEqual(expect.arrayContaining([{ visibility: "all users" }]));
    expect(filters.$and).toContainEqual({ archived: true });
    expect(filters.$and).toContainEqual(districtScope(9));
  });

  test("a guest gets the location clause", async () => {
    await projectController.findArchived(makeCtx({ userId: 12, role: "guest" }));

    expect(lastProjectQuery().filters.$and).toContainEqual(guestScope);
  });

  test("a non-admin without an anchor gets the 'Keine Gemeinde zugewiesen' 403", async () => {
    const result = await projectController.findArchived(makeCtx({ userId: 14, role: "authenticated" }));

    expect(result).toEqual({ forbidden: true, msg: expect.stringContaining("Keine Gemeinde zugewiesen") });
    expect(mockProjectFindMany).not.toHaveBeenCalled();
  });

  test("an admin gets no scope clause", async () => {
    await projectController.findArchived(makeCtx({ userId: 1, role: "admin" }));

    expect(lastProjectQuery().filters).toEqual({ archived: true });
  });
});

describe("validateApplicationAccess", () => {
  const project = {
    id: 77,
    visibility: "all users",
    owner: { id: 1 },
    editors: [],
    readers: [],
    financialPlan: { id: 1 },
    info: { location: "Anderswo" },
    location: { id: 99 },
  };

  test("a project outside the user's scope is not granted", async () => {
    mockProjectFindOne.mockResolvedValueOnce(project);
    mockCount.mockResolvedValueOnce(0);

    const result = await projectController.validateApplicationAccess(
      makeCtx({ userId: 6, role: "authenticated", params: { id: 77 } })
    );

    expect(result).toEqual({
      id: 77,
      accessGranted: false,
      message: "Sie sind nicht berechtigt, diese Projektdetails anzuzeigen",
    });
    const { where } = mockCount.mock.calls[0][0];
    expect(where.$and).toEqual([{ id: 77 }, municipalScope(6, [10])]);
  });

  test("a guest outside their location keeps the location message", async () => {
    mockProjectFindOne.mockResolvedValueOnce(project);
    mockCount.mockResolvedValueOnce(0);

    const result = await projectController.validateApplicationAccess(
      makeCtx({ userId: 12, role: "guest", params: { id: 77 } })
    );

    expect(result).toEqual({
      id: 77,
      accessGranted: false,
      message: "Sie haben keinen Zugriff auf Projekte außerhalb Ihres Standorts.",
    });
    expect(mockCount.mock.calls[0][0].where.$and).toEqual([{ id: 77 }, guestScope]);
  });

  test("a project inside the scope is granted", async () => {
    mockProjectFindOne.mockResolvedValueOnce(project);
    mockCount.mockResolvedValueOnce(1);

    const result = await projectController.validateApplicationAccess(
      makeCtx({ userId: 9, role: "landkreis_user", params: { id: 77 } })
    );

    expect(result).toEqual({ id: 77, financialPlan: { id: 1 }, accessGranted: true });
  });

  test("an admin is granted without a scope check", async () => {
    mockProjectFindOne.mockResolvedValueOnce(project);

    const result = await projectController.validateApplicationAccess(
      makeCtx({ userId: 1, role: "admin", params: { id: 77 } })
    );

    expect(result.accessGranted).toBe(true);
    expect(mockCount).not.toHaveBeenCalled();
  });
});

describe("funding suggestions", () => {
  const ownedBy = (userId) => ({ id: 77, owner: { id: userId }, editors: [] });

  test.each(["listFundingSuggestions", "ignoreFundingSuggestion"])(
    "%s: an owner whose project is outside their scope is forbidden",
    async (action) => {
      mockProjectFindOne.mockResolvedValueOnce(ownedBy(12));
      mockCount.mockResolvedValueOnce(0);
      const ctx = makeCtx({ userId: 12, role: "guest", params: { projectId: "77", suggestionId: "3" } });

      const result = await projectController[action](ctx);

      expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
      expect(mockCount.mock.calls[0][0].where.$and[0]).toEqual({ id: "77" });
    }
  );

  test("listFundingSuggestions: an owner inside their scope gets the list", async () => {
    mockProjectFindOne.mockResolvedValueOnce(ownedBy(5));
    mockCount.mockResolvedValueOnce(1);
    const ctx = makeCtx({ userId: 5, role: "leader", params: { projectId: "77" } });

    const result = await projectController.listFundingSuggestions(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  test("listFundingSuggestions: an admin skips the scope check", async () => {
    mockProjectFindOne.mockResolvedValueOnce(ownedBy(5));
    const ctx = makeCtx({ userId: 1, role: "admin", params: { projectId: "77" } });

    await projectController.listFundingSuggestions(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(mockCount).not.toHaveBeenCalled();
  });
});

describe("dashboard level filter (Landkreis / Verwaltung)", () => {
  const endpoints = ["getApplicationProcess", "projectDashboardStat", "findArchived"];
  const run = (endpoint, ctx) => projectController[endpoint](ctx);
  const districtLevel = (id) => ({ $and: [{ landkreis: { id } }, { municipality: { id: { $null: true } } }] });

  test.each(endpoints)("%s: a district user's municipality filter is added next to the scope", async (endpoint) => {
    await run(endpoint, makeCtx({ userId: 9, role: "landkreis_user", query: { municipality: "11" } }));

    const { $and } = lastProjectQuery().filters;
    expect($and).toContainEqual(districtScope(9));
    expect($and).toContainEqual({ municipality: { id: { $in: [11] } } });
  });

  test.each(endpoints)("%s: a district user's districtLevel is always their own Landkreis", async (endpoint) => {
    await run(endpoint, makeCtx({ userId: 9, role: "landkreis_leader", query: { districtLevel: "99" } }));

    const { $and } = lastProjectQuery().filters;
    expect($and).toContainEqual(districtScope(9));
    expect($and).toContainEqual(districtLevel(3));
  });

  test.each(endpoints)("%s: a municipality outside the district still keeps the scope clause", async (endpoint) => {
    await run(endpoint, makeCtx({ userId: 9, role: "landkreis_user", query: { municipality: "500" } }));

    const { $and } = lastProjectQuery().filters;
    expect($and).toContainEqual(districtScope(9));
    expect($and).toContainEqual({ municipality: { id: { $in: [500] } } });
  });

  test.each(endpoints)("%s: a leader's level params are ignored", async (endpoint) => {
    await run(
      endpoint,
      makeCtx({ userId: 5, role: "leader", query: { municipality: "11", districtLevel: "3", landkreis: "3" } })
    );

    const { $and } = lastProjectQuery().filters;
    expect($and).toContainEqual(municipalScope(5, [10]));
    expect($and.filter(isScopeClause)).toEqual([municipalScope(5, [10])]);
  });

  test.each(endpoints)("%s: an admin's landkreis filter", async (endpoint) => {
    await run(endpoint, makeCtx({ userId: 1, role: "admin", query: { landkreis: "3" } }));

    expect(lastProjectQuery().filters.$and).toContainEqual({
      $or: [{ landkreis: { id: 3 } }, { municipality: { landkreise: { id: 3 } } }],
    });
  });

  test.each(endpoints)("%s: an admin's municipality filter still works", async (endpoint) => {
    await run(endpoint, makeCtx({ userId: 1, role: "admin", query: { municipality: "10,11" } }));

    expect(lastProjectQuery().filters.$and).toContainEqual({ municipality: { id: { $in: [10, 11] } } });
  });
});

describe("dashboard rows carry the Landkreis", () => {
  test("findArchived populates landkreis", async () => {
    await projectController.findArchived(makeCtx({ userId: 1, role: "admin" }));

    expect(lastProjectQuery().populate.landkreis).toEqual({ fields: ["id", "title"] });
  });
});
