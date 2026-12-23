"use strict";

const mockUserFindMany = jest.fn();
const mockResolveUserScope = jest.fn();
const mockResolveScope = jest.fn();
const mockLoadOwnAnchor = jest.fn();
const mockMunicipalOwnerIds = jest.fn();

jest.mock("../../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../../src/utils/scope-resolver"),
  resolveUserScope: (...args) => mockResolveUserScope(...args),
  resolveScope: (...args) => mockResolveScope(...args),
}));

jest.mock("../../../../src/utils/project-create-target", () => ({
  ...jest.requireActual("../../../../src/utils/project-create-target"),
  municipalOwnerIds: (...args) => mockMunicipalOwnerIds(...args),
  loadOwnAnchor: (...args) => mockLoadOwnAnchor(...args),
}));

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => cfgFn({ strapi: { entityService: { findMany: mockUserFindMany } } }),
  },
}));

const controller = require("../../../../src/api/municipality/controllers/municipality.js");

function makeCtx(role, municipalityId = 12) {
  return {
    state: { user: { id: 1, role: { type: role } } },
    params: { id: String(municipalityId) },
    request: { headers: {} },
    forbidden: jest.fn((message) => ({ forbidden: message })),
  };
}

beforeEach(() => {
  mockUserFindMany.mockReset();
  mockUserFindMany.mockResolvedValue([
    { id: 8, user_detail: { fullName: "Zoe Ziegler" } },
    { id: 7, user_detail: { fullName: "Anna Albers" } },
  ]);
  mockResolveUserScope.mockReset();
  mockResolveScope.mockReset();
  mockResolveScope.mockImplementation(async (s, { landkreisId }) =>
    landkreisId === 3 ? { municipalityIds: [12, 13], landkreisIds: [3] } : null
  );
  mockLoadOwnAnchor.mockReset();
  mockLoadOwnAnchor.mockResolvedValue({ municipalityId: null, landkreisId: 3 });
  mockMunicipalOwnerIds.mockReset();
  mockMunicipalOwnerIds.mockResolvedValue([7, 8]);
});

describe("municipality controller - ownerCandidates()", () => {
  test("admin gets the candidates sorted by name", async () => {
    const result = await controller.ownerCandidates(makeCtx("admin"));

    expect(mockMunicipalOwnerIds).toHaveBeenCalledWith(expect.anything(), 12);
    expect(mockLoadOwnAnchor).not.toHaveBeenCalled();
    expect(result).toEqual([
      { id: 7, fullName: "Anna Albers" },
      { id: 8, fullName: "Zoe Ziegler" },
    ]);
  });

  test("a district user gets candidates of a municipality in their Landkreis", async () => {
    const result = await controller.ownerCandidates(makeCtx("landkreis_user", 13));

    expect(mockMunicipalOwnerIds).toHaveBeenCalledWith(expect.anything(), 13);
    expect(result).toHaveLength(2);
  });

  test("a district user is refused outside their Landkreis", async () => {
    const ctx = makeCtx("landkreis_leader", 50);

    await controller.ownerCandidates(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith("Diese Verwaltung gehört nicht zu Ihrem Landkreis");
    expect(mockMunicipalOwnerIds).not.toHaveBeenCalled();
  });

  test.each(["leader", "authenticated", "guest"])("a %s is refused", async (role) => {
    const ctx = makeCtx(role);

    await controller.ownerCandidates(ctx);

    expect(ctx.forbidden).toHaveBeenCalled();
    expect(mockMunicipalOwnerIds).not.toHaveBeenCalled();
  });

  test("no candidates returns [] without a user lookup", async () => {
    mockMunicipalOwnerIds.mockResolvedValue([]);

    expect(await controller.ownerCandidates(makeCtx("admin"))).toEqual([]);
    expect(mockUserFindMany).not.toHaveBeenCalled();
  });

  test("an invalid id is refused", async () => {
    const ctx = makeCtx("admin", "abc");

    await controller.ownerCandidates(ctx);

    expect(ctx.forbidden).toHaveBeenCalled();
    expect(mockMunicipalOwnerIds).not.toHaveBeenCalled();
  });

  test("a district user's stray municipality anchor is ignored", async () => {
    mockLoadOwnAnchor.mockResolvedValue({ municipalityId: 99, landkreisId: 3 });
    mockResolveUserScope.mockResolvedValue({ municipalityIds: [99], landkreisIds: [3] });

    const allowed = makeCtx("landkreis_user", 13);
    const stray = makeCtx("landkreis_user", 99);
    await controller.ownerCandidates(allowed);
    await controller.ownerCandidates(stray);

    expect(allowed.forbidden).not.toHaveBeenCalled();
    expect(stray.forbidden).toHaveBeenCalledWith("Diese Verwaltung gehört nicht zu Ihrem Landkreis");
  });
});
