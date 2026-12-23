"use strict";

const mockFindMany = jest.fn();

jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (uid, cfgFn) =>
      typeof cfgFn === "function" ? cfgFn({ strapi: { entityService: { findMany: mockFindMany } } }) : cfgFn,
  },
}));

const endpoints = [
  ["municipality", "simpleFindMunicipalities"],
  ["category", "simpleFindCategories"],
  ["tag", "simpleFindTags"],
];

describe.each(endpoints)("%s %s", (name, method) => {
  const uid = `api::${name}.${name}`;
  let controller;

  beforeEach(() => {
    mockFindMany.mockReset();
    mockFindMany.mockResolvedValue([{ id: 1, title: "A" }]);
    global.strapi = { entityService: { findMany: mockFindMany }, log: { error: jest.fn() } };
    controller = require(`../../src/api/${name}/controllers/${name}.js`);
  });

  afterEach(() => {
    delete global.strapi;
  });

  // Filters and sorting reach private user fields through relations, so a caller
  // could read e.g. a password reset token from which rows come back.
  test("ignores filters and sorting sent by the caller", async () => {
    const query = {
      filters: { user_details: { user: { resetPasswordToken: { $startsWith: "a" } } } },
      _sort: "user_details.user.resetPasswordToken:asc",
    };

    const result = await controller[method]({ query, throw: jest.fn() });

    expect(result).toEqual([{ id: 1, title: "A" }]);
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    expect(mockFindMany).toHaveBeenCalledWith(uid, { fields: ["id", "title"], sort: "title:asc" });
  });
});
