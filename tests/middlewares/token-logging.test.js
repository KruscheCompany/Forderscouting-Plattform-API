"use strict";

const requestContext = require("../../src/middlewares/request-context");
const errorLogger = require("../../src/middlewares/error-logger");

const makeStrapi = () => ({ log: { http: jest.fn(), warn: jest.fn(), error: jest.fn() } });
const makeCtx = (path, query = "") => ({
  method: "GET",
  url: path + query,
  path,
  status: 200,
  state: {},
  set: jest.fn(),
  request: { headers: {} },
});
const logged = (mock) => JSON.stringify(mock.mock.calls);

it("the request log never contains a file token", async () => {
  const strapi = makeStrapi();
  await requestContext({}, { strapi })(makeCtx("/api/file/50", "?token=s3cret"), async () => {});
  expect(logged(strapi.log.http)).toContain("/api/file/50?token=***");
  expect(logged(strapi.log.http)).not.toContain("s3cret");
});

it("the request log never contains a review token", async () => {
  const strapi = makeStrapi();
  await requestContext({}, { strapi })(makeCtx("/api/vorpruefung-tickets/by-token/s3cret"), async () => {});
  expect(strapi.log.http).toHaveBeenCalledTimes(1);
  expect(logged(strapi.log.http)).not.toContain("s3cret");
});

it("the error log never contains a review token", async () => {
  const strapi = makeStrapi();
  const run = errorLogger({}, { strapi })(makeCtx("/api/vorpruefung-tickets/by-token/s3cret"), async () => {
    throw new Error("boom");
  });
  await expect(run).rejects.toThrow("boom");
  expect(strapi.log.error).toHaveBeenCalledTimes(1);
  expect(logged(strapi.log.error)).not.toContain("s3cret");
});
