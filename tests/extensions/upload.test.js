"use strict";

const extend = require("../../src/extensions/upload/strapi-server");
const { IDEA_UID } = require("../../src/api/guest-idea/access");

const IDEA_FILE = 8;

let original;
let controller;

beforeEach(() => {
  global.strapi = {
    db: {
      connection: () => ({
        where: ({ file_id: id, related_type: type }) => ({
          first: async () => (Number(id) === IDEA_FILE && type === IDEA_UID ? { related_id: 3 } : undefined),
        }),
      }),
    },
  };
  original = { upload: jest.fn(async () => "done"), destroy: jest.fn(async () => "done") };
  const plugin = { controllers: { "content-api": { ...original } } };
  controller = extend(plugin).controllers["content-api"];
});
afterEach(() => delete global.strapi);

const ctx = ({ params = {}, query = {}, body = {} }) => ({
  params, query, request: { body, headers: {} }, state: {},
  forbidden: () => "forbidden", badRequest: () => "badRequest",
});

test("files of an idea can be neither replaced, renamed nor deleted by id", async () => {
  expect(await controller.upload(ctx({ query: { id: "8" } }))).toBe("forbidden");
  expect(await controller.destroy(ctx({ params: { id: "8" } }))).toBe("forbidden");
  expect(original.upload).not.toHaveBeenCalled();
  expect(original.destroy).not.toHaveBeenCalled();
});

test("nothing can be attached to an idea from outside", async () => {
  expect(await controller.upload(ctx({ body: { ref: IDEA_UID, refId: 3, field: "files" } }))).toBe("forbidden");
  expect(await controller.upload(ctx({ body: { ref: ` ${IDEA_UID.toUpperCase()} ` } }))).toBe("forbidden");
  expect(await controller.upload(ctx({ body: { ref: [IDEA_UID] } }))).toBe("forbidden");
});

test.each(["8abc", ["8", "9"], { $gt: 0 }])("id %p, which is no plain number, is refused", async (id) => {
  expect(await controller.upload(ctx({ query: { id } }))).toBe("badRequest");
  expect(await controller.destroy(ctx({ params: { id } }))).toBe("badRequest");
});

test("everything else works as before, with the controller as `this`", async () => {
  expect(await controller.upload(ctx({ body: { ref: "api::project.project", refId: 1, field: "files" } }))).toBe("done");
  expect(await controller.upload(ctx({ query: { id: "9" } }))).toBe("done");
  expect(await controller.destroy(ctx({ params: { id: "9" } }))).toBe("done");
  expect(original.upload.mock.contexts[0]).toBe(controller);
});
