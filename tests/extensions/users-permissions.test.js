"use strict";

const mockResolveUserScope = jest.fn();

jest.mock("../../src/utils/scope-resolver", () => ({
  ...jest.requireActual("../../src/utils/scope-resolver"),
  resolveUserScope: (...args) => mockResolveUserScope(...args),
}));

const extend = require("../../src/extensions/users-permissions/strapi-server");

const USER = "plugin::users-permissions.user";
const DETAIL = "api::user-detail.user-detail";

const ALL_ROLES = [
  { id: 1, name: "Admin", type: "admin" },
  { id: 2, name: "user", type: "authenticated" },
  { id: 3, name: "Guest", type: "guest" },
  { id: 4, name: "Leader", type: "leader" },
  { id: 5, name: "Landkreis Leader", type: "landkreis_leader" },
  { id: 6, name: "Landkreis User", type: "landkreis_user" },
];
const LEGACY_ROLES = ALL_ROLES.slice(0, 4);

function makeFakeStrapi({
  users = [],
  callerDetail = { municipality: { id: 1 } },
  emailError,
  detailError,
  registerError,
  roles = ALL_ROLES,
  existingLeader = null,
} = {}) {
  const store = { users: [...users], details: [], nextUserId: 1000, nextDetailId: 2000, calls: [], detailUpdates: [], detailLookups: [], created: [], leaderLookups: [], registerBodies: [], emails: [] };

  const strapi = {
    store,
    log: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
    db: {
      query: (uid) => ({
        findOne: async ({ where } = {}) => {
          if (uid !== USER) return null;
          store.leaderLookups.push(where);
          return existingLeader;
        },
        update: async ({ where, data }) => {
          store.detailUpdates.push({ uid, where, data });
          return { id: where.id, ...data };
        },
        findMany: async () => roles,
      }),
    },
    entityService: {
      findMany: async (uid, params) => {
        if (uid === DETAIL) {
          store.detailLookups.push(params);
          return [{ id: 500 }];
        }
        return uid === USER ? store.users : [];
      },
      findOne: async (uid) => (uid === USER ? { id: 1, user_detail: callerDetail } : null),
      create: async (uid, { data } = {}) => {
        if (uid !== DETAIL) throw new Error(`unexpected create ${uid}`);
        if (detailError) throw detailError;
        store.created.push(data);
        const detail = { id: store.nextDetailId++ };
        store.details.push(detail);
        return detail;
      },
      delete: async (uid, id) => {
        store.calls.push(`delete:${uid}:${id}`);
        if (uid === DETAIL) store.details = store.details.filter((d) => d.id !== id);
        if (uid === USER) store.users = store.users.filter((u) => u.id !== id);
      },
    },
    query: () => ({
      findOne: async ({ where }) => store.users.find((u) => u.email === where.email) || null,
      update: async ({ where, data }) => {
        store.calls.push("update-user");
        const user = store.users.find((u) => u.id === where.id);
        Object.assign(user, data);
      },
    }),
    service: () => ({
      edit: async (id, data) => {
        store.calls.push(`edit:${id}`);
        store.edited = data;
      },
    }),
    controller: () => ({
      register: async (ctx) => {
        store.registerBodies.push({ ...ctx.request.body });
        if (registerError) throw registerError;
        const user = { id: store.nextUserId++, email: ctx.request.body.email, username: ctx.request.body.username };
        store.users.push(user);
        // Strapi's register answers with a login token for the new account.
        ctx.body = { jwt: "jwt-of-the-new-user", user: { ...user } };
      },
    }),
    plugins: {
      email: {
        services: {
          email: {
            send: async (mail) => {
              store.calls.push("send-email");
              store.emails.push(mail);
              if (emailError) throw emailError;
            },
          },
        },
      },
    },
  };
  return strapi;
}

function makeCtx(body = {}, callerType = "admin") {
  return {
    request: { headers: {}, body: { email: "new@example.de", username: "New User", role: "user", municipality: 100, message: "hi", ...body } },
    state: { user: { id: 1, role: { type: callerType } } },
    badRequest: jest.fn((message) => ({ badRequest: message })),
    forbidden: jest.fn((message) => ({ forbidden: message })),
  };
}

function makeUpdateCtx(data, callerType = "admin") {
  return {
    request: { headers: {}, body: { data } },
    params: { id: 77 },
    state: { user: { id: 1, role: { type: callerType } } },
    badRequest: jest.fn((message) => ({ badRequest: message })),
    forbidden: jest.fn((message) => ({ forbidden: message })),
  };
}

function loadPlugin(strapi) {
  global.strapi = strapi;
  const plugin = extend({ controllers: { auth: { callback: jest.fn() }, user: {} } }, {});
  return plugin.controllers.user;
}

afterEach(() => {
  delete global.strapi;
  mockResolveUserScope.mockReset();
});

describe("user.find", () => {
  const detail = (id, title) => ({ municipality: { id, title } });

  it("returns every user instead of throwing when one has no user_detail", async () => {
    const users = [
      { id: 1, username: "a", user_detail: detail(1, "Alpha") },
      { id: 2, username: "orphan", user_detail: null },
      { id: 3, username: "b", user_detail: detail(2, "Beta") },
    ];
    const controller = loadPlugin(makeFakeStrapi({ users }));
    const ctx = makeCtx();

    await controller.find(ctx);

    expect(ctx.body.map((u) => u.id).sort()).toEqual([1, 2, 3]);
  });

  it("does not throw when the calling user has no user_detail", async () => {
    const users = [{ id: 1, username: "a", user_detail: detail(1, "Alpha") }];
    const controller = loadPlugin(makeFakeStrapi({ users, callerDetail: null }));
    const ctx = makeCtx();

    await controller.find(ctx);

    expect(ctx.body).toHaveLength(1);
  });

  it("still puts the caller's own scope first", async () => {
    const users = [
      { id: 1, username: "other", user_detail: detail(2, "Beta") },
      { id: 2, username: "mine", user_detail: detail(1, "Zeta") },
    ];
    const controller = loadPlugin(makeFakeStrapi({ users, callerDetail: { municipality: { id: 1 } } }));
    const ctx = makeCtx();

    await controller.find(ctx);

    expect(ctx.body.map((u) => u.id)).toEqual([2, 1]);
  });
});

describe("user.create", () => {
  it("rolls the user back when the invite email fails", async () => {
    const strapi = makeFakeStrapi({ emailError: new Error("SMTP timeout") });
    const controller = loadPlugin(strapi);
    const ctx = makeCtx();

    await controller.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith("SMTP timeout", undefined);
    expect(strapi.store.users).toHaveLength(0);
    expect(strapi.store.details).toHaveLength(0);
  });

  it("rolls the user back when the user_detail cannot be created", async () => {
    const strapi = makeFakeStrapi({ detailError: new Error("detail failed") });
    const controller = loadPlugin(strapi);
    const ctx = makeCtx();

    await controller.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalled();
    expect(strapi.store.users).toHaveLength(0);
  });

  it("deletes nothing when registration itself fails", async () => {
    const strapi = makeFakeStrapi({ registerError: new Error("Email already taken") });
    const controller = loadPlugin(strapi);
    const ctx = makeCtx();

    await controller.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith("Email already taken", undefined);
    expect(strapi.store.calls).toEqual([]);
  });

  it("keeps the user with a detail and saves the reset token before emailing", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx();

    await controller.create(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(strapi.store.users).toHaveLength(1);
    expect(strapi.store.users[0].resetPasswordToken).toEqual(expect.any(String));
    expect(strapi.store.users[0].user_detail).toEqual(strapi.store.details[0]);
    expect(strapi.store.calls).toEqual(["update-user", "send-email"]);
  });

  it("puts the invite message into the email as escaped text", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ message: '<a href="https://evil.example">Login</a>\nZweite Zeile' });

    await controller.create(ctx);

    const html = strapi.store.emails[0].html;
    expect(html).not.toContain('<a href="https://evil.example">');
    expect(html).toContain("&lt;a href=&quot;https://evil.example&quot;&gt;Login&lt;/a&gt;<br>Zweite Zeile");
  });

  it("never hands the new user's login token to the inviter", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx();

    await controller.create(ctx);

    const created = strapi.store.users[0];
    expect(ctx.body).toEqual({ user: { id: created.id, username: "New User", email: "new@example.de" } });
    expect(JSON.stringify(ctx.body)).not.toContain("jwt");
    expect(JSON.stringify(ctx.body)).not.toContain(created.resetPasswordToken);
  });
});

describe("user.create anchor", () => {
  it("rejects a non-guest without any level", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ municipality: undefined });

    await controller.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalled();
    expect(strapi.store.users).toHaveLength(0);
    expect(strapi.store.created).toHaveLength(0);
  });

  it("does not store a federal state", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ federalState: { id: 1 } });

    await controller.create(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(strapi.store.created[0]).not.toHaveProperty("federalState");
    expect(strapi.store.created[0].municipality).toBe(100);
  });
});

describe("user.update anchor", () => {
  it("rejects a body carrying both a municipality and a landkreis", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "user", municipality: { id: 100 }, landkreis: { id: 10 }, federalState: { id: 1 } });

    await controller.update(ctx);

    expect(ctx.badRequest).toHaveBeenCalled();
    expect(strapi.store.detailUpdates).toHaveLength(0);
  });

  it("stores the municipality anchor only, clears the rest and leaves the profile location alone", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "user", municipality: { id: 100 } });

    await controller.update(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(strapi.store.detailUpdates).toHaveLength(1);
    const { where, data } = strapi.store.detailUpdates[0];
    expect(where).toEqual({ id: 500 });
    expect(data).toEqual({ municipality: 100, landkreis: null, federalState: null });
    expect(data).not.toHaveProperty("assignedLocation");
  });

  it("rejects a landkreis-only user in a municipal role (PAV-218: only district roles anchor on a landkreis)", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "user", landkreis: { id: 10 } });

    await controller.update(ctx);

    expect(ctx.badRequest).toHaveBeenCalled();
    expect(strapi.store.detailUpdates).toHaveLength(0);
  });

  it("overwrites the profile location of a non-guest only when it was sent", async () => {
    const strapi = makeFakeStrapi();
    strapi.db.query = (uid) => ({
      findOne: async () => null,
      update: async ({ where, data }) => {
        strapi.store.detailUpdates.push({ uid, where, data });
      },
      findMany: async () => ALL_ROLES,
    });
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "user", municipality: { id: 100 }, assignedLocation: null });

    await controller.update(ctx);

    expect(strapi.store.detailUpdates[0].data).toMatchObject({ assignedLocation: null });
  });

  it("requires a location for a guest", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "guest", municipality: { id: 100 } });

    await controller.update(ctx);

    expect(ctx.badRequest).toHaveBeenCalled();
    expect(strapi.store.detailUpdates).toHaveLength(0);
  });

  it("stores a guest's location and nothing above it", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "guest", assignedLocation: { id: 5 } });

    await controller.update(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(strapi.store.detailUpdates[0].data).toEqual({
      municipality: null,
      landkreis: null,
      federalState: null,
      assignedLocation: 5,
    });
  });

  it("looks the user_detail up by the edited user and leaves the admin's ctx.state.user alone", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "user", municipality: { id: 100 } });

    await controller.update(ctx);

    expect(ctx.state.user.id).toBe(1);
    expect(strapi.store.detailLookups[0].filters).toEqual({ user: { id: 77 } });
  });
});

describe("user.find / user.findOne personal data", () => {
  const users = () => [
    {
      id: 1,
      username: "a",
      email: "a@example.de",
      updatedAt: "2026-01-01",
      role: { type: "leader" },
      user_detail: { fullName: "A", municipality: { id: 1, title: "Alpha" } },
    },
    { id: 2, username: "b", email: "b@example.de", role: { type: "authenticated" }, user_detail: null },
  ];

  it("admins keep email and role", async () => {
    const controller = loadPlugin(makeFakeStrapi({ users: users() }));
    const ctx = makeCtx({}, "admin");

    await controller.find(ctx);

    expect(ctx.body.find((u) => u.id === 1)).toMatchObject({ email: "a@example.de", role: { type: "leader" } });
  });

  it.each(["authenticated", "leader", "landkreis_leader", "landkreis_user"])(
    "a %s gets the list without email, role or updatedAt",
    async (callerType) => {
      const controller = loadPlugin(makeFakeStrapi({ users: users() }));
      const ctx = makeCtx({}, callerType);

      await controller.find(ctx);

      expect(ctx.body).toEqual([
        { id: 1, username: "a", isGuest: false, user_detail: { fullName: "A", municipality: { id: 1, title: "Alpha" } } },
        { id: 2, username: "b", isGuest: false, user_detail: null },
      ]);
    }
  );

  it("marks guests for non-admins without revealing any other role", async () => {
    const guest = { id: 3, username: "g", email: "g@example.de", role: { type: "guest" }, user_detail: null };
    const controller = loadPlugin(makeFakeStrapi({ users: [guest] }));
    const ctx = makeCtx({}, "leader");

    await controller.find(ctx);

    expect(ctx.body).toEqual([{ id: 3, username: "g", isGuest: true, user_detail: null }]);
  });

  it("a guest gets no user list", async () => {
    const controller = loadPlugin(makeFakeStrapi({ users: users() }));
    const ctx = makeCtx({}, "guest");

    await controller.find(ctx);

    expect(ctx.body).toEqual([]);
  });

  const withUser = (strapi, user) => {
    strapi.entityService.findOne = jest.fn(async () => user);
    return strapi;
  };
  const findOneCtx = (id, callerType) => ({
    params: { id },
    state: { user: { id: 1, role: { type: callerType } } },
    notFound: jest.fn(() => ({ notFound: true })),
  });

  it("findOne gives a non-admin another user's public fields only", async () => {
    const controller = loadPlugin(withUser(makeFakeStrapi(), users()[0]));
    const ctx = findOneCtx(1, "authenticated");

    await controller.findOne(ctx);

    expect(ctx.body).toEqual({ id: 1, username: "a", isGuest: false, user_detail: { fullName: "A", municipality: { id: 1, title: "Alpha" } } });
  });

  it("findOne gives an admin the full user without secrets", async () => {
    const controller = loadPlugin(withUser(makeFakeStrapi(), { ...users()[0], password: "hash", resetPasswordToken: "t" }));
    const ctx = findOneCtx(1, "admin");

    await controller.findOne(ctx);

    expect(ctx.body).toMatchObject({ email: "a@example.de", role: { type: "leader" } });
    expect(ctx.body.password).toBeUndefined();
    expect(ctx.body.resetPasswordToken).toBeUndefined();
  });

  it("findOne lets a guest see nobody but themselves", async () => {
    const controller = loadPlugin(withUser(makeFakeStrapi(), users()[1]));
    const ctx = findOneCtx(2, "guest");

    await controller.findOne(ctx);

    expect(ctx.notFound).toHaveBeenCalled();
  });

  it("findOne answers 404 for an unknown user", async () => {
    const controller = loadPlugin(withUser(makeFakeStrapi(), null));
    const ctx = findOneCtx(99, "admin");

    await controller.findOne(ctx);

    expect(ctx.notFound).toHaveBeenCalled();
  });
});

describe("user.find ordering", () => {
  it("does not mistake a landkreis for the caller's municipality with the same id", async () => {
    const users = [
      { id: 1, username: "lk", user_detail: { landkreis: { id: 1, title: "Aaa" } } },
      { id: 2, username: "mine", user_detail: { municipality: { id: 1, title: "Zzz" } } },
    ];
    const controller = loadPlugin(makeFakeStrapi({ users, callerDetail: { municipality: { id: 1 } } }));
    const ctx = makeCtx();

    await controller.find(ctx);

    expect(ctx.body.map((u) => u.id)).toEqual([2, 1]);
  });

  it("sorts municipalities by title and keeps landkreis users together after them", async () => {
    const users = [
      { id: 1, username: "lkB", user_detail: { landkreis: { id: 11, title: "Beta Kreis" } } },
      { id: 2, username: "muniB", user_detail: { municipality: { id: 22, title: "Beta" } } },
      { id: 3, username: "lkA", user_detail: { landkreis: { id: 10, title: "Alpha Kreis" } } },
      { id: 4, username: "muniZ", user_detail: { municipality: { id: 23, title: "Zeta" } } },
      { id: 5, username: "muniA", user_detail: { municipality: { id: 21, title: "Alpha" } } },
    ];
    const controller = loadPlugin(makeFakeStrapi({ users, callerDetail: null }));
    const ctx = makeCtx();

    await controller.find(ctx);

    expect(ctx.body.map((u) => u.id)).toEqual([5, 2, 4, 3, 1]);
  });
});

describe("user.create role rights (PAV-218)", () => {
  const ROLE_DENIED = "Sie sind nicht berechtigt, Benutzer*innen mit dieser Rolle anzulegen";
  const auditLines = (strapi) => strapi.log.info.mock.calls.map(([line]) => line);

  it.each(["admin", "leader", "user", "landkreis_leader", "landkreis_user"])(
    "forbids a municipal leader to create a %s",
    async (role) => {
      const strapi = makeFakeStrapi();
      const controller = loadPlugin(strapi);
      const ctx = makeCtx({ role, municipality: 100, landkreis: role.startsWith("landkreis") ? 3 : undefined }, "leader");

      await controller.create(ctx);

      expect(ctx.forbidden).toHaveBeenCalledWith(ROLE_DENIED);
      expect(strapi.store.users).toHaveLength(0);
      expect(strapi.store.created).toHaveLength(0);
      expect(auditLines(strapi)).toContainEqual(expect.stringMatching(/event=user\.create .*result=denied reason=role/));
    }
  );

  it.each(["authenticated", "guest", "landkreis_leader", "landkreis_user"])(
    "forbids a %s caller to create any user",
    async (callerType) => {
      const strapi = makeFakeStrapi();
      const controller = loadPlugin(strapi);
      const ctx = makeCtx({ role: "guest", municipality: undefined, assignedLocation: { id: 5 } }, callerType);

      await controller.create(ctx);

      expect(ctx.forbidden).toHaveBeenCalledWith(ROLE_DENIED);
      expect(strapi.store.users).toHaveLength(0);
    }
  );

  it("lets a municipal leader invite a guest at a location of their own municipality", async () => {
    mockResolveUserScope.mockResolvedValue({ locationIds: [5, 6], municipalityIds: [100] });
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "guest", municipality: undefined, assignedLocation: { id: 5 } }, "leader");

    await controller.create(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(mockResolveUserScope).toHaveBeenCalledWith(strapi, 1);
    expect(strapi.store.users).toHaveLength(1);
    expect(strapi.store.users[0].role).toEqual({ id: 3 });
    expect(strapi.store.created[0].assignedLocation).toBe(5);
  });

  it("forbids a municipal leader to invite a guest at a foreign location", async () => {
    mockResolveUserScope.mockResolvedValue({ locationIds: [5, 6], municipalityIds: [100] });
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "guest", municipality: undefined, assignedLocation: { id: 99 } }, "leader");

    await controller.create(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith("Der gewählte Ort liegt nicht in Ihrer Verwaltung");
    expect(strapi.store.users).toHaveLength(0);
  });

  it("forbids a municipal leader without a scope to invite a guest", async () => {
    mockResolveUserScope.mockResolvedValue(null);
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "guest", municipality: undefined, assignedLocation: { id: 5 } }, "leader");

    await controller.create(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith("Der gewählte Ort liegt nicht in Ihrer Verwaltung");
    expect(strapi.store.users).toHaveLength(0);
  });

  it("writes the landkreis_user role id when an admin creates a district user", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "landkreis_user", municipality: undefined, landkreis: 3 });

    await controller.create(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(strapi.store.users[0].role).toEqual({ id: 6 });
    expect(strapi.store.created[0].landkreis).toBe(3);
  });

  it("writes the admin role id for an admin-created admin (case-insensitive role name)", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "Admin", municipality: undefined });

    await controller.create(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(strapi.store.users[0].role).toEqual({ id: 1 });
  });

  it("rejects a second landkreis_leader for the same landkreis", async () => {
    const strapi = makeFakeStrapi({ existingLeader: { id: 50 } });
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "landkreis_leader", municipality: undefined, landkreis: 3 });

    await controller.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith("Es kann nur eine*n Landkreis-Koordinator*in pro Landkreis geben.");
    expect(strapi.store.leaderLookups[0]).toEqual({
      role: { type: "landkreis_leader" },
      user_detail: { landkreis: 3 },
    });
    expect(strapi.store.users).toHaveLength(0);
  });

  it("still allows only one municipal leader per municipality", async () => {
    const strapi = makeFakeStrapi({ existingLeader: { id: 50 } });
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "leader", municipality: 100 });

    await controller.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith("Es kann nur eine*n Koordinator*in pro Verwaltung geben.");
    expect(strapi.store.leaderLookups[0]).toEqual({
      role: { type: "leader" },
      user_detail: { municipality: 100 },
    });
    expect(strapi.store.users).toHaveLength(0);
  });

  it("answers 400 instead of crashing when the district roles do not exist yet", async () => {
    const strapi = makeFakeStrapi({ roles: LEGACY_ROLES });
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "landkreis_user", municipality: undefined, landkreis: 3 });

    await expect(controller.create(ctx)).resolves.not.toThrow();

    expect(ctx.badRequest).toHaveBeenCalledWith("Unbekannte Rolle");
    expect(strapi.store.users).toHaveLength(0);
  });

  it("answers 400 for an unknown role name", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "superuser" });

    await controller.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith("Unbekannte Rolle");
    expect(strapi.store.users).toHaveLength(0);
  });
});

describe("user.update role rights (PAV-218)", () => {
  it("forbids a non-admin caller", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "admin", municipality: { id: 100 } }, "leader");

    await controller.update(ctx);

    expect(ctx.forbidden).toHaveBeenCalled();
    expect(strapi.store.calls).toEqual([]);
    expect(strapi.store.detailUpdates).toHaveLength(0);
  });

  it("writes the landkreis_user role id and the landkreis anchor", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "landkreis_user", landkreis: { id: 3 } });

    await controller.update(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(strapi.store.edited.role).toEqual({ id: 6 });
    expect(strapi.store.detailUpdates[0].data).toEqual({ municipality: null, landkreis: 3, federalState: null });
  });

  it("rejects a second landkreis_leader for the same landkreis, excluding the edited user", async () => {
    const strapi = makeFakeStrapi({ existingLeader: { id: 50 } });
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "landkreis_leader", landkreis: { id: 3 } });

    await controller.update(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith("Es kann nur eine*n Landkreis-Koordinator*in pro Landkreis geben.");
    expect(strapi.store.leaderLookups[0]).toEqual({
      id: { $ne: 77 },
      role: { type: "landkreis_leader" },
      user_detail: { landkreis: 3 },
    });
    expect(strapi.store.calls).toEqual([]);
  });

  it("answers 400 when the target role does not exist", async () => {
    const strapi = makeFakeStrapi({ roles: LEGACY_ROLES });
    const controller = loadPlugin(strapi);
    const ctx = makeUpdateCtx({ role: "landkreis_leader", landkreis: { id: 3 } });

    await controller.update(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith("Unbekannte Rolle");
    expect(strapi.store.calls).toEqual([]);
  });
});

describe("user.create body hardening (PAV-218 review)", () => {
  const ESCALATION = {
    projectEditor: [1, 2],
    projectReader: [3],
    fundingEditor: [4],
    fundingReader: [5],
    watchlists: [6],
    data_concents: [7],
    confirmed: true,
    blocked: false,
  };

  it.each([
    ["leader", { role: "guest", municipality: undefined, assignedLocation: { id: 5 } }],
    ["admin", { role: "user", municipality: 100 }],
  ])("passes only username, email and password to register for a %s caller", async (callerType, body) => {
    mockResolveUserScope.mockResolvedValue({ locationIds: [5], municipalityIds: [100] });
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ ...body, ...ESCALATION }, callerType);

    await controller.create(ctx);

    expect(ctx.badRequest).not.toHaveBeenCalled();
    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(strapi.store.registerBodies).toHaveLength(1);
    const sent = strapi.store.registerBodies[0];
    expect(Object.keys(sent).sort()).toEqual(["email", "password", "username"]);
    expect(sent).toMatchObject({ email: "new@example.de", username: "New User", password: expect.any(String) });
    // the rest of the invite still works off the captured body
    expect(strapi.store.created[0].fullName).toBe("New User");
    expect(strapi.store.emails[0]).toMatchObject({ to: "new@example.de" });
    expect(strapi.store.emails[0].html).toContain("hi");
  });

  it("ignores the free-text location when a leader invites a guest", async () => {
    mockResolveUserScope.mockResolvedValue({ locationIds: [5], municipalityIds: [100] });
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "guest", municipality: undefined, assignedLocation: { id: 5 }, location: "Anywhere" }, "leader");

    await controller.create(ctx);

    expect(ctx.forbidden).not.toHaveBeenCalled();
    expect(strapi.store.created[0].location).toBeNull();
  });

  it("keeps the free-text location when an admin creates a user", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "user", municipality: 100, location: "Viöl" });

    await controller.create(ctx);

    expect(strapi.store.created[0].location).toBe("Viöl");
  });

  it.each([[1], [{ id: 1 }]])("answers 400 for a role sent as an id (%p)", async (role) => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role });

    await controller.create(ctx);

    expect(ctx.badRequest).toHaveBeenCalledWith("Unbekannte Rolle");
    expect(strapi.store.registerBodies).toHaveLength(0);
  });

  it("forbids a caller without a role", async () => {
    const strapi = makeFakeStrapi();
    const controller = loadPlugin(strapi);
    const ctx = makeCtx({ role: "guest", municipality: undefined, assignedLocation: { id: 5 } });
    ctx.state.user = { id: 1 };

    await controller.create(ctx);

    expect(ctx.forbidden).toHaveBeenCalledWith("Sie sind nicht berechtigt, Benutzer*innen mit dieser Rolle anzulegen");
    expect(strapi.store.registerBodies).toHaveLength(0);
  });
});

describe("deleting an account", () => {
  test("ideas, their messages and files belong to the municipality and are not touched", async () => {
    const touched = [];
    const deletable = (uid) => ({ delete: async () => touched.push(uid) });
    global.strapi = {
      query: deletable,
      controller: () => ({ countAndGetTransferableData: async () => ({ project: [], funding: [] }) }),
    };
    const plugin = extend({ controllers: { user: {}, auth: {} }, routes: { "content-api": { routes: [] } }, services: {} });
    await plugin.controllers.user.destroy({
      state: { user: { id: 5, role: { type: "guest" } } },
      request: { params: { id: 5 }, headers: {} },
    });
    expect(touched).toEqual([DETAIL, "api::request.request", "api::watchlist.watchlist", USER]);
  });
});

describe("password rules", () => {
  const setup = (method) => {
    global.strapi = makeFakeStrapi();
    const original = jest.fn(async () => "changed");
    const { auth } = extend({ controllers: { auth: { callback: jest.fn(), [method]: original }, user: {} } }, {}).controllers;
    const send = (password) => {
      const ctx = { request: { headers: {}, body: { password } }, badRequest: jest.fn((message) => ({ badRequest: message })) };
      return auth[method](ctx);
    };
    return { original, send };
  };

  describe.each(["resetPassword", "changePassword"])("%s", (method) => {
    it.each(["Kurz1!", "ohnegross1!", "OhneZahl!", "OhneZeichen1"])("refuses %s", async (password) => {
      const { original, send } = setup(method);
      expect(await send(password)).toEqual({ badRequest: "Passwort muss alle Kriterien erfüllen" });
      expect(original).not.toHaveBeenCalled();
    });

    it("accepts a password that meets all rules", async () => {
      const { original, send } = setup(method);
      expect(await send("Geheim12!")).toBe("changed");
      expect(original).toHaveBeenCalledTimes(1);
    });

    it("leaves a missing password to Strapi's own check", async () => {
      const { original, send } = setup(method);
      await send(undefined);
      expect(original).toHaveBeenCalledTimes(1);
    });
  });
});
