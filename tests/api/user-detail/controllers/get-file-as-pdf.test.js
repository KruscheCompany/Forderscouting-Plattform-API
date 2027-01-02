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
let jwt;

// Stands in for Strapi's jwt service: same calls, 8h unless told otherwise, no signature.
const UNIT_MS = { m: 60 * 1000, h: 60 * 60 * 1000 };
const createJwtService = () => ({
  issue: (payload, { expiresIn = "8h" } = {}) =>
    Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + parseInt(expiresIn, 10) * UNIT_MS[expiresIn.slice(-1)] })).toString("base64url"),
  verify: async (token) => {
    const payload = token && JSON.parse(Buffer.from(token, "base64url"));
    if (!payload || payload.exp < Date.now()) throw new Error("Invalid token.");
    return payload;
  },
});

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
  jwt = createJwtService();
  mockStrapi = Object.assign(fake.strapi, {
    service: () => jwt,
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

const makeCtx = ({ id = "50", query = {}, authorization, user }) => ({
  params: { id },
  state: { user },
  request: { query, header: { authorization }, headers: {} },
  notFound: jest.fn(() => "notFound"),
  unauthorized: jest.fn(() => "unauthorized"),
  throw: (status) => {
    throw new Error(String(status));
  },
});

const open = async (options) => {
  const ctx = makeCtx(options);
  const result = await controller.getFileAsPDF(ctx);
  return result === "notFound" || result === "unauthorized" ? result : ctx.body;
};
const loginToken = (userId) => jwt.issue({ id: userId });
const request = (userId) => open({ authorization: `Bearer ${loginToken(userId)}` });
const fileToken = (userId, id = "50") => controller.createFileToken(makeCtx({ id, user: userId && { id: userId } }));

test.each([[5, "PDF"], [6, "PDF"], [9, "PDF"], [15, "notFound"], [16, "notFound"], [1, "notFound"]])(
  "file of an idea, user %i -> %s",
  async (userId, expected) => {
    expect(await request(userId)).toBe(expected);
  }
);

test("a file token opens its file", async () => {
  const { token } = await fileToken(5);
  expect(await open({ query: { token } })).toBe("PDF");
});

test("a file token opens no other file", async () => {
  const { token } = await fileToken(5);
  expect(await open({ id: "51", query: { token } })).toBe("unauthorized");
});

test("a file token stops working after a few minutes", async () => {
  const { token } = await fileToken(5);
  const now = Date.now();
  jest.spyOn(Date, "now").mockReturnValue(now + 6 * 60 * 1000);
  expect(await open({ query: { token } })).toBe("unauthorized");
});

test("a file token is no login", async () => {
  const { token } = await fileToken(5);
  expect((await jwt.verify(token)).id).toBeUndefined();
  expect(await open({ authorization: `Bearer ${token}` })).toBe("unauthorized");
});

test("a login token in the address is refused, even next to a valid one in the header", async () => {
  const authorization = `Bearer ${loginToken(5)}`;
  expect(await open({ query: { token: loginToken(5) }, authorization })).toBe("unauthorized");
});

test("a request without any token is refused", async () => {
  expect(await open({})).toBe("unauthorized");
});

test("whoever may not open a file gets no token for it", async () => {
  expect(await fileToken(15)).toBe("notFound");
  expect(await fileToken(5, "51")).toBe("notFound");
  expect(await fileToken(undefined)).toBe("unauthorized");
});

test("the token decides again on opening: a user blocked in the meantime gets nothing", async () => {
  const { token } = await fileToken(5);
  fake.user(5).blocked = true;
  expect(await open({ query: { token } })).toBe("notFound");
});

test("whoever may open files as PDF needs no further permission for a file token", () => {
  const { routes } = require("../../../../src/api/user-detail/routes/custom-user-details");
  const route = routes.find(({ handler }) => handler === "user-detail.createFileToken");
  expect(route).toMatchObject({ method: "POST", path: "/file/:id/token" });
  expect(route.config.auth.scope).toEqual(["api::user-detail.user-detail.getFileAsPDF"]);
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
