"use strict";

const mockLoadOwnAnchor = jest.fn();
const mockResolveUserScope = jest.fn();
const mockResolveScope = jest.fn();

jest.mock("../../src/utils/project-create-target", () => ({
  loadOwnAnchor: (...args) => mockLoadOwnAnchor(...args),
}));

jest.mock("../../src/utils/scope-resolver", () => ({
  resolveUserScope: (...args) => mockResolveUserScope(...args),
  resolveScope: (...args) => mockResolveScope(...args),
}));

const { levelFilterClause, parseIds, prioritizedListFilter } = require("../../src/utils/dashboard-filters");

const strapi = {};
const as = (type) => ({ id: 1, role: { type } });

const municipalityClause = (ids) => ({ municipality: { id: { $in: ids } } });
const districtClause = (id) => ({
  $and: [{ landkreis: { id } }, { municipality: { id: { $null: true } } }],
});
const landkreisClause = (id) => ({
  $or: [{ landkreis: { id } }, { municipality: { landkreise: { id } } }],
});

beforeEach(() => {
  mockLoadOwnAnchor.mockReset();
  mockLoadOwnAnchor.mockResolvedValue({ municipalityId: null, landkreisId: 3 });
  mockResolveUserScope.mockReset();
  mockResolveScope.mockReset();
});

describe("parseIds", () => {
  test("keeps positive integers and drops the rest", () => {
    expect(parseIds("12, 13,abc,0,-1,1.5")).toEqual([12, 13]);
    expect(parseIds(7)).toEqual([7]);
    expect(parseIds(undefined)).toEqual([]);
  });
});

describe("levelFilterClause", () => {
  const all = { municipality: "12", districtLevel: "3", landkreis: "7" };

  test.each(["leader", "authenticated", "guest"])("%s gets no clause", async (type) => {
    expect(await levelFilterClause(strapi, as(type), all)).toBeNull();
    expect(mockLoadOwnAnchor).not.toHaveBeenCalled();
  });

  test("district user, municipality ids", async () => {
    expect(await levelFilterClause(strapi, as("landkreis_user"), { municipality: "12,13" })).toEqual(
      municipalityClause([12, 13])
    );
  });

  test("district user, districtLevel uses own Landkreis", async () => {
    expect(await levelFilterClause(strapi, as("landkreis_user"), { districtLevel: "99" })).toEqual(districtClause(3));
  });

  test("district user without own Landkreis gets no district part", async () => {
    mockLoadOwnAnchor.mockResolvedValue({ municipalityId: null, landkreisId: null });
    expect(await levelFilterClause(strapi, as("landkreis_leader"), { districtLevel: "3" })).toBeNull();
  });

  test("district user, both entries are OR-ed", async () => {
    expect(
      await levelFilterClause(strapi, as("landkreis_leader"), { municipality: "12", districtLevel: "3" })
    ).toEqual({ $or: [municipalityClause([12]), districtClause(3)] });
  });

  test("district user, landkreis param ignored", async () => {
    expect(await levelFilterClause(strapi, as("landkreis_user"), { landkreis: "7" })).toBeNull();
  });

  test("admin, municipality ids", async () => {
    expect(await levelFilterClause(strapi, as("admin"), { municipality: "12" })).toEqual(municipalityClause([12]));
  });

  test("admin, landkreis only", async () => {
    expect(await levelFilterClause(strapi, as("admin"), { landkreis: "7" })).toEqual(landkreisClause(7));
  });

  test("admin, landkreis and districtLevel", async () => {
    expect(await levelFilterClause(strapi, as("admin"), { landkreis: "7", districtLevel: "7" })).toEqual({
      $and: [landkreisClause(7), districtClause(7)],
    });
  });

  test("invalid ids are dropped", async () => {
    expect(await levelFilterClause(strapi, as("landkreis_user"), { municipality: "abc,0,-1" })).toBeNull();
  });

  test("no params, no clause", async () => {
    expect(await levelFilterClause(strapi, as("admin"), {})).toBeNull();
    expect(await levelFilterClause(strapi, as("landkreis_user"), undefined)).toBeNull();
  });
});

describe("prioritizedListFilter", () => {
  const NO_LIST = { id: { $null: true } };

  test("missing prioritizedIn keeps today's lookup", async () => {
    expect(await prioritizedListFilter(strapi, as("admin"), undefined)).toBeNull();
    expect(await prioritizedListFilter(strapi, as("landkreis_user"), undefined)).toBeNull();
  });

  test.each(["leader", "authenticated", "guest"])("%s ignores prioritizedIn", async (type) => {
    expect(await prioritizedListFilter(strapi, as(type), "municipality:12")).toBeNull();
    expect(await prioritizedListFilter(strapi, as(type), "")).toBeNull();
  });

  test("empty prioritizedIn matches no list", async () => {
    expect(await prioritizedListFilter(strapi, as("admin"), "")).toEqual(NO_LIST);
    expect(await prioritizedListFilter(strapi, as("landkreis_leader"), "")).toEqual(NO_LIST);
  });

  test("admin targets", async () => {
    expect(await prioritizedListFilter(strapi, as("admin"), "landkreis:3,municipality:12")).toEqual({
      $or: [{ landkreis: { id: 3 } }, { municipality: { id: 12 } }],
    });
  });

  test("unparsable targets are dropped; none left matches no list", async () => {
    expect(await prioritizedListFilter(strapi, as("admin"), "foo:1,municipality:x,landkreis:")).toEqual(NO_LIST);
  });

  test("district user keeps only own lists", async () => {
    mockResolveScope.mockResolvedValue({ municipalityIds: [12], landkreisIds: [3] });
    expect(
      await prioritizedListFilter(
        strapi,
        as("landkreis_user"),
        "landkreis:3,landkreis:9,municipality:12,municipality:50"
      )
    ).toEqual({ $or: [{ landkreis: { id: 3 } }, { municipality: { id: 12 } }] });
  });

  test("a district user's stray municipality anchor does not change their lists", async () => {
    mockLoadOwnAnchor.mockResolvedValue({ municipalityId: 99, landkreisId: 3 });
    mockResolveUserScope.mockResolvedValue({ municipalityIds: [99], landkreisIds: [3] });
    mockResolveScope.mockImplementation(async (s, { landkreisId }) =>
      landkreisId === 3 ? { municipalityIds: [12], landkreisIds: [3] } : null
    );

    expect(await prioritizedListFilter(strapi, as("landkreis_user"), "municipality:12,municipality:99")).toEqual({
      $or: [{ municipality: { id: 12 } }],
    });
  });
});
