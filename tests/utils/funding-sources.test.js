"use strict";

const {
  FIXED_SOURCES,
  slugifyStateTitle,
  syncStateSource,
  findStateSourceIds,
  deleteSources,
  seedFundingSources,
} = require("../../src/utils/funding-sources");

const SOURCE_UID = "api::funding-source.funding-source";

describe("slugifyStateTitle", () => {
  test.each([
    ["Baden-Württemberg", "baden-wuerttemberg"],
    ["Thüringen", "thueringen"],
    ["Nordrhein-Westfalen", "nordrhein-westfalen"],
    ["  Sachsen Anhalt ", "sachsen-anhalt"],
    ["Rheinland-Pfalz", "rheinland-pfalz"],
  ])("%s -> %s", (title, key) => {
    expect(slugifyStateTitle(title)).toBe(key);
  });
});

let nextId;
const makeStrapi = ({ sources = [], states = [] } = {}) => {
  nextId = 100;
  const create = jest.fn(async () => ({ id: nextId++ }));
  const update = jest.fn().mockResolvedValue({});
  const del = jest.fn().mockResolvedValue({});
  const findMany = jest.fn(async (uid) => (uid === SOURCE_UID ? sources : states));
  const warn = jest.fn();
  return {
    strapi: { entityService: { findMany, create, update, delete: del }, log: { warn } },
    create,
    update,
    del,
    findMany,
    warn,
  };
};

const fixedRows = () =>
  FIXED_SOURCES.map((source, index) => ({ id: index + 1, ...source, federalState: null }));

describe("seedFundingSources", () => {
  test("creates the fixed sources and one linked source per federal state on an empty database", async () => {
    const { strapi, create } = makeStrapi({
      states: [{ id: 1, title: "Berlin" }, { id: 2, title: "Thüringen" }],
    });

    const result = await seedFundingSources(strapi);

    expect(result).toEqual({ created: 6, updated: 0, linked: 0 });
    expect(create.mock.calls.map(([, args]) => args.data.key)).toEqual([
      "eu",
      "bund",
      "landkreis",
      "stiftung",
      "berlin",
      "thueringen",
    ]);
    expect(create.mock.calls[4][1].data).toEqual({ key: "berlin", title: "Berlin", federalState: 1 });
  });

  test("links a source created before the federalState relation existed instead of duplicating it", async () => {
    const { strapi, create, update } = makeStrapi({
      sources: [...fixedRows(), { id: 7, key: "berlin", title: "Berlin", federalState: null }],
      states: [{ id: 1, title: "Berlin" }],
    });

    const result = await seedFundingSources(strapi);

    expect(result).toEqual({ created: 0, updated: 0, linked: 1 });
    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(SOURCE_UID, 7, { data: { title: "Berlin", federalState: 1 } });
  });

  test("a second run changes nothing", async () => {
    const { strapi, create, update } = makeStrapi({
      sources: [...fixedRows(), { id: 7, key: "berlin", title: "Berlin", federalState: { id: 1 } }],
      states: [{ id: 1, title: "Berlin" }],
    });

    const result = await seedFundingSources(strapi);

    expect(result).toEqual({ created: 0, updated: 0, linked: 0 });
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  test("picks up a rename that happened while the lifecycle was not running", async () => {
    const { strapi, create, update } = makeStrapi({
      sources: [...fixedRows(), { id: 7, key: "berlin", title: "Berlin", federalState: { id: 1 } }],
      states: [{ id: 1, title: "Land Berlin" }],
    });

    const result = await seedFundingSources(strapi);

    expect(result).toEqual({ created: 0, updated: 1, linked: 0 });
    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(SOURCE_UID, 7, { data: { title: "Land Berlin" } });
  });
});

describe("syncStateSource", () => {
  test("renaming a state renames its source and keeps the key (the logo file name)", async () => {
    const { strapi, create, update } = makeStrapi({
      sources: [{ id: 7, key: "bayern", title: "Bayern", federalState: { id: 3 } }],
    });

    const outcome = await syncStateSource(strapi, { id: 3, title: "Freistaat Bayern" });

    expect(outcome).toBe("updated");
    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(SOURCE_UID, 7, { data: { title: "Freistaat Bayern" } });
  });

  test("skips with a warning when the key already belongs to another state", async () => {
    const { strapi, create, update, warn } = makeStrapi({
      sources: [{ id: 7, key: "bayern", title: "Bayern", federalState: { id: 3 } }],
    });

    const outcome = await syncStateSource(strapi, { id: 4, title: "Bayern" });

    expect(outcome).toBe("skipped");
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("findStateSourceIds", () => {
  test("finds the sources linked to the given states", async () => {
    const { strapi, findMany } = makeStrapi({ sources: [{ id: 7 }, { id: 8 }] });

    expect(await findStateSourceIds(strapi, [3, 4])).toEqual([7, 8]);
    expect(findMany.mock.calls[0][1].filters).toEqual({ federalState: { id: { $in: [3, 4] } } });
  });

  test("does not query without state ids", async () => {
    const { strapi, findMany } = makeStrapi();

    expect(await findStateSourceIds(strapi, [])).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("deleteSources", () => {
  test("deletes every given source", async () => {
    const { strapi, del } = makeStrapi();

    expect(await deleteSources(strapi, [7, 8])).toEqual({ deleted: 2 });
    expect(del.mock.calls).toEqual([
      [SOURCE_UID, 7],
      [SOURCE_UID, 8],
    ]);
  });
});
