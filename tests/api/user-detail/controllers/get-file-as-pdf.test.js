"use strict";

const fs = require("fs");
const { createFakeStrapi } = require("../../guest-idea/fake-strapi");

let mockStrapi;
jest.mock("@strapi/strapi", () => ({
  factories: {
    createCoreController: (_uid, build) => build({ strapi: new Proxy({}, { get: (_, key) => mockStrapi[key] }) }),
  },
}));
const controller = require("../../../../src/api/user-detail/controllers/user-detail");

const FILE = { id: 50, hash: "plan", ext: ".docx" };
let fake;
let idea;
let links;

// Tokens in these tests are "token-<user id>".
beforeEach(() => {
  fake = createFakeStrapi();
  idea = fake.addIdea();
  links = [{ related_id: idea.id, file_id: 50, related_type: "api::guest-idea.guest-idea" }];
  const connection = (table) => ({
    where: (clause) => ({
      first: async () =>
        table === "files_related_morphs" && links.find((l) => Object.entries(clause).every(([k, v]) => l[k] === v)),
    }),
  });
  mockStrapi = Object.assign(fake.strapi, {
    service: () => ({
      verify: async (token) => {
        if (!/^token-\d+$/.test(token)) throw new Error("bad token");
        return { id: Number(token.slice(6)) };
      },
    }),
    plugins: { upload: { services: { upload: { findOne: async (id) => (Number(id) === 50 ? FILE : null) } } } },
  });
  const { query } = mockStrapi.db;
  mockStrapi.db.query = (uid) => ({ ...query(uid), findOne: async ({ where }) => fake.user(where.id) });
  mockStrapi.db.connection = connection;
  global.strapi = mockStrapi;
  // Jest itself reads files while the test runs, so only the PDF is faked.
  const { existsSync } = fs;
  jest.spyOn(fs, "existsSync").mockImplementation((file) => String(file).endsWith("plan.pdf") || existsSync(file));
  jest.spyOn(fs, "createReadStream").mockReturnValue("PDF");
});
afterEach(() => jest.restoreAllMocks());

const request = async (userId, { inQuery = false } = {}) => {
  const token = `token-${userId}`;
  const ctx = {
    params: { id: "50" },
    state: {},
    request: {
      query: inQuery ? { token } : {},
      header: { authorization: inQuery ? "Bearer token-9" : `Bearer ${token}` },
      headers: {},
    },
    notFound: jest.fn(() => "notFound"),
    unauthorized: jest.fn(() => "unauthorized"),
    throw: (status) => {
      throw new Error(String(status));
    },
  };
  const result = await controller.getFileAsPDF(ctx);
  return result === "notFound" || result === "unauthorized" ? result : ctx.body;
};

test.each([[5, "PDF"], [6, "PDF"], [9, "PDF"], [15, "notFound"], [16, "notFound"], [1, "notFound"]])(
  "file of an idea, user %i -> %s",
  async (userId, expected) => {
    expect(await request(userId)).toBe(expected);
  }
);

test("the token in the query decides, not another one in the header", async () => {
  expect(await request(15, { inQuery: true })).toBe("notFound");
  expect(await request(5, { inQuery: true })).toBe("PDF");
});

test("a file that belongs to no idea is served as before", async () => {
  links = [];
  expect(await request(1)).toBe("PDF");
});

test("a token of a deleted user opens no idea file", async () => {
  expect(await request(4711)).toBe("notFound");
});

test("a blocked account with a token that is still valid opens no idea file", async () => {
  fake.user(5).blocked = true;
  expect(await request(5)).toBe("notFound");
});
