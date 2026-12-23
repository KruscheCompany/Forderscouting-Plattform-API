"use strict";

const mockFindMany = jest.fn();
const mockFindOne = jest.fn();
const mockSuperCreate = jest.fn();
const mockSuperUpdate = jest.fn();
const mockSuperDelete = jest.fn();
const mockDetailCount = jest.fn();
const mockResolveUserScope = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) =>
      Object.setPrototypeOf(
        cfgFn({
          strapi: {
            entityService: { findMany: mockFindMany, findOne: mockFindOne },
            db: { query: () => ({ count: mockDetailCount }) },
          },
        }),
        { create: mockSuperCreate, update: mockSuperUpdate, delete: mockSuperDelete }
      ),
  },
}));

jest.mock("../../../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../../../src/utils/scope-resolver"),
  resolveUserScope: (...args) => mockResolveUserScope(...args),
}));

const controller = require("../../../../src/api/location/controllers/location.js");

const LOCATIONS = [
  { id: 1000, title: "Ort A", municipality: { id: 100, title: "Husum" } },
  { id: 2000, title: "Ort B", municipality: { id: 200, title: "Kiel" } },
  { id: 3000, title: "Ort C", municipality: { id: 300, title: "Mitte" } },
  { id: 5000, title: "Ort ohne Verwaltung", municipality: null },
];

function makeCtx({ role = "authenticated", query = {} } = {}) {
  return {
    state: { user: { id: 1, role: { type: role } } },
    query,
    request: { headers: {} },
    forbidden: jest.fn((message) => ({ forbidden: message })),
  };
}

beforeEach(() => {
  mockFindMany.mockReset();
  mockResolveUserScope.mockReset();
  mockFindMany.mockImplementation(async (uid, opts = {}) => {
    const allowedIds = opts.filters?.id?.$in;
    const municipalityIds = opts.filters?.municipality?.id?.$in?.map(Number);
    return LOCATIONS
      .filter((l) => !allowedIds || allowedIds.includes(l.id))
      .filter((l) => !municipalityIds || municipalityIds.includes(l.municipality?.id));
  });
});

describe("location controller - findByMunicipality()", () => {
  test("findByMunicipality returns locations in derived scope", async () => {
    mockResolveUserScope.mockResolvedValue({
      federalStateIds: [1, 2],
      landkreisIds: [10],
      municipalityIds: [100, 300],
      locationIds: [1000, 3000],
    });

    const result = await controller.findByMunicipality(makeCtx());

    expect(result.map((l) => l.id)).toEqual([1000, 3000]);
  });

  test("findByMunicipality narrows a district user's scope to the requested municipality", async () => {
    mockResolveUserScope.mockResolvedValue({
      landkreisIds: [10],
      municipalityIds: [100, 300],
      locationIds: [1000, 3000],
    });

    const result = await controller.findByMunicipality(makeCtx({ query: { municipalityId: "300" } }));

    expect(result.map((l) => l.id)).toEqual([3000]);
  });

  test("findByMunicipality never widens a non-admin's scope through municipalityId", async () => {
    mockResolveUserScope.mockResolvedValue({
      municipalityIds: [100],
      locationIds: [1000],
    });

    const result = await controller.findByMunicipality(makeCtx({ query: { municipalityId: "100,200" } }));

    expect(result.map((l) => l.id)).toEqual([1000]);
  });

  test.each(["authenticated", "admin"])("findByMunicipality accepts a repeated municipalityId (%s)", async (role) => {
    mockResolveUserScope.mockResolvedValue({ municipalityIds: [100, 300], locationIds: [1000, 3000] });

    const result = await controller.findByMunicipality(makeCtx({ role, query: { municipalityId: ["100", "300"] } }));

    expect(result.map((l) => l.id)).toEqual([1000, 3000]);
  });

  test("findByMunicipality forbids a non-admin without a scope", async () => {
    mockResolveUserScope.mockResolvedValue(null);
    const ctx = makeCtx();

    await controller.findByMunicipality(ctx);

    expect(ctx.forbidden).toHaveBeenCalled();
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  test("findByMunicipality lets an admin filter by municipality without resolving a scope", async () => {
    await controller.findByMunicipality(makeCtx({ role: "admin", query: { municipalityId: "100,300" } }));

    expect(mockFindMany).toHaveBeenCalledWith(
      "api::location.location",
      expect.objectContaining({ filters: { municipality: { id: { $in: [100, 300] } } } })
    );
  });
});

describe("location controller - find()", () => {
  test("find only populates the municipality", async () => {
    await controller.find(makeCtx());

    expect(mockFindMany).toHaveBeenCalledWith("api::location.location", { populate: ["municipality"] });
  });
});

describe("location controller - findGroupedByMunicipality()", () => {
  test("findGroupedByMunicipality skips locations without municipality", async () => {
    const result = await controller.findGroupedByMunicipality(makeCtx());

    expect(result).toEqual({ Husum: ["Ort A"], Kiel: ["Ort B"], Mitte: ["Ort C"] });
  });
});

describe("location controller - create() and update()", () => {
  const MESSAGE = "Bitte wählen Sie eine Verwaltung aus";

  function makeSaveCtx(data) {
    return {
      ...makeCtx({ role: "admin" }),
      params: { id: 1000 },
      request: { headers: {}, body: { data } },
      badRequest: jest.fn((message) => ({ badRequest: message })),
    };
  }

  beforeEach(() => {
    mockFindOne.mockReset();
    mockFindOne.mockImplementation(async (uid, id) => (id === 100 ? { id } : null));
    mockSuperCreate.mockReset().mockResolvedValue("created");
    mockSuperUpdate.mockReset().mockResolvedValue("updated");
  });

  const UNUSABLE = [
    ["null", null],
    ["an empty string", ""],
    ["an empty object", {}],
    ["an emptied relation", { set: [] }],
    ["a disconnect", { disconnect: [100] }],
    ["an unknown municipality", 999],
  ];

  test.each([["a missing municipality", undefined], ...UNUSABLE])("create rejects %s", async (_label, municipality) => {
    const ctx = makeSaveCtx({ title: "Ort", municipality });
    expect(await controller.create(ctx)).toEqual({ badRequest: MESSAGE });
    expect(mockSuperCreate).not.toHaveBeenCalled();
  });

  test.each(UNUSABLE)("update rejects %s", async (_label, municipality) => {
    const ctx = makeSaveCtx({ title: "Ort", municipality });
    expect(await controller.update(ctx)).toEqual({ badRequest: MESSAGE });
    expect(mockSuperUpdate).not.toHaveBeenCalled();
  });

  test.each([["an id", 100], ["a numeric string", "100"], ["an { id } object", { id: 100 }]])(
    "create and update accept %s",
    async (_label, municipality) => {
      const createCtx = makeSaveCtx({ title: "Ort", municipality });
      expect(await controller.create(createCtx)).toBe("created");
      expect(createCtx.request.body.data).toEqual({ title: "Ort", municipality: 100 });

      const updateCtx = makeSaveCtx({ title: "Ort", municipality });
      expect(await controller.update(updateCtx)).toBe("updated");
      expect(updateCtx.request.body.data).toEqual({ title: "Ort", municipality: 100 });
    }
  );

  test("update without a municipality keeps the stored one", async () => {
    const ctx = makeSaveCtx({ title: "Neuer Titel" });
    expect(await controller.update(ctx)).toBe("updated");
    expect(ctx.request.body.data).toEqual({ title: "Neuer Titel" });
  });
});

describe("location controller - delete()", () => {
  const de = require("../../../../de.json");
  const makeDeleteCtx = () => ({ ...makeCtx({ role: "admin" }), params: { id: "1000" } });

  beforeEach(() => {
    mockDetailCount.mockReset();
    mockSuperDelete.mockReset().mockResolvedValue("deleted");
  });

  test("refuses while guests are assigned", async () => {
    mockDetailCount.mockResolvedValue(2);
    expect(await controller.delete(makeDeleteCtx())).toEqual({ forbidden: de.locationDeleteHasGuests });
    expect(de.locationDeleteHasGuests).toEqual(expect.any(String));
    expect(mockSuperDelete).not.toHaveBeenCalled();
  });

  // Only the user can change a non-guest's Ort, so it must not block an admin.
  test("counts guests of this Ort only, and deletes when there are none", async () => {
    mockDetailCount.mockResolvedValue(0);
    expect(await controller.delete(makeDeleteCtx())).toBe("deleted");
    expect(mockDetailCount).toHaveBeenCalledWith({
      where: { assignedLocation: { id: "1000" }, user: { role: { type: "guest" } } },
    });
  });
});
