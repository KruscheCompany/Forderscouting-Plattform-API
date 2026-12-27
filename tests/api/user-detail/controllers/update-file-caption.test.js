"use strict";

let mockStrapi;
jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (_uid, build) => build({ strapi: new Proxy({}, { get: (_, key) => mockStrapi[key] }) }),
  },
}));
const controller = require("../../../../src/api/user-detail/controllers/user-detail");
const { IDEA_UID } = require("../../../../src/api/guest-idea/access");

const IDEA_FILE = 8;
const updateFileInfo = jest.fn(async (id, info) => ({ id, ...info }));

beforeEach(() => {
  updateFileInfo.mockClear();
  mockStrapi = {
    controller: () => ({ hasEditRole: async () => true }),
    plugins: { upload: { services: { upload: { findOne: async (id) => ({ id, name: "plan.pdf" }), updateFileInfo } } } },
    db: {
      connection: () => ({
        where: ({ file_id: id, related_type: type }) => ({
          first: async () => (Number(id) === IDEA_FILE && type === IDEA_UID ? { related_id: 3 } : undefined),
        }),
      }),
    },
  };
  global.strapi = mockStrapi;
});
afterEach(() => delete global.strapi);

const caption = (id) =>
  controller.updateFileCaption({
    params: { id },
    state: { user: { id: 1 } },
    request: { body: { caption: "Neu", docId: 5, type: "project" }, headers: {} },
    forbidden: () => "forbidden",
  });

test("editing a project gives no access to the files of guest ideas", async () => {
  expect(await caption("8")).toBe("forbidden");
  expect(updateFileInfo).not.toHaveBeenCalled();
});

test("captions of other files work as before", async () => {
  expect(await caption("9")).toMatchObject({ caption: "Neu", name: "plan.pdf" });
});
