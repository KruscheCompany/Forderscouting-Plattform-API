"use strict";

const redactUrl = (url) =>
  typeof url === "string"
    ? url.replace(/((?:^|[?&])token=)[^&#]*/gi, "$1***").replace(/(\/by-token\/)[^/?#]+/gi, "$1***")
    : url;

// The Sentry plugin attaches the whole request: login token, cookies and the
// body, which holds the typed password when a login fails.
function scrubSentryEvent(event) {
  if (!event.request) return event;
  const { cookies, data, headers, ...request } = event.request;
  // A copy: the event refers to the headers of the request still being handled.
  const { authorization, cookie, ...safeHeaders } = headers || {};
  return {
    ...event,
    request: {
      ...request,
      url: redactUrl(request.url),
      query_string: redactUrl(request.query_string),
      headers: safeHeaders,
    },
  };
}

module.exports = { redactUrl, scrubSentryEvent };
