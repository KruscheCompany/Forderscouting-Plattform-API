"use strict";

const mockFindOne = jest.fn();

global.strapi = {
  db: { query: () => ({ findOne: mockFindOne }) },
  entityService: { findMany: jest.fn(), update: jest.fn() },
};

const lifecycles = require("../../../src/api/project/content-types/project/lifecycles.js");

const run = async (data, stored) => {
  mockFindOne.mockResolvedValue(stored);
  const event = { params: { data, where: { id: 5 } } };
  await lifecycles.beforeUpdate(event);
  return event.params.data;
};

beforeEach(() => mockFindOne.mockReset());

describe("project beforeUpdate - status timestamps", () => {
  test("stamps sentToFundingAt when the project reaches sentToFunding", async () => {
    const data = await run({ status: "sentToFunding" }, { status: null });
    expect(new Date(data.sentToFundingAt).toString()).not.toBe("Invalid Date");
    expect(data.grantNoticeAt).toBeUndefined();
  });

  test("stamps grantNoticeAt when the project reaches grantNotice", async () => {
    const data = await run({ status: "grantNotice" }, { status: "sentToFunding" });
    expect(new Date(data.grantNoticeAt).toString()).not.toBe("Invalid Date");
    expect(data.sentToFundingAt).toBeUndefined();
  });

  test("does not restamp when the unchanged status is saved again", async () => {
    const data = await run({ status: "grantNotice", title: "x" }, { status: "grantNotice" });
    expect(data.grantNoticeAt).toBeUndefined();
  });

  test.each(["rejectionNotice"])(
    "stamps nothing for %s",
    async (status) => {
      const data = await run({ status }, { status: "grantNotice" });
      expect(data.sentToFundingAt).toBeUndefined();
      expect(data.grantNoticeAt).toBeUndefined();
      expect(mockFindOne).not.toHaveBeenCalled();
    }
  );

  test("ignores updates that do not touch the status", async () => {
    const data = await run({ title: "x" }, { status: null });
    expect(data).toEqual({ title: "x" });
    expect(mockFindOne).not.toHaveBeenCalled();
  });

  test("does nothing when the project cannot be found", async () => {
    const data = await run({ status: "sentToFunding" }, null);
    expect(data.sentToFundingAt).toBeUndefined();
  });
});

describe("project beforeUpdate - district projects never get a municipality", () => {
  const MESSAGE = "Ein Landkreis-Projekt kann keiner Verwaltung zugeordnet werden";
  const districtStored = { landkreis: { id: 3 }, municipality: null };

  test.each([
    ["a bare id", 10],
    ["an { id } object", { id: 10 }],
    ["connect", { connect: [{ id: 10 }] }],
    ["set", { set: [10] }],
  ])("rejects setting a municipality (%s) on a district project", async (_label, municipality) => {
    await expect(run({ municipality }, districtStored)).rejects.toMatchObject({
      name: "ApplicationError",
      message: MESSAGE,
    });
    expect(mockFindOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 5 },
        populate: expect.objectContaining({ landkreis: { select: ["id"] } }),
      })
    );
  });

  test("allows an update without a municipality key", async () => {
    await expect(run({ title: "x" }, districtStored)).resolves.toEqual({ title: "x" });
    expect(mockFindOne).not.toHaveBeenCalled();
  });

  test.each([
    ["null", null],
    ["an empty connect", { connect: [] }],
    ["a disconnect", { disconnect: [{ id: 10 }] }],
    ["an empty set", { set: [] }],
  ])("allows clearing the municipality (%s) on a district project", async (_label, municipality) => {
    await expect(run({ municipality }, districtStored)).resolves.toBeDefined();
  });

  test("allows a municipality change on a municipal project", async () => {
    await expect(
      run({ municipality: 10 }, { landkreis: null, municipality: { id: 2 } })
    ).resolves.toEqual({ municipality: 10 });
  });

  test("allows the create flow's landkreis link with municipality null", async () => {
    const data = { landkreis: 3, municipality: null };
    await expect(run(data, { landkreis: null, municipality: null })).resolves.toEqual(data);
  });

  test("does nothing when the project cannot be found", async () => {
    await expect(run({ municipality: 10 }, null)).resolves.toEqual({ municipality: 10 });
  });

  test("an empty-string municipality from a form is not a municipality", async () => {
    await expect(run({ municipality: "" }, districtStored)).resolves.toEqual({ municipality: "" });
  });

  test("an { id: '' } municipality is not a municipality", async () => {
    await expect(run({ municipality: { id: "" } }, districtStored)).resolves.toBeDefined();
  });

  test("rejects moving a district project to a municipality even when the same update clears the landkreis", async () => {
    await expect(run({ municipality: 10, landkreis: null }, districtStored)).rejects.toMatchObject({
      name: "ApplicationError",
      message: "Ein Landkreis-Projekt kann keiner Verwaltung zugeordnet werden",
    });
  });

  test("a municipal project may become district-level when the same update clears its municipality", async () => {
    const data = { landkreis: 3, municipality: null };
    await expect(run(data, { landkreis: null, municipality: { id: 10 } })).resolves.toEqual(data);
  });

  test("still stamps status timestamps alongside a municipality key", async () => {
    mockFindOne.mockResolvedValue({ status: null, landkreis: null });
    const event = { params: { data: { status: "sentToFunding", municipality: 10 }, where: { id: 5 } } };
    await lifecycles.beforeUpdate(event);
    expect(event.params.data.sentToFundingAt).toBeDefined();
  });
});

describe("project beforeUpdate - municipal projects never get a landkreis", () => {
  const MESSAGE = "Ein Projekt kann nicht gleichzeitig einer Verwaltung und einem Landkreis zugeordnet werden";
  const municipalStored = { landkreis: null, municipality: { id: 10 } };

  test.each([
    ["a bare id", 3],
    ["an { id } object", { id: 3 }],
    ["connect", { connect: [{ id: 3 }] }],
    ["set", { set: [3] }],
  ])("rejects setting a landkreis (%s) on a municipal project", async (_label, landkreis) => {
    await expect(run({ landkreis }, municipalStored)).rejects.toMatchObject({
      name: "ApplicationError",
      message: MESSAGE,
    });
  });

  test("rejects setting both a municipality and a landkreis in one update", async () => {
    await expect(run({ municipality: 10, landkreis: 3 }, { landkreis: null, municipality: null })).rejects.toMatchObject({
      name: "ApplicationError",
      message: MESSAGE,
    });
  });

  test.each([
    ["null", null],
    ["an empty string", ""],
    ["an empty set", { set: [] }],
    ["a disconnect", { disconnect: [{ id: 3 }] }],
  ])("allows clearing the landkreis (%s) on a municipal project", async (_label, landkreis) => {
    await expect(run({ landkreis }, municipalStored)).resolves.toBeDefined();
  });

  test("allows a landkreis change on a district project", async () => {
    await expect(run({ landkreis: 4 }, { landkreis: { id: 3 }, municipality: null })).resolves.toEqual({ landkreis: 4 });
  });

  test("moving a municipal project to a landkreis is allowed when the same update clears the municipality", async () => {
    const data = { landkreis: 3, municipality: null };
    await expect(run(data, municipalStored)).resolves.toEqual(data);
  });

  test("the create flow's municipality link with landkreis null is allowed", async () => {
    const data = { municipality: 10, landkreis: null };
    await expect(run(data, { landkreis: null, municipality: null })).resolves.toEqual(data);
  });
});
