"use strict";

const emailPlugin = require("@strapi/plugin-email/strapi-server");
const extendEmail = require("../../src/extensions/email/strapi-server");

const SAFE_INBOX = "alameen.azad+dev@kruschecompany.com";
const TEMPLATE = { subject: "Hallo", text: "Text", html: "<p>Text</p>" };

// Builds the service the way Strapi's registry does: from the real plugin's
// service factory, after the extension has run.
function setup(appEnv, admins = []) {
  if (appEnv === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = appEnv;

  const send = jest.fn(async () => ({ accepted: ["ok"] }));
  global.strapi = {
    log: { info: jest.fn() },
    plugin: () => ({ provider: { send } }),
    entityService: {
      findMany: jest.fn(async (uid, { filters }) =>
        admins
          .filter((email) => filters.email.$in.includes(email))
          .map((email) => ({ email, role: { type: "admin" } }))
      ),
    },
  };
  const plugin = extendEmail({ ...emailPlugin, services: { ...emailPlugin.services } });
  const service = plugin.services.email({ strapi: global.strapi });
  return { service, send };
}

describe("email extension", () => {
  const originalAppEnv = process.env.APP_ENV;
  const originalStrapi = global.strapi;

  afterEach(() => {
    if (originalAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = originalAppEnv;
    global.strapi = originalStrapi;
  });

  test.each(["dev", "local", "something-else", undefined])(
    "APP_ENV %s redirects every mail to the safe inbox",
    async (appEnv) => {
      const { service, send } = setup(appEnv);
      await service.send({ to: "user@example.com", cc: "cc@example.com", bcc: ["b@example.com"], subject: "Hallo" });
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({ to: SAFE_INBOX, cc: undefined, bcc: undefined, subject: "Hallo" });
    }
  );

  test("dev redirects templated mails as well", async () => {
    const { service, send } = setup("dev");
    await service.sendTemplatedEmail({ to: "user@example.com" }, TEMPLATE, {});
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: SAFE_INBOX, subject: "Hallo" }));
  });

  test("stage keeps only admin recipients", async () => {
    const { service, send } = setup("stage", ["admin@example.com"]);
    await service.send({ to: "admin@example.com,user@example.com", bcc: ["user@example.com"], subject: "Hallo" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ to: "admin@example.com", bcc: [], subject: "Hallo" });
  });

  test("stage sends nothing without an admin recipient", async () => {
    const { service, send } = setup("stage", ["admin@example.com"]);
    await service.send({ to: "user@example.com", subject: "Hallo" });
    await service.sendTemplatedEmail({ to: "user@example.com" }, TEMPLATE, {});
    expect(send).not.toHaveBeenCalled();
  });

  test("prod sends unchanged", async () => {
    const { service, send } = setup("prod");
    const mail = { to: "user@example.com", cc: "cc@example.com", subject: "Hallo" };
    await service.send(mail);
    expect(send).toHaveBeenCalledWith(mail);
    await service.sendTemplatedEmail({ to: "user@example.com" }, TEMPLATE, {});
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ to: "user@example.com", subject: "Hallo" }));
  });

  test("keeps the plugin's other service methods", () => {
    const { service } = setup("dev");
    expect(typeof service.getProviderSettings).toBe("function");
  });
});
