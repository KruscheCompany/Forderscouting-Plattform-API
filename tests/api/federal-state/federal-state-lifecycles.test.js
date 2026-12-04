"use strict";

jest.mock("../../../src/utils/funding-sources", () => ({
  syncStateSource: jest.fn(),
  findStateSourceIds: jest.fn(),
  deleteSources: jest.fn(),
}));

const {
  syncStateSource,
  findStateSourceIds,
  deleteSources,
} = require("../../../src/utils/funding-sources");

const mockStateFindMany = jest.fn();
global.strapi = {
  log: { error: jest.fn() },
  db: { query: jest.fn(() => ({ findMany: mockStateFindMany })) },
};

const lifecycles = require("../../../src/api/federal-state/content-types/federal-state/lifecycles.js");

beforeEach(() => {
  syncStateSource.mockReset().mockResolvedValue("created");
  findStateSourceIds.mockReset().mockResolvedValue([7]);
  deleteSources.mockReset().mockResolvedValue({ deleted: 1 });
  mockStateFindMany.mockReset();
  global.strapi.log.error.mockReset();
});

describe("federal-state create / update", () => {
  test("afterCreate syncs the source of the new state only", async () => {
    const state = { id: 9, title: "Bayern" };

    await lifecycles.afterCreate({ result: state });

    expect(syncStateSource).toHaveBeenCalledWith(global.strapi, state);
  });

  test("afterUpdate syncs the source so a rename updates it instead of adding one", async () => {
    const state = { id: 9, title: "Freistaat Bayern" };

    await lifecycles.afterUpdate({ result: state });

    expect(syncStateSource).toHaveBeenCalledWith(global.strapi, state);
  });

  test("afterUpdate without a title does nothing", async () => {
    await lifecycles.afterUpdate({ result: { id: 9 } });

    expect(syncStateSource).not.toHaveBeenCalled();
  });

  test("a failing sync is logged and does not break saving the state", async () => {
    syncStateSource.mockRejectedValue(new Error("db down"));

    await expect(lifecycles.afterCreate({ result: { id: 9, title: "Bayern" } })).resolves.toBeUndefined();

    expect(global.strapi.log.error).toHaveBeenCalledTimes(1);
  });
});

describe("federal-state delete", () => {
  test("looks the source up before the delete and removes it only after", async () => {
    const event = { params: { where: { id: 9 } } };

    await lifecycles.beforeDelete(event);

    expect(findStateSourceIds).toHaveBeenCalledWith(global.strapi, [9]);
    expect(deleteSources).not.toHaveBeenCalled();

    await lifecycles.afterDelete(event);

    expect(deleteSources).toHaveBeenCalledWith(global.strapi, [7]);
  });

  test("if the state delete fails (afterDelete never runs) the source is kept", async () => {
    await lifecycles.beforeDelete({ params: { where: { id: 9 } } });

    expect(deleteSources).not.toHaveBeenCalled();
  });

  test("beforeDelete without a single id removes nothing", async () => {
    const event = { params: { where: { title: "x" } } };

    await lifecycles.beforeDelete(event);
    await lifecycles.afterDelete(event);

    expect(findStateSourceIds).not.toHaveBeenCalled();
    expect(deleteSources).not.toHaveBeenCalled();
  });

  test("bulk delete removes the sources of every deleted state", async () => {
    mockStateFindMany.mockResolvedValue([{ id: 9 }, { id: 10 }]);
    findStateSourceIds.mockResolvedValue([7, 8]);
    const where = { id: { $in: [9, 10] } };
    const event = { params: { where } };

    await lifecycles.beforeDeleteMany(event);
    await lifecycles.afterDeleteMany(event);

    expect(global.strapi.db.query).toHaveBeenCalledWith("api::federal-state.federal-state");
    expect(mockStateFindMany).toHaveBeenCalledWith({ where, select: ["id"] });
    expect(findStateSourceIds).toHaveBeenCalledWith(global.strapi, [9, 10]);
    expect(deleteSources).toHaveBeenCalledWith(global.strapi, [7, 8]);
  });

  test("a failing lookup is logged and deletes nothing", async () => {
    findStateSourceIds.mockRejectedValue(new Error("db down"));
    const event = { params: { where: { id: 9 } } };

    await expect(lifecycles.beforeDelete(event)).resolves.toBeUndefined();
    await lifecycles.afterDelete(event);

    expect(global.strapi.log.error).toHaveBeenCalledTimes(1);
    expect(deleteSources).not.toHaveBeenCalled();
  });
});
