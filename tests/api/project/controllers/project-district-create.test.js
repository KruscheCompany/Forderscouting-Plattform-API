"use strict";

// The real project-create-target and scope-resolver run against a mocked Strapi.

const mockEntityFindMany = jest.fn();
const mockEntityFindOne = jest.fn();
const mockEntityUpdate = jest.fn();
const mockEntityCreate = jest.fn();
const mockEntityDelete = jest.fn();
const mockDbFindOne = jest.fn();
const mockDbFindMany = jest.fn();
const mockSuperCreate = jest.fn();
const mockSuperUpdate = jest.fn();
const mockSuperDelete = jest.fn();
const mockLogError = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) => {
      const base = { create: mockSuperCreate, update: mockSuperUpdate, delete: mockSuperDelete };
      const own = cfgFn({
        strapi: {
          entityService: {
            findMany: mockEntityFindMany,
            findOne: mockEntityFindOne,
            update: mockEntityUpdate,
            create: mockEntityCreate,
            delete: mockEntityDelete,
          },
          db: {
            query: (uid) => ({
              findOne: (...args) => mockDbFindOne(uid, ...args),
              findMany: (...args) => mockDbFindMany(uid, ...args),
            }),
          },
          log: { info: jest.fn(), error: mockLogError },
        },
      });
      return Object.setPrototypeOf(own, base);
    },
  },
}));

const projectController = require("../../../../src/api/project/controllers/project.js");

const LEADER = 2;
const DISTRICT_USER = 7;
const DISTRICT_LEADER = 8;
const NEW_PROJECT = 718;

const DETAILS = {
  [LEADER]: { id: 102, municipality: { id: 10 }, landkreis: null },
  [DISTRICT_USER]: { id: 107, municipality: null, landkreis: { id: 3 } },
  [DISTRICT_LEADER]: { id: 108, municipality: null, landkreis: { id: 3 } },
};

const RECORDS = {
  "api::municipality.municipality": {
    10: { id: 10, landkreise: [{ id: 3, federalStates: [] }], locations: [{ id: 100 }, { id: 101 }] },
    11: { id: 11, landkreise: [{ id: 3, federalStates: [] }], locations: [{ id: 110 }] },
    20: { id: 20, landkreise: [{ id: 4, federalStates: [] }], locations: [{ id: 200 }] },
  },
  "api::landkreis.landkreis": {
    3: {
      id: 3,
      federalStates: [],
      municipalities: [
        { id: 10, locations: [{ id: 100 }, { id: 101 }] },
        { id: 11, locations: [{ id: 110 }] },
      ],
    },
  },
};

// Stored projects, for the archive lookup.
const PROJECTS = {
  70: { id: 70, municipality: null, landkreis: 3 },
  71: { id: 71, municipality: 10, landkreis: null },
};

const USERS_BY_MUNICIPALITY = { 10: [{ id: 55 }, { id: 56 }], 11: [] };

function makeCtx({ data, role, userId, params = {} }) {
  return {
    params,
    state: { user: { id: userId, role: { type: role } } },
    request: { headers: {}, body: { data } },
    forbidden: jest.fn((msg) => ({ forbidden: true, msg })),
    badRequest: jest.fn((msg) => ({ badRequest: true, msg })),
  };
}

const projectFindManyCalls = () =>
  mockEntityFindMany.mock.calls.filter(([uid]) => uid === "api::project.project").map(([, opts]) => opts);

// The data written per project update; the populate used to read it back is ignored.
const projectUpdates = () =>
  mockEntityUpdate.mock.calls
    .filter(([uid]) => uid === "api::project.project")
    .map(([uid, id, opts]) => [uid, id, { data: opts.data }]);

beforeEach(() => {
  [
    mockEntityFindMany,
    mockEntityFindOne,
    mockEntityUpdate,
    mockEntityCreate,
    mockEntityDelete,
    mockDbFindOne,
    mockDbFindMany,
    mockSuperCreate,
    mockSuperUpdate,
    mockSuperDelete,
    mockLogError,
  ].forEach((m) => m.mockReset());

  mockEntityFindMany.mockImplementation(async (uid, opts) => {
    if (uid === "api::user-detail.user-detail") {
      const detail = DETAILS[opts.filters.user.id];
      return detail ? [detail] : [];
    }
    if (uid === "api::project.project") {
      const project = PROJECTS[opts.filters.id];
      if (!project) return [];
      if (opts.filters.landkreis) return project.landkreis === opts.filters.landkreis.id ? [project] : [];
      return [project];
    }
    return [];
  });
  mockEntityFindOne.mockImplementation(async (uid, id) => RECORDS[uid]?.[id] ?? null);
  mockDbFindMany.mockImplementation(async (uid, { where } = {}) => {
    if (uid === "plugin::users-permissions.user") {
      return USERS_BY_MUNICIPALITY[where.user_detail.municipality.id] || [];
    }
    return [];
  });
  mockDbFindOne.mockResolvedValue(null);
  mockSuperCreate.mockResolvedValue({ data: { id: NEW_PROJECT } });
  mockSuperUpdate.mockResolvedValue({ data: { id: 70 } });
  mockSuperDelete.mockResolvedValue({ data: { id: 70 } });
  mockEntityCreate.mockResolvedValue({ id: 900 });
});

describe("project create - the target comes from the server, not the body", () => {
  test("a district user creating for a municipality: owner is the chosen user, the creator is editor", async () => {
    const ctx = makeCtx({
      role: "landkreis_user",
      userId: DISTRICT_USER,
      data: { title: "x", municipality: 10, ownerUser: 55, location: { id: 100 }, owner: 999, editors: [999], landkreis: 3 },
    });

    const result = await projectController.create(ctx);

    expect(result).toEqual({ data: { id: NEW_PROJECT } });
    const body = ctx.request.body.data;
    ["owner", "municipality", "landkreis", "editors", "ownerUser", "location"].forEach((key) =>
      expect(body).not.toHaveProperty(key)
    );
    expect(projectUpdates()).toEqual([
      [
        "api::project.project",
        NEW_PROJECT,
        { data: { owner: 55, municipality: 10, landkreis: null, editors: [DISTRICT_USER, 999], location: 100 } },
      ],
    ]);
  });

  test("a leader's chosen editors are linked with the new project", async () => {
    const ctx = makeCtx({ role: "leader", userId: LEADER, data: { title: "x", location: 100, editors: [{ id: 56 }, { id: 57 }] } });

    await projectController.create(ctx);

    expect(ctx.request.body.data).not.toHaveProperty("editors");
    expect(projectUpdates()[0][2].data.editors).toEqual([56, 57]);
  });

  test("a leader's body municipality is ignored: the project is stored in their own", async () => {
    const ctx = makeCtx({ role: "leader", userId: LEADER, data: { title: "x", municipality: 99, location: 100 } });

    await projectController.create(ctx);

    expect(mockSuperCreate).toHaveBeenCalledTimes(1);
    expect(projectUpdates()).toEqual([
      [
        "api::project.project",
        NEW_PROJECT,
        { data: { owner: LEADER, municipality: 10, landkreis: null, editors: [], location: 100 } },
      ],
    ]);
  });

  test("a leader still needs an Ort", async () => {
    const ctx = makeCtx({ role: "leader", userId: LEADER, data: { title: "x" } });

    const result = await projectController.create(ctx);

    expect(result).toEqual({ badRequest: true, msg: "Bitte wählen Sie einen Ort aus" });
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("a district-level project without an Ort is created in the own landkreis", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", userId: DISTRICT_LEADER, data: { title: "x", location: null } });

    const result = await projectController.create(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(result).toEqual({ data: { id: NEW_PROJECT } });
    expect(projectUpdates()).toEqual([
      [
        "api::project.project",
        NEW_PROJECT,
        { data: { owner: DISTRICT_LEADER, municipality: null, landkreis: 3, editors: [] } },
      ],
    ]);
  });

  test("a district-level project's Ort must lie in the district", async () => {
    const inDistrict = makeCtx({ role: "landkreis_user", userId: DISTRICT_USER, data: { title: "x", location: 110 } });
    const outside = makeCtx({ role: "landkreis_user", userId: DISTRICT_USER, data: { title: "x", location: 200 } });

    await projectController.create(inDistrict);
    const result = await projectController.create(outside);

    expect(projectUpdates()[0][2].data).toMatchObject({ landkreis: 3, location: 110 });
    expect(result).toEqual({ forbidden: true, msg: "Der gewählte Ort liegt nicht in Ihrem Landkreis" });
    expect(mockSuperCreate).toHaveBeenCalledTimes(1);
  });

  test("a district user creating for a municipality still needs an Ort of that municipality", async () => {
    const missing = makeCtx({
      role: "landkreis_user",
      userId: DISTRICT_USER,
      data: { title: "x", municipality: 10, ownerUser: 55 },
    });
    const otherMunicipality = makeCtx({
      role: "landkreis_user",
      userId: DISTRICT_USER,
      data: { title: "x", municipality: 10, ownerUser: 55, location: 110 },
    });

    expect(await projectController.create(missing)).toEqual({ badRequest: true, msg: "Bitte wählen Sie einen Ort aus" });
    expect(await projectController.create(otherMunicipality)).toEqual({
      forbidden: true,
      msg: "Der gewählte Ort liegt nicht in Ihrer Verwaltung",
    });
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("a municipality outside the district is forbidden", async () => {
    const ctx = makeCtx({
      role: "landkreis_user",
      userId: DISTRICT_USER,
      data: { title: "x", municipality: 20, ownerUser: 55, location: 200 },
    });

    const result = await projectController.create(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Diese Verwaltung gehört nicht zu Ihrem Landkreis" });
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("a municipality without users is a bad request", async () => {
    const ctx = makeCtx({
      role: "landkreis_user",
      userId: DISTRICT_USER,
      data: { title: "x", municipality: 11, ownerUser: 55, location: 110 },
    });

    const result = await projectController.create(ctx);

    expect(result).toEqual({
      badRequest: true,
      msg: "Diese Verwaltung hat noch keine Benutzer*innen. Ein Projekt kann erst angelegt werden, wenn es dort Benutzer*innen gibt.",
    });
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("an owner outside the municipality is a bad request", async () => {
    const ctx = makeCtx({
      role: "landkreis_user",
      userId: DISTRICT_USER,
      data: { title: "x", municipality: 10, ownerUser: 77, location: 100 },
    });

    const result = await projectController.create(ctx);

    expect(result).toEqual({ badRequest: true, msg: "Bitte wählen Sie eine*n Benutzer*in dieser Verwaltung aus" });
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("an admin may create a district-level project without an Ort", async () => {
    const ctx = makeCtx({ role: "admin", userId: 1, data: { title: "x", landkreis: { id: 3 } } });

    await projectController.create(ctx);

    expect(projectUpdates()).toEqual([
      ["api::project.project", NEW_PROJECT, { data: { owner: 1, municipality: null, landkreis: 3, editors: [] } }],
    ]);
  });

  test("an admin may not create a project for a municipality and a landkreis at once", async () => {
    const ctx = makeCtx({ role: "admin", userId: 1, data: { title: "x", municipality: 10, landkreis: 3, location: 100 } });

    const result = await projectController.create(ctx);

    expect(result).toEqual({
      badRequest: true,
      msg: "Ein Projekt kann nicht gleichzeitig einer Verwaltung und einem Landkreis zugeordnet werden",
    });
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("an admin still needs an Ort for a municipal project", async () => {
    const ctx = makeCtx({ role: "admin", userId: 1, data: { title: "x", municipality: 10 } });

    const result = await projectController.create(ctx);

    expect(result).toEqual({ badRequest: true, msg: "Bitte wählen Sie einen Ort aus" });
  });
});

describe("project create - robustness", () => {
  test.each([
    ["leader", LEADER],
    ["landkreis_user", DISTRICT_USER],
    ["admin", 1],
  ])("a %s request without data is a bad request, not a TypeError", async (role, userId) => {
    for (const body of [{}, { data: null }, { data: "x" }]) {
      const ctx = makeCtx({ role, userId, data: undefined });
      ctx.request.body = body;

      const result = await projectController.create(ctx);

      expect(result).toEqual({ badRequest: true, msg: "Die Anfrage enthält keine gültigen Daten." });
    }
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test("the response carries the linked owner, municipality, landkreis and Ort", async () => {
    mockSuperCreate.mockResolvedValue({ data: { id: NEW_PROJECT, attributes: { title: "x" } }, meta: {} });
    mockEntityUpdate.mockResolvedValue({
      id: NEW_PROJECT,
      owner: { id: 55, username: "owner" },
      municipality: { id: 10, title: "Viöl" },
      landkreis: null,
      location: { id: 100, title: "Ort" },
    });
    const ctx = makeCtx({
      role: "landkreis_user",
      userId: DISTRICT_USER,
      data: { title: "x", municipality: 10, ownerUser: 55, location: 100 },
    });

    const result = await projectController.create(ctx);

    expect(mockEntityUpdate.mock.calls[0][2].populate).toBeDefined();
    expect(result).toEqual({
      data: {
        id: NEW_PROJECT,
        attributes: {
          title: "x",
          owner: { data: { id: 55, attributes: { username: "owner" } } },
          municipality: { data: { id: 10, attributes: { title: "Viöl" } } },
          landkreis: { data: null },
          location: { data: { id: 100, attributes: { title: "Ort" } } },
        },
      },
      meta: {},
    });
  });

  test("if linking fails, the new project is deleted and the original error is rethrown", async () => {
    const linkError = new Error("link failed");
    mockEntityUpdate.mockRejectedValue(linkError);
    const ctx = makeCtx({ role: "leader", userId: LEADER, data: { title: "x", location: 100 } });

    await expect(projectController.create(ctx)).rejects.toBe(linkError);

    expect(mockEntityDelete).toHaveBeenCalledWith("api::project.project", NEW_PROJECT);
    expect(mockLogError).toHaveBeenCalled();
  });

  test("a failing cleanup is logged and does not mask the original error", async () => {
    const linkError = new Error("link failed");
    mockEntityUpdate.mockRejectedValue(linkError);
    mockEntityDelete.mockRejectedValue(new Error("delete failed"));
    const ctx = makeCtx({ role: "leader", userId: LEADER, data: { title: "x", location: 100 } });

    await expect(projectController.create(ctx)).rejects.toBe(linkError);

    expect(mockEntityDelete).toHaveBeenCalledWith("api::project.project", NEW_PROJECT);
    expect(mockLogError).toHaveBeenCalledTimes(2);
  });
});

describe("project update - scope and relations", () => {
  test("a non-admin cannot move a project to another municipality or landkreis", async () => {
    const ctx = makeCtx({
      role: "landkreis_user",
      userId: DISTRICT_USER,
      params: { id: 70 },
      data: { title: "x", municipality: 20, landkreis: 4 },
    });

    await projectController.update(ctx);

    expect(ctx.request.body.data).not.toHaveProperty("municipality");
    expect(ctx.request.body.data).not.toHaveProperty("landkreis");
    expect(mockSuperUpdate).toHaveBeenCalledTimes(1);
  });

  test("an admin may change municipality and landkreis", async () => {
    const ctx = makeCtx({ role: "admin", userId: 1, params: { id: 70 }, data: { municipality: 20, landkreis: 4 } });

    await projectController.update(ctx);

    expect(ctx.request.body.data).toEqual({ municipality: 20, landkreis: 4 });
  });

  test("the owner/editor filter is ANDed with the scope clause", async () => {
    const ctx = makeCtx({ role: "landkreis_user", userId: DISTRICT_USER, params: { id: 70 }, data: { title: "x" } });

    await projectController.update(ctx);

    expect(projectFindManyCalls()[0].filters).toEqual({
      id: 70,
      $or: [{ owner: { id: DISTRICT_USER } }, { editors: { id: DISTRICT_USER } }],
      $and: [
        {
          $or: [
            { municipality: { id: { $in: [10, 11] } } },
            { landkreis: { id: 3 } },
            { owner: { id: DISTRICT_USER } },
            { editors: { id: DISTRICT_USER } },
            { readers: { id: DISTRICT_USER } },
          ],
        },
      ],
    });
  });

  test("an admin's edit filter is the id only", async () => {
    const ctx = makeCtx({ role: "admin", userId: 1, params: { id: 70 }, data: { title: "x" } });

    await projectController.update(ctx);

    expect(projectFindManyCalls()[0].filters).toEqual({ id: 70 });
  });
});

describe("project archive - district leaders", () => {
  test("a district leader may archive a district-level project of their landkreis", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", userId: DISTRICT_LEADER, params: { id: 70 }, data: { archived: true } });

    const result = await projectController.update(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(projectFindManyCalls()[0].filters).toEqual({ id: 70, landkreis: { id: 3 } });
    expect(mockSuperUpdate).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ data: { id: 70 } });
  });

  test("a district leader may not archive a municipal project", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", userId: DISTRICT_LEADER, params: { id: 71 }, data: { archived: true } });

    const result = await projectController.update(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Sie sind nicht berechtigt, diese Projektidee zu archivieren." });
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });

  test("a district user may not archive at all", async () => {
    mockDbFindOne.mockResolvedValue({ archived: false });
    const ctx = makeCtx({ role: "landkreis_user", userId: DISTRICT_USER, params: { id: 70 }, data: { archived: true } });

    const result = await projectController.update(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Nur die Gemeindeleitung darf Projektideen archivieren." });
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });

  test("a district leader resending an unchanged archived value goes through the owner/editor path", async () => {
    mockDbFindOne.mockResolvedValue({ archived: false });
    const ctx = makeCtx({ role: "landkreis_leader", userId: DISTRICT_LEADER, params: { id: 70 }, data: { archived: false } });

    await projectController.update(ctx);

    expect(mockDbFindOne).toHaveBeenCalledWith("api::project.project", expect.objectContaining({ where: { id: 70 } }));
    expect(ctx.request.body.data).not.toHaveProperty("archived");
    expect(projectFindManyCalls()[0].filters).toMatchObject({
      id: 70,
      $or: [{ owner: { id: DISTRICT_LEADER } }, { editors: { id: DISTRICT_LEADER } }],
    });
  });

  test("a district leader saving a municipal project they edit with unchanged archived is a normal update", async () => {
    mockDbFindOne.mockResolvedValue({ archived: false });
    const ctx = makeCtx({
      role: "landkreis_leader",
      userId: DISTRICT_LEADER,
      params: { id: 71 },
      data: { title: "neu", archived: false },
    });

    const result = await projectController.update(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(projectFindManyCalls()[0].filters).toMatchObject({
      id: 71,
      $or: [{ owner: { id: DISTRICT_LEADER } }, { editors: { id: DISTRICT_LEADER } }],
    });
    expect(ctx.request.body.data).toEqual({ title: "neu" });
    expect(mockSuperUpdate).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ data: { id: 70 } });
  });

  test("a district leader who is not owner/editor may not edit a district project by resending archived", async () => {
    mockDbFindOne.mockResolvedValue({ archived: false });
    // The project exists in their landkreis but they are neither owner nor editor.
    mockEntityFindMany.mockImplementation(async (uid, opts) => {
      if (uid === "api::user-detail.user-detail") return [DETAILS[opts.filters.user.id]];
      if (uid === "api::project.project") return opts.filters.$or ? [] : [PROJECTS[70]];
      return [];
    });
    const ctx = makeCtx({
      role: "landkreis_leader",
      userId: DISTRICT_LEADER,
      params: { id: 70 },
      data: { title: "neu", archived: false },
    });

    const result = await projectController.update(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Sie sind nicht berechtigt, diese Projektdetails zu bearbeiten" });
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });

  test("a municipal leader resending an unchanged archived value is not an archive action", async () => {
    mockDbFindOne.mockResolvedValue({ archived: false });
    const ctx = makeCtx({ role: "leader", userId: LEADER, params: { id: 71 }, data: { title: "neu", archived: false } });

    await projectController.update(ctx);

    expect(projectFindManyCalls()[0].filters).toMatchObject({
      id: 71,
      $or: [{ owner: { id: LEADER } }, { editors: { id: LEADER } }],
    });
  });

  test("a district leader actually changing archived still goes through the archive branch", async () => {
    mockDbFindOne.mockResolvedValue({ archived: false });
    const ctx = makeCtx({ role: "landkreis_leader", userId: DISTRICT_LEADER, params: { id: 70 }, data: { archived: true } });

    await projectController.update(ctx);

    expect(projectFindManyCalls()[0].filters).toEqual({ id: 70, landkreis: { id: 3 } });
    expect(mockSuperUpdate).toHaveBeenCalledTimes(1);
  });

  test("a district leader without landkreis gets the no-scope 403", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", userId: 404, params: { id: 70 }, data: { archived: true } });

    const result = await projectController.update(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.stringContaining("Keine Gemeinde zugewiesen") });
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });
});

describe("project delete - owner and scope", () => {
  test("a non-admin's delete filter is owner AND scope", async () => {
    const ctx = makeCtx({ role: "leader", userId: LEADER, params: { id: 71 } });

    await projectController.delete(ctx);

    expect(projectFindManyCalls()[0].filters).toEqual({
      id: 71,
      owner: { id: LEADER },
      $and: [
        {
          $or: [
            { municipality: { id: { $in: [10] } } },
            { owner: { id: LEADER } },
            { editors: { id: LEADER } },
            { readers: { id: LEADER } },
          ],
        },
      ],
    });
    expect(mockSuperDelete).toHaveBeenCalledTimes(1);
  });

  test("no match means forbidden and nothing is deleted", async () => {
    const ctx = makeCtx({ role: "leader", userId: LEADER, params: { id: 12345 } });

    const result = await projectController.delete(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Sie sind nicht berechtigt, dieses Projekt zu löschen" });
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });
});

describe("duplicateProject - district roles", () => {
  const payload = (roleType, userId) => ({
    user: { id: userId, role: { type: roleType }, user_detail: { fullName: "K" } },
    project: { id: 71, title: "Idee", municipality: { id: 10 }, owner: { id: 1 }, categories: [] },
  });

  test.each([
    ["landkreis_user", DISTRICT_USER],
    ["landkreis_leader", DISTRICT_LEADER],
  ])("a %s's copy becomes a district-level project of their landkreis", async (roleType, userId) => {
    await projectController.duplicateProject({ badRequest: jest.fn() }, payload(roleType, userId));

    const data = mockEntityCreate.mock.calls[0][1].data;
    expect(data.landkreis).toBe(3);
    expect(data.municipality).toBeNull();
    expect(data.owner).toBe(userId);
  });
});
