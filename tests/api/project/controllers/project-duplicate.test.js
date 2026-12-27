"use strict";

const mockCreate = jest.fn();
const mockResolveUserScope = jest.fn();

jest.mock("../../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../../src/utils/scope-resolver"),
  resolveUserScope: (...args) => mockResolveUserScope(...args),
}));

const mockFindMany = jest.fn();
const mockUserDetailFind = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) =>
      cfgFn({
        strapi: {
          entityService: {
            create: mockCreate,
            findMany: mockFindMany,
            // resolveScope for the scoped findOne: municipality 50 with one Ort.
            findOne: jest.fn(async (uid, id) => ({ id, landkreise: [], locations: [{ id: 500 }] })),
          },
          db: { query: () => ({ count: jest.fn().mockResolvedValue(0) }) },
          controller: () => ({ find: mockUserDetailFind }),
        },
      }),
  },
}));

const projectController = require("../../../../src/api/project/controllers/project.js");

const ctx = { badRequest: jest.fn() };

function makePayload({ detail, roleType = "authenticated", originalMunicipality = { id: 100 } }) {
  return {
    user: { id: 4, role: { type: roleType }, user_detail: { fullName: "U", ...detail } },
    project: { id: 8, title: "Idee", municipality: originalMunicipality, owner: { id: 1 }, categories: [] },
  };
}

const createdData = () => mockCreate.mock.calls[0][1].data;

beforeEach(() => {
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({ id: 99 });
  mockResolveUserScope.mockReset();
  mockFindMany.mockReset();
  mockFindMany.mockResolvedValue([{ id: 1, municipality: null, landkreis: { id: 10 } }]);
});

describe("duplicateProject - municipality of the copy", () => {
  test("a district user's copy becomes a district-level project of their own landkreis", async () => {
    await projectController.duplicateProject(
      ctx,
      makePayload({ roleType: "landkreis_user", detail: { municipality: null }, originalMunicipality: { id: 100 } })
    );

    expect(createdData().municipality).toBeNull();
    expect(createdData().landkreis).toBe(10);
    expect(mockResolveUserScope).not.toHaveBeenCalled();
  });

  test("a legacy landkreis-only authenticated user's copy becomes a district-level project of their landkreis", async () => {
    await projectController.duplicateProject(ctx, makePayload({ detail: { municipality: null, landkreis: { id: 10 } } }));

    expect(createdData().municipality).toBeNull();
    expect(createdData().landkreis).toBe(10);
  });

  test("the legacy check reads the stored profile, not the payload's user detail", async () => {
    await projectController.duplicateProject(ctx, makePayload({ detail: { municipality: null } }));

    expect(createdData().landkreis).toBe(10);
    expect(createdData().municipality).toBeNull();
  });

  test("an authenticated user with neither municipality nor landkreis gets a copy without either", async () => {
    mockFindMany.mockResolvedValue([{ id: 1, municipality: null, landkreis: null }]);

    await projectController.duplicateProject(ctx, makePayload({ detail: { municipality: null } }));

    expect(createdData()).not.toHaveProperty("municipality");
    expect(createdData()).not.toHaveProperty("landkreis");
  });

  test("a leader without municipality does not get the legacy district treatment", async () => {
    await projectController.duplicateProject(ctx, makePayload({ roleType: "leader", detail: { municipality: null } }));

    expect(createdData()).not.toHaveProperty("municipality");
    expect(createdData()).not.toHaveProperty("landkreis");
  });

  test("a municipality user's copy goes to their municipality", async () => {
    await projectController.duplicateProject(
      ctx,
      makePayload({ detail: { municipality: { id: 50 }, landkreis: null }, originalMunicipality: { id: 100 } })
    );

    expect(createdData().municipality).toBe(50);
    expect(mockResolveUserScope).not.toHaveBeenCalled();
  });

  test("a guest's copy goes to their location's municipality, not a stored one", async () => {
    await projectController.duplicateProject(
      ctx,
      makePayload({
        roleType: "guest",
        detail: { municipality: { id: 999 }, assignedLocation: { id: 1000, municipality: { id: 100 } } },
        originalMunicipality: { id: 5 },
      })
    );

    expect(createdData().municipality).toBe(100);
  });

  test("an admin's copy keeps the original's municipality", async () => {
    await projectController.duplicateProject(
      ctx,
      makePayload({ roleType: "admin", detail: { municipality: null, landkreis: null }, originalMunicipality: { id: 100 } })
    );

    expect(createdData().municipality).toBe(100);
    expect(mockResolveUserScope).not.toHaveBeenCalled();
  });

  test("an admin's copy keeps the original's municipality even if the admin has a stored one", async () => {
    await projectController.duplicateProject(
      ctx,
      makePayload({ roleType: "admin", detail: { municipality: { id: 50 }, landkreis: null }, originalMunicipality: { id: 100 } })
    );

    expect(createdData().municipality).toBe(100);
  });

  test("a municipal user's copy does not keep the original's landkreis", async () => {
    const payload = makePayload({ detail: { municipality: { id: 50 } } });
    payload.project.landkreis = { id: 10, title: "LK" };

    await projectController.duplicateProject(ctx, payload);

    expect(createdData()).not.toHaveProperty("landkreis");
  });

  test("an admin's copy keeps the original's landkreis", async () => {
    const payload = makePayload({ roleType: "admin", detail: {}, originalMunicipality: null });
    payload.project.landkreis = { id: 10, title: "LK" };

    await projectController.duplicateProject(ctx, payload);

    expect(createdData().landkreis).toBe(10);
  });
});

describe("duplicateProject - what a copy starts with", () => {
  const approved = (overrides) => {
    const payload = makePayload(overrides);
    Object.assign(payload.project, {
      status: "grantNotice",
      projectStatus: "completed",
      sentToFundingAt: "2026-01-01",
      grantNoticeAt: "2026-02-01",
      location: { id: 7, title: "Haselund" },
      info: { location: "Haselund", phone: "1" },
      applicationProcessSteps: [{ name: "a", status: "done" }],
      financialPlan: { description: "plan" },
    });
    return payload;
  };

  test("no application outcome, but the plan and nested status values stay", async () => {
    await projectController.duplicateProject(ctx, approved({ detail: { municipality: { id: 100 } } }));

    ["status", "projectStatus", "sentToFundingAt", "grantNoticeAt"].forEach((field) =>
      expect(createdData()).not.toHaveProperty(field)
    );
    expect(createdData().financialPlan).toEqual({ description: "plan" });
    expect(createdData().applicationProcessSteps).toEqual([{ name: "a", status: "done" }]);
  });

  test("a copy in the same municipality keeps the link to its village", async () => {
    await projectController.duplicateProject(ctx, approved({ detail: { municipality: { id: 100 } } }));

    expect(createdData().location).toBe(7);
    expect(createdData().info.location).toBe("Haselund");
  });

  test("an admin's copy keeps the village", async () => {
    await projectController.duplicateProject(ctx, approved({ roleType: "admin", detail: {} }));

    expect(createdData().location).toBe(7);
  });

  test.each([
    ["another municipality", { detail: { municipality: { id: 50 } } }],
    ["a landkreis", { roleType: "landkreis_user", detail: {} }],
  ])("a copy that moves to %s has no village", async (_, overrides) => {
    await projectController.duplicateProject(ctx, approved(overrides));

    expect(createdData()).not.toHaveProperty("location");
    expect(createdData().info).toEqual({ phone: "1" });
  });
});

describe("duplicateProjectDirectly - through the scoped findOne", () => {
  const makeCtx = (role, userId = 1) => ({
    params: { id: 8 },
    request: { headers: {} },
    state: { user: { id: userId, role: { type: role } } },
    forbidden: jest.fn((msg) => ({ forbidden: true, msg })),
    badRequest: jest.fn(),
  });

  beforeEach(() => {
    mockUserDetailFind.mockReset();
    mockUserDetailFind.mockResolvedValue({ fullName: "A" });
    // The stored district-level project; the landkreis only comes back if populated.
    mockFindMany.mockImplementation(async (uid, opts) => {
      if (uid !== "api::project.project") return [];
      const project = { id: 8, title: "Idee", visibility: "all users", owner: { id: 77 }, municipality: null, categories: [] };
      if (opts.populate?.landkreis) project.landkreis = { id: 10, title: "LK" };
      return [project];
    });
  });

  test("findOne populates the landkreis", async () => {
    await projectController.findOne(makeCtx("admin"));

    expect(mockFindMany.mock.calls[0][1].populate.landkreis).toEqual({ fields: ["id", "title"] });
  });

  test("findOne does not hand out the owner's profile", async () => {
    await projectController.findOne(makeCtx("admin"));

    expect(mockFindMany.mock.calls[0][1].populate.owner.populate.user_detail).toEqual({ fields: ["id"] });
  });

  test("an admin's direct duplicate of a district-level project keeps its landkreis", async () => {
    await projectController.duplicateProjectDirectly(makeCtx("admin"));

    expect(createdData().landkreis).toBe(10);
    expect(createdData()).not.toHaveProperty("municipality");
  });

  test("a project the scoped findOne refuses is a 403, not a TypeError", async () => {
    mockFindMany.mockImplementation(async (uid) => {
      if (uid === "api::project.project") return [];
      return [{ id: 1, municipality: { id: 50 }, landkreis: null }];
    });
    const refused = makeCtx("authenticated", 4);

    const result = await projectController.duplicateProjectDirectly(refused);

    expect(result).toEqual({ forbidden: true, msg: "Sie können diese Projektidee nicht duplizieren" });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("a refusal that leaves findOne returning undefined (real ctx.forbidden) is a 403", async () => {
    mockFindMany.mockImplementation(async () => []);
    const refused = makeCtx("authenticated", 4);
    refused.forbidden = jest.fn();

    await expect(projectController.duplicateProjectDirectly(refused)).resolves.toBeUndefined();

    expect(refused.forbidden).toHaveBeenLastCalledWith("Sie können diese Projektidee nicht duplizieren");
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe("duplicateProjectFromRequest - approving a duplicate request", () => {
  const OWNER = 77;
  const REQUESTER = 4;
  const ownerCtx = () => ({
    params: { id: 5 },
    request: { headers: { "accept-language": "de" } },
    state: { user: { id: OWNER, role: { type: "authenticated" } } },
  });
  const makeRequest = () => ({
    id: 5,
    type: "duplicate",
    project: { id: 8, title: "Idee" },
    user: { id: REQUESTER, role: { type: "authenticated" }, user_detail: { fullName: "R", municipality: { id: 50 } } },
  });

  beforeEach(() => {
    mockFindMany.mockImplementation(async (uid) => {
      if (uid !== "api::project.project") return [{ id: OWNER, municipality: { id: 50 }, landkreis: null }];
      return [{ id: 8, title: "Idee", visibility: "listed only", owner: { id: OWNER }, municipality: { id: 50 }, categories: [] }];
    });
  });

  test("creates the copy for the requester and leaves the request untouched", async () => {
    const request = makeRequest();

    await projectController.duplicateProjectFromRequest(ownerCtx(), request);

    expect(createdData().owner).toBe(REQUESTER);
    expect(createdData().dupFrom).toEqual({ id: 8 });
    expect(request.project).toEqual({ id: 8, title: "Idee" });
  });

  test("an original the owner can no longer load (e.g. archived) is a 400, not a TypeError", async () => {
    mockFindMany.mockImplementation(async (uid) =>
      uid === "api::project.project" ? [] : [{ id: OWNER, municipality: { id: 50 }, landkreis: null }]
    );

    const attempt = projectController.duplicateProjectFromRequest(ownerCtx(), makeRequest());

    await expect(attempt).rejects.toMatchObject({
      name: "ApplicationError",
      message: "Die Projektidee kann nicht mehr dupliziert werden. Sie ist archiviert oder nicht mehr verfügbar.",
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("a failing create reaches the caller instead of being returned as a response", async () => {
    mockCreate.mockRejectedValue(new Error("both levels set"));

    await expect(projectController.duplicateProjectFromRequest(ownerCtx(), makeRequest())).rejects.toThrow("both levels set");
  });
});

describe("duplicateProjectDirectly - create failure", () => {
  test("is not swallowed into a 400 carrying the raw error", async () => {
    mockUserDetailFind.mockResolvedValue({ fullName: "A" });
    mockFindMany.mockImplementation(async (uid) =>
      uid === "api::project.project"
        ? [{ id: 8, title: "Idee", visibility: "all users", owner: { id: 77 }, municipality: null, categories: [] }]
        : []
    );
    mockCreate.mockRejectedValue(new Error("db down"));
    const ctx = {
      params: { id: 8 },
      request: { headers: {} },
      state: { user: { id: 1, role: { type: "admin" } } },
      forbidden: jest.fn(),
      badRequest: jest.fn(),
    };

    await expect(projectController.duplicateProjectDirectly(ctx)).rejects.toThrow("db down");
    expect(ctx.badRequest).not.toHaveBeenCalled();
  });
});

describe("hasEditRole", () => {
  const makeCtx = (userId) => ({
    params: { id: 8 },
    request: { headers: {} },
    state: { user: { id: userId, role: { type: "authenticated" } } },
    forbidden: jest.fn(),
  });

  beforeEach(() => {
    mockFindMany.mockImplementation(async (uid) => {
      if (uid !== "api::project.project") return [{ id: 1, municipality: { id: 50 }, landkreis: null }];
      return [{ id: 8, owner: { id: 77 }, editors: [{ id: 5, username: "e" }] }];
    });
  });

  test("a project the scoped findOne refuses means no edit role, not a TypeError", async () => {
    mockFindMany.mockImplementation(async (uid) =>
      uid === "api::project.project" ? [] : [{ id: 1, municipality: { id: 50 }, landkreis: null }]
    );

    await expect(projectController.hasEditRole(makeCtx(4))).resolves.toBe(false);
  });

  test("an editor has the edit role", async () => {
    await expect(projectController.hasEditRole(makeCtx(5))).resolves.toBe(true);
  });

  test("the owner has the edit role", async () => {
    await expect(projectController.hasEditRole(makeCtx(77))).resolves.toBe(true);
  });

  test("a reader has no edit role", async () => {
    await expect(projectController.hasEditRole(makeCtx(4))).resolves.toBe(false);
  });
});
