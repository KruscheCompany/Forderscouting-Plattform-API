"use strict";

const { redactUrl, scrubSentryEvent } = require("../../src/utils/redact");

describe("redactUrl", () => {
  it.each([
    ["/api/file/50?token=abc.def", "/api/file/50?token=***"],
    ["/api/file/50?a=1&token=abc.def&b=2", "/api/file/50?a=1&token=***&b=2"],
    ["/api/vorpruefung-tickets/by-token/s3cret", "/api/vorpruefung-tickets/by-token/***"],
    ["/api/vorpruefung-tickets/by-token/s3cret/respond?x=1", "/api/vorpruefung-tickets/by-token/***/respond?x=1"],
    ["token=abc&x=1", "token=***&x=1"],
  ])("hides the token in %s", (url, expected) => {
    expect(redactUrl(url)).toBe(expected);
  });

  it("leaves other addresses alone", () => {
    expect(redactUrl("/api/projects/7?sort=title&tokens=3")).toBe("/api/projects/7?sort=title&tokens=3");
    expect(redactUrl(undefined)).toBeUndefined();
  });
});

describe("scrubSentryEvent", () => {
  const event = () => ({
    message: "boom",
    request: {
      method: "POST",
      url: "https://api.example.de/api/file/50?token=abc",
      query_string: "token=abc",
      headers: { authorization: "Bearer abc", cookie: "a=b", "user-agent": "Firefox" },
      cookies: { a: "b" },
      data: '{"identifier":"x@example.de","password":"Geheim1!"}',
    },
  });

  it("keeps what helps debugging and drops credentials and the request body", () => {
    expect(scrubSentryEvent(event())).toEqual({
      message: "boom",
      request: {
        method: "POST",
        url: "https://api.example.de/api/file/50?token=***",
        query_string: "token=***",
        headers: { "user-agent": "Firefox" },
      },
    });
  });

  it("does not change the headers of the running request", () => {
    const original = event();
    const { headers } = original.request;
    scrubSentryEvent(original);
    expect(headers.authorization).toBe("Bearer abc");
  });

  it("passes on an event without a request", () => {
    expect(scrubSentryEvent({ message: "cron failed" })).toEqual({ message: "cron failed" });
  });
});

it("Sentry is configured to scrub its events", () => {
  const env = Object.assign(() => "", { int: () => 0, bool: () => false });
  expect(require("../../config/plugins")({ env }).sentry.config.init.beforeSend).toBe(scrubSentryEvent);
});
