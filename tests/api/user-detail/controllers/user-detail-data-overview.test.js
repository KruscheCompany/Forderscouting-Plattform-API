"use strict";

// dataOverview lists project ideas next to fundings; its projects must be
// restricted to the viewer's project scope like GET /api/projects.

const mockFindMany = jest.fn();
const mockProjectScopeClause = jest.fn();
const mockFundingFind = jest.fn();
const SCOPE_CLAUSE = { $or: [{ municipality: { id: { $in: [10] } } }, { owner: { id: 5 } }] };

jest.mock("../../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../../src/utils/scope-resolver"),
  projectScopeClause: (...args) => mockProjectScopeClause(...args),
}));

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) =>
      cfgFn({
        strapi: {
          entityService: { findMany: mockFindMany },
          controller: () => ({ find: mockFundingFind }),
        },
      }),
  },
}));

const userDetailController = require("../../../../src/api/user-detail/controllers/user-detail.js");

const makeCtx = (role, userId = 5) => ({ state: { user: { id: userId, role: { type: role } } }, query: {} });

const projectQuery = () => mockFindMany.mock.calls.find(([uid]) => uid === "api::project.project")[1];

beforeEach(() => {
  mockFindMany.mockReset();
  mockFindMany.mockResolvedValue([]);
  mockProjectScopeClause.mockReset();
  mockProjectScopeClause.mockResolvedValue(SCOPE_CLAUSE);
  mockFundingFind.mockReset();
  mockFundingFind.mockResolvedValue([]);
});

describe("user-detail dataOverview - project scope", () => {
  test.each(["authenticated", "leader", "guest", "landkreis_user", "landkreis_leader"])(
    "a %s's projects are restricted by the project scope clause",
    async (role) => {
      const ctx = makeCtx(role);

      await userDetailController.dataOverview(ctx);

      expect(mockProjectScopeClause).toHaveBeenCalledWith(expect.anything(), ctx.state.user);
      const { $and } = projectQuery().filters;
      expect($and).toContainEqual(SCOPE_CLAUSE);
      expect($and).toContainEqual({ archived: false });
    }
  );

  test("a user without scope gets the fail-closed clause", async () => {
    const { NO_PROJECTS } = jest.requireActual("../../../../src/utils/scope-resolver");
    mockProjectScopeClause.mockResolvedValue(NO_PROJECTS);

    await userDetailController.dataOverview(makeCtx("authenticated"));

    expect(projectQuery().filters.$and).toContain(NO_PROJECTS);
  });

  test("a null clause leaves the filters unchanged", async () => {
    mockProjectScopeClause.mockResolvedValue(null);

    await userDetailController.dataOverview(makeCtx("authenticated"));

    expect(projectQuery().filters.$and).toHaveLength(2);
  });
});
