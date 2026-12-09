"use strict";

const mockFindMany = jest.fn();
const mockFindOne = jest.fn();
const mockCreate = jest.fn();
const mockDelete = jest.fn();
const mockUpdate = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) =>
      cfgFn({
        strapi: {
          entityService: {
            findMany: mockFindMany,
            findOne: mockFindOne,
            create: mockCreate,
            delete: mockDelete,
            update: mockUpdate,
          },
        },
      }),
  },
}));

const strapiMock = {
  entityService: {
    findMany: mockFindMany,
    findOne: mockFindOne,
    create: mockCreate,
    delete: mockDelete,
    update: mockUpdate,
  },
};

const controller = require("../../../../src/api/prioritized-project/controllers/prioritized-project.js");

function makeCtx({ userId = 1, role = "leader", query = {}, params = {}, body = {} } = {}) {
  return {
    state: { user: { id: userId, role: { type: role } } },
    query,
    params,
    request: { body, headers: {} },
    forbidden: jest.fn((msg) => ({ forbidden: true, msg })),
    badRequest: jest.fn((msg) => ({ badRequest: true, msg })),
  };
}

beforeEach(() => {
  mockFindMany.mockReset();
  mockFindOne.mockReset();
  mockCreate.mockReset();
  mockDelete.mockReset();
  mockUpdate.mockReset();
});

describe("prioritized-project controller - find()", () => {
  test("admin without ?municipality is a bad request", async () => {
    const ctx = makeCtx({ role: "admin" });
    const result = await controller.find(ctx);
    expect(ctx.badRequest).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ badRequest: true, msg: expect.any(String) });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  test("admin with ?municipality queries that municipality", async () => {
    const ctx = makeCtx({ role: "admin", query: { municipality: "7" } });
    mockFindMany.mockResolvedValueOnce([{ id: 1 }]);

    const result = await controller.find(ctx);

    expect(mockFindMany).toHaveBeenCalledTimes(1);
    const [uid, options] = mockFindMany.mock.calls[0];
    expect(uid).toBe("api::prioritized-project.prioritized-project");
    expect(options.filters).toEqual({ municipality: { id: { $in: ["7"] } } });
    expect(result).toEqual([{ id: 1 }]);
  });

  test("leader without an assigned municipality is forbidden", async () => {
    const ctx = makeCtx({ role: "leader" });
    mockFindMany.mockResolvedValueOnce([]); // user-detail lookup -> no rows

    const result = await controller.find(ctx);

    expect(ctx.forbidden).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
  });

  test("leader is scoped to their own municipality automatically", async () => {
    const ctx = makeCtx({ role: "leader", query: { municipality: "99" } }); // param must be ignored
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }]) // user-detail lookup
      .mockResolvedValueOnce([{ id: 1 }]); // prioritized-project lookup

    await controller.find(ctx);

    const [, options] = mockFindMany.mock.calls[1];
    expect(options.filters).toEqual({ municipality: { id: { $in: [10] } } });
  });
});

describe("prioritized-project controller - create()", () => {
  test("non-leader is forbidden", async () => {
    const ctx = makeCtx({ role: "authenticated" });
    const result = await controller.create(ctx);
    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  test("missing projectId is a bad request", async () => {
    const ctx = makeCtx({ role: "leader", body: { data: {} } });
    mockFindMany.mockResolvedValueOnce([{ municipality: { id: 10 } }]); // user-detail lookup

    const result = await controller.create(ctx);

    expect(result).toEqual({ badRequest: true, msg: expect.any(String) });
  });

  test.each([
    ["an operator object", { $gt: 0 }],
    ["a connect list", { connect: [{ id: 99 }] }],
    ["an id array", [5, 99]],
  ])("project given as %s is a bad request and never queried", async (_label, project) => {
    const ctx = makeCtx({ role: "leader", body: { data: { project } } });
    mockFindMany.mockResolvedValueOnce([{ municipality: { id: 10 } }]); // user-detail lookup

    const result = await controller.create(ctx);

    expect(result).toEqual({ badRequest: true, msg: expect.any(String) });
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("a numeric-string or { id } project is linked as the checked number", async () => {
    for (const project of ["5", { id: 5 }]) {
      mockFindMany.mockReset();
      mockCreate.mockReset();
      const ctx = makeCtx({ role: "leader", body: { data: { project } } });
      mockFindMany
        .mockResolvedValueOnce([{ municipality: { id: 10 } }])
        .mockResolvedValueOnce([{ id: 5 }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      mockCreate.mockResolvedValueOnce({ id: 1 });

      await controller.create(ctx);

      expect(mockFindMany.mock.calls[1][1].filters).toEqual({ id: 5, municipality: { id: 10 } });
      expect(mockCreate.mock.calls[0][1].data.project).toBe(5);
    }
  });

  test("project outside the leader's municipality is forbidden", async () => {
    const ctx = makeCtx({ role: "leader", body: { data: { project: 5 } } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }]) // user-detail
      .mockResolvedValueOnce([]); // project lookup scoped to municipality 10 -> not found

    const result = await controller.create(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("already-prioritized project is a bad request", async () => {
    const ctx = makeCtx({ role: "leader", body: { data: { project: 5 } } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }]) // user-detail
      .mockResolvedValueOnce([{ id: 5 }]) // project belongs to municipality
      .mockResolvedValueOnce([{ id: 1 }]); // existing prioritized-project row

    const result = await controller.create(ctx);

    expect(result).toEqual({ badRequest: true, msg: expect.any(String) });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("first pin for a municipality gets position 0", async () => {
    const ctx = makeCtx({ role: "leader", body: { data: { project: 5 } } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }])
      .mockResolvedValueOnce([{ id: 5 }])
      .mockResolvedValueOnce([]) // no existing entry
      .mockResolvedValueOnce([]); // no current entries -> position 0
    mockCreate.mockResolvedValueOnce({ id: 1, position: 0 });

    await controller.create(ctx);

    const [, options] = mockCreate.mock.calls[0];
    expect(options.data).toEqual({
      project: 5,
      municipality: 10,
      prioritizedBy: 1,
      position: 0,
    });
  });

  test("subsequent pin gets max(position) + 1", async () => {
    const ctx = makeCtx({ role: "leader", body: { data: { project: 5 } } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }])
      .mockResolvedValueOnce([{ id: 5 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ position: 0 }, { position: 1 }]);
    mockCreate.mockResolvedValueOnce({ id: 3, position: 2 });

    await controller.create(ctx);

    const [, options] = mockCreate.mock.calls[0];
    expect(options.data.position).toBe(2);
  });
});

describe("prioritized-project controller - delete()", () => {
  test("non-leader is forbidden", async () => {
    const ctx = makeCtx({ role: "admin", params: { id: 1 } });
    const result = await controller.delete(ctx);
    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test("row belonging to another municipality is forbidden", async () => {
    const ctx = makeCtx({ role: "leader", params: { id: 1 } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }]) // user-detail
      .mockResolvedValueOnce([]); // row not found scoped to municipality 10

    const result = await controller.delete(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test("own-municipality row is deleted", async () => {
    const ctx = makeCtx({ role: "leader", params: { id: 1 } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }])
      .mockResolvedValueOnce([{ id: 1 }]);
    mockDelete.mockResolvedValueOnce({ id: 1 });

    const result = await controller.delete(ctx);

    expect(mockDelete).toHaveBeenCalledWith(
      "api::prioritized-project.prioritized-project",
      1
    );
    expect(result).toEqual({ id: 1 });
  });
});

describe("prioritized-project controller - reorder()", () => {
  test("non-leader is forbidden", async () => {
    const ctx = makeCtx({ role: "admin", body: { order: [1, 2] } });
    const result = await controller.reorder(ctx);
    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
  });

  test("missing order is a bad request", async () => {
    const ctx = makeCtx({ role: "leader", body: {} });
    mockFindMany.mockResolvedValueOnce([{ municipality: { id: 10 } }]); // user-detail

    const result = await controller.reorder(ctx);

    expect(result).toEqual({ badRequest: true, msg: expect.any(String) });
  });

  test("order containing a row from another municipality is forbidden", async () => {
    const ctx = makeCtx({ role: "leader", body: { order: [1, 2] } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }]) // user-detail
      .mockResolvedValueOnce([{ id: 1 }]); // only 1 of the 2 ids belongs to this municipality

    const result = await controller.reorder(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
  });

  test("valid order writes sequential positions", async () => {
    const ctx = makeCtx({ role: "leader", body: { order: [3, 1, 2] } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }])
      .mockResolvedValueOnce([{ id: 3 }, { id: 1 }, { id: 2 }]);
    mockUpdate.mockResolvedValue({});

    const result = await controller.reorder(ctx);

    expect(mockUpdate).toHaveBeenNthCalledWith(
      1, "api::prioritized-project.prioritized-project", 3, { data: { position: 0 } }
    );
    expect(mockUpdate).toHaveBeenNthCalledWith(
      2, "api::prioritized-project.prioritized-project", 1, { data: { position: 1 } }
    );
    expect(mockUpdate).toHaveBeenNthCalledWith(
      3, "api::prioritized-project.prioritized-project", 2, { data: { position: 2 } }
    );
    expect(result).toEqual({ success: true });
  });
});

const PP = "api::prioritized-project.prioritized-project";

// user-detail row of a district user, as loaded by the controller
const districtDetail = (landkreisId = 3) => [{ landkreis: { id: landkreisId } }];

// resolveScope({ landkreisId }) reads the landkreis with its municipalities
const landkreisRow = (municipalityIds = [10, 11]) => ({
  id: 3,
  federalStates: [],
  municipalities: municipalityIds.map((id) => ({ id, locations: [] })),
});

describe("prioritized-project controller - admin", () => {
  test("admin with ?landkreis queries that district's list", async () => {
    const ctx = makeCtx({ role: "admin", query: { landkreis: "3" } });
    mockFindMany.mockResolvedValueOnce([{ id: 1 }]);

    await controller.find(ctx);

    expect(mockFindMany.mock.calls[0][1].filters).toEqual({ landkreis: { id: { $in: ["3"] } } });
  });

  test("admin has no write path: create, delete and reorder stay forbidden", async () => {
    const create = makeCtx({ role: "admin", body: { data: { project: 5 } } });
    const del = makeCtx({ role: "admin", params: { id: 1 } });
    const reorder = makeCtx({ role: "admin", body: { order: [1] } });

    await controller.create(create);
    await controller.delete(del);
    await controller.reorder(reorder);

    expect(create.forbidden).toHaveBeenCalledTimes(1);
    expect(del.forbidden).toHaveBeenCalledTimes(1);
    expect(reorder.forbidden).toHaveBeenCalledTimes(1);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe("prioritized-project controller - municipal roles ignore list params", () => {
  test("a leader's ?landkreis is ignored and their own municipality is listed", async () => {
    const ctx = makeCtx({ role: "leader", query: { landkreis: "3" } });
    mockFindMany.mockResolvedValueOnce([{ municipality: { id: 10 } }]).mockResolvedValueOnce([]);

    await controller.find(ctx);

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ municipality: { id: { $in: [10] } } });
  });

  test("a leader's create filters the project and the row by their municipality", async () => {
    const ctx = makeCtx({ role: "leader", body: { data: { project: 5 } } });
    mockFindMany
      .mockResolvedValueOnce([{ municipality: { id: 10 } }])
      .mockResolvedValueOnce([{ id: 5 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mockCreate.mockResolvedValueOnce({ id: 1 });

    await controller.create(ctx);

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ id: 5, municipality: { id: 10 } });
    expect(mockFindMany.mock.calls[3][1].filters).toEqual({ municipality: { id: 10 } });
  });
});

describe("prioritized-project controller - district find()", () => {
  test("district user lists the district's priority list", async () => {
    const ctx = makeCtx({ role: "landkreis_user" });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([{ id: 1 }]);

    const result = await controller.find(ctx);

    expect(mockFindMany.mock.calls[1][0]).toBe(PP);
    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ landkreis: { id: { $in: [3] } } });
    expect(result).toEqual([{ id: 1 }]);
  });

  test("district leader lists the district's priority list by default", async () => {
    const ctx = makeCtx({ role: "landkreis_leader" });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([]);

    await controller.find(ctx);

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ landkreis: { id: { $in: [3] } } });
  });

  test("the project populate carries the landkreis so district-level rows have a title", async () => {
    const ctx = makeCtx({ role: "landkreis_leader" });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([]);

    await controller.find(ctx);

    expect(mockFindMany.mock.calls[1][1].populate.project.populate.landkreis).toEqual({
      fields: ["id", "title"],
    });
  });

  test("district leader reads a linked municipality's list with ?municipality", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", query: { municipality: "10" } });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([{ id: 1 }]);
    mockFindOne.mockResolvedValueOnce(landkreisRow([10, 11]));

    await controller.find(ctx);

    expect(mockFindOne).toHaveBeenCalledWith(
      "api::landkreis.landkreis",
      3,
      expect.any(Object)
    );
    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ municipality: { id: { $in: [10] } } });
  });

  test("district user may also read a linked municipality's list", async () => {
    const ctx = makeCtx({ role: "landkreis_user", query: { municipality: "11" } });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([]);
    mockFindOne.mockResolvedValueOnce(landkreisRow([10, 11]));

    await controller.find(ctx);

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ municipality: { id: { $in: [11] } } });
  });

  test("?municipality outside the district is forbidden", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", query: { municipality: "99" } });
    mockFindMany.mockResolvedValueOnce(districtDetail(3));
    mockFindOne.mockResolvedValueOnce(landkreisRow([10, 11]));

    const result = await controller.find(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Diese Verwaltung gehört nicht zu Ihrem Landkreis" });
    expect(mockFindMany).toHaveBeenCalledTimes(1);
  });

  test("a district role without a landkreis is forbidden", async () => {
    const ctx = makeCtx({ role: "landkreis_user" });
    mockFindMany.mockResolvedValueOnce([{}]);

    const result = await controller.find(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Ihrem Konto ist kein Landkreis zugewiesen" });
  });
});

describe("prioritized-project controller - district create()", () => {
  test("district leader prioritizes a project of their district", async () => {
    const ctx = makeCtx({ userId: 7, role: "landkreis_leader", body: { data: { project: 5 } } });
    mockFindMany
      .mockResolvedValueOnce(districtDetail(3)) // user-detail
      .mockResolvedValueOnce([{ id: 5 }]) // project of landkreis 3
      .mockResolvedValueOnce([]) // not yet prioritized
      .mockResolvedValueOnce([{ position: 0 }, { position: 4 }]); // current entries
    mockCreate.mockResolvedValueOnce({ id: 9 });

    await controller.create(ctx);

    expect(mockFindMany.mock.calls[1][0]).toBe("api::project.project");
    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ id: 5, landkreis: { id: 3 } });
    expect(mockFindMany.mock.calls[2][1].filters).toEqual({
      project: { id: 5 },
      landkreis: { id: 3 },
    });
    expect(mockFindMany.mock.calls[3][1].filters).toEqual({ landkreis: { id: 3 } });
    expect(mockCreate).toHaveBeenCalledWith(PP, {
      data: { project: 5, landkreis: 3, prioritizedBy: 7, position: 5 },
    });
  });

  test("a project that is not a district-level project of theirs is forbidden", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", body: { data: { project: 5 } } });
    mockFindMany
      .mockResolvedValueOnce(districtDetail(3))
      .mockResolvedValueOnce([]); // a municipal project has no landkreis

    const result = await controller.create(ctx);

    expect(result).toEqual({
      forbidden: true,
      msg: "Diese Projektidee gehört nicht zu Ihrem Landkreis.",
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("already-prioritized district project is a bad request", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", body: { data: { project: 5 } } });
    mockFindMany
      .mockResolvedValueOnce(districtDetail(3))
      .mockResolvedValueOnce([{ id: 5 }])
      .mockResolvedValueOnce([{ id: 1 }]);

    const result = await controller.create(ctx);

    expect(result).toEqual({ badRequest: true, msg: expect.any(String) });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("district user cannot prioritize", async () => {
    const ctx = makeCtx({ role: "landkreis_user", body: { data: { project: 5 } } });

    const result = await controller.create(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("district leader cannot write while a municipality is selected", async () => {
    const ctx = makeCtx({
      role: "landkreis_leader",
      query: { municipality: "10" },
      body: { data: { project: 5 } },
    });
    mockFindMany.mockResolvedValueOnce(districtDetail(3));

    const result = await controller.create(ctx);

    expect(result).toEqual({
      forbidden: true,
      msg: "Die Priorisierung einer Verwaltung kann nur von deren Koordinator*in geändert werden.",
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("a district leader without a landkreis is forbidden", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", body: { data: { project: 5 } } });
    mockFindMany.mockResolvedValueOnce([{}]);

    const result = await controller.create(ctx);

    expect(result).toEqual({ forbidden: true, msg: "Ihrem Konto ist kein Landkreis zugewiesen" });
  });
});

describe("prioritized-project controller - district delete() and reorder()", () => {
  test("district leader deletes a row of the district list", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", params: { id: 1 } });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([{ id: 1 }]);
    mockDelete.mockResolvedValueOnce({ id: 1 });

    await controller.delete(ctx);

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ id: 1, landkreis: { id: 3 } });
    expect(mockDelete).toHaveBeenCalledWith(PP, 1);
  });

  test("district leader cannot delete a row of another list", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", params: { id: 1 } });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([]);

    const result = await controller.delete(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test("district user cannot delete or reorder", async () => {
    const del = makeCtx({ role: "landkreis_user", params: { id: 1 } });
    const reorder = makeCtx({ role: "landkreis_user", body: { order: [1] } });

    await controller.delete(del);
    await controller.reorder(reorder);

    expect(del.forbidden).toHaveBeenCalledTimes(1);
    expect(reorder.forbidden).toHaveBeenCalledTimes(1);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test("district leader reorders the district list", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", body: { order: [2, 1] } });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([{ id: 2 }, { id: 1 }]);
    mockUpdate.mockResolvedValue({});

    const result = await controller.reorder(ctx);

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({
      landkreis: { id: 3 },
      id: { $in: [2, 1] },
    });
    expect(mockUpdate).toHaveBeenNthCalledWith(1, PP, 2, { data: { position: 0 } });
    expect(mockUpdate).toHaveBeenNthCalledWith(2, PP, 1, { data: { position: 1 } });
    expect(result).toEqual({ success: true });
  });

  test("district leader cannot reorder rows of another list", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", body: { order: [2, 1] } });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([{ id: 2 }]);

    const result = await controller.reorder(ctx);

    expect(result).toEqual({ forbidden: true, msg: expect.any(String) });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test("district leader cannot delete while a municipality is selected", async () => {
    const ctx = makeCtx({ role: "landkreis_leader", params: { id: 1 }, query: { municipality: "10" } });
    mockFindMany.mockResolvedValueOnce(districtDetail(3));

    const result = await controller.delete(ctx);

    expect(result.forbidden).toBe(true);
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

describe("prioritized-project controller - transitional and other roles", () => {
  test("an old landkreis-only authenticated user reads the district list but cannot write", async () => {
    const find = makeCtx({ role: "authenticated" });
    mockFindMany.mockResolvedValueOnce(districtDetail(3)).mockResolvedValueOnce([]);

    await controller.find(find);

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ landkreis: { id: { $in: [3] } } });

    const create = makeCtx({ role: "authenticated", body: { data: { project: 5 } } });
    await controller.create(create);
    expect(create.forbidden).toHaveBeenCalledTimes(1);
  });

  test("a guest reads the list of the municipality of their location", async () => {
    const ctx = makeCtx({ role: "guest" });
    mockFindMany
      .mockResolvedValueOnce([{ assignedLocation: { id: 4 }, user: { role: { type: "guest" } } }])
      .mockResolvedValueOnce([]);
    mockFindOne.mockResolvedValueOnce({ id: 4, municipality: { id: 10, landkreise: [] } });

    await controller.find(ctx);

    expect(mockFindMany.mock.calls[1][1].filters).toEqual({ municipality: { id: { $in: [10] } } });
  });

  test("a guest cannot write", async () => {
    const ctx = makeCtx({ role: "guest", body: { data: { project: 5 } } });

    await controller.create(ctx);

    expect(ctx.forbidden).toHaveBeenCalledTimes(1);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  test("an unrecognised role type is forbidden to read and write", async () => {
    const find = makeCtx({ role: "something_else" });
    const create = makeCtx({ role: "something_else", body: { data: { project: 5 } } });

    const result = await controller.find(find);
    await controller.create(create);

    expect(result).toEqual({
      forbidden: true,
      msg: "Sie sind nicht berechtigt, die Priorisierung anzuzeigen. Keine Gemeinde zugewiesen.",
    });
    expect(create.forbidden).toHaveBeenCalledTimes(1);
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

describe("prioritized-project controller - district reorder() with a municipality selected", () => {
  test("district leader cannot reorder while ?municipality is set", async () => {
    const ctx = makeCtx({
      role: "landkreis_leader",
      query: { municipality: "10" },
      body: { order: [2, 1] },
    });
    mockFindMany.mockResolvedValueOnce(districtDetail(3));

    const result = await controller.reorder(ctx);

    expect(result).toEqual({
      forbidden: true,
      msg: "Die Priorisierung einer Verwaltung kann nur von deren Koordinator*in geändert werden.",
    });
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
