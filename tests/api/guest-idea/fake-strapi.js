"use strict";

const IDEA = "api::guest-idea.guest-idea";
const MESSAGE = "api::guest-idea-message.guest-idea-message";
const USER = "plugin::users-permissions.user";
const MUNICIPALITY = "api::municipality.municipality";
const DETAIL = "api::user-detail.user-detail";

const OPERATORS = {
  $lt: (value, expected) => value < expected,
  $ne: (value, expected) => value !== expected,
  $in: (value, expected) => expected.includes(value),
};

function matches(entry, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$and") return expected.every((part) => matches(entry, part));
    if (key === "$or") return expected.some((part) => matches(entry, part));
    const value = entry?.[key];
    if (expected === null || typeof expected !== "object") return value === expected;
    const [first] = Object.keys(expected);
    if (OPERATORS[first]) return OPERATORS[first](value, expected[first]);
    return Boolean(value) && matches(value, expected);
  });
}

const VIOEL = { id: 7, title: "Viöl", guestIdeasEnabled: true };
const HUSUM = { id: 8, title: "Husum", guestIdeasEnabled: true };
const ORT = { id: 11, title: "Löwenstedt", municipality: VIOEL };

const makeUser = (id, type, detail) => ({
  id,
  username: `user${id}`,
  email: `user${id}@example.de`,
  role: { type },
  user_detail: { id: id * 10, fullName: `Name ${id}`, phone: "0123", preferences: null, notifications: null, ...detail },
});

function createFakeStrapi() {
  const db = {
    [USER]: [
      makeUser(5, "guest", { assignedLocation: ORT }),
      makeUser(15, "guest", { assignedLocation: ORT }),
      makeUser(6, "leader", { municipality: VIOEL }),
      makeUser(16, "leader", { municipality: HUSUM }),
      makeUser(1, "authenticated", { municipality: VIOEL }),
      makeUser(9, "admin", {}),
    ],
    [MUNICIPALITY]: [{ ...VIOEL }, { ...HUSUM }],
    [IDEA]: [],
    [MESSAGE]: [],
  };
  let nextId = 100;
  const byId = (uid, id) => db[uid].find((entry) => entry.id === Number(id)) ?? null;

  const RELATIONS = { owner: USER, author: USER, municipality: MUNICIPALITY, idea: IDEA };
  const link = (data) =>
    Object.fromEntries(
      Object.entries(data).map(([key, value]) => {
        if (key === "location") return [key, value ? { ...ORT, id: value } : null];
        if (["media", "files"].includes(key)) return [key, value.map((id) => ({ id, name: `f${id}`, url: `/u/${id}`, ext: ".x", size: 1, hash: `h${id}` }))];
        return [key, RELATIONS[key] && typeof value === "number" ? byId(RELATIONS[key], value) : value];
      })
    );
  const rows = (uid) =>
    uid === DETAIL
      ? db[USER].filter((u) => u.user_detail).map((u) => ({ ...u.user_detail, user: { id: u.id, role: u.role } }))
      : db[uid];
  const sorted = (list, sort = []) =>
    [...list].sort((a, b) => {
      for (const rule of [sort].flat()) {
        const [[key, direction]] = Object.entries(rule);
        if (a[key] === b[key]) continue;
        return (a[key] > b[key] ? 1 : -1) * (direction === "desc" ? -1 : 1);
      }
      return 0;
    });
  const select = (uid, { filters = {}, sort } = {}) => sorted(rows(uid).filter((e) => matches(e, filters)), sort);

  const upload = {
    upload: jest.fn(async ({ files }) => {
      if (files.corrupt) throw new Error("File is not a valid image");
      return [{ id: nextId++, hash: "h", provider: "local" }];
    }),
    remove: jest.fn(async () => {}),
  };

  const strapi = {
    log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    plugin: () => ({ service: () => upload }),
    entityService: {
      // Copies, as Strapi returns them: a held record must not change with the database.
      findMany: jest.fn(async (uid, options) => select(uid, options).map((entry) => ({ ...entry }))),
      findOne: jest.fn(async (uid, id) => byId(uid, id)),
      count: jest.fn(async (uid, options) => select(uid, options).length),
      findPage: jest.fn(async (uid, options) => {
        const all = select(uid, options);
        const { page, pageSize } = options;
        return {
          results: all.slice((page - 1) * pageSize, page * pageSize),
          pagination: { page, pageSize, total: all.length },
        };
      }),
      create: jest.fn(async (uid, { data }) => {
        const entry = { id: nextId++, createdAt: new Date(nextId).toISOString(), ...link(data) };
        db[uid].push(entry);
        return entry;
      }),
      update: jest.fn(async (uid, id, { data }) => Object.assign(byId(uid, id), link(data))),
    },
    db: {
      query: (uid) => ({
        count: async ({ where }) => select(uid, { filters: where }).length,
        updateMany: jest.fn(async ({ where, data }) => {
          const hits = select(uid, { filters: where });
          hits.forEach((entry) => Object.assign(entry, data));
          return { count: hits.length };
        }),
      }),
    },
  };

  const addIdea = (data = {}) => {
    const entry = {
      id: nextId++, title: "Spielplatz", startingCondition: "a", goals: "b", content: "c", valuesAndBenefits: "d",
      timeline: null, uploadDescription: null, financialPlan: null, links: [], media: [], files: [],
      status: "open", contentVersion: 1, unreadForMunicipality: false, unreadForGuest: false,
      lastActivityAt: "2027-01-01T00:00:00.000Z", createdAt: "2027-01-01T00:00:00.000Z", ownerName: "Name 5",
      owner: byId(USER, 5), municipality: byId(MUNICIPALITY, 7), location: ORT,
      ...data,
    };
    db[IDEA].push(entry);
    return entry;
  };

  return {
    strapi, upload, addIdea,
    users: db[USER], ideas: db[IDEA], messages: db[MESSAGE], municipalities: db[MUNICIPALITY],
    user: (id) => byId(USER, id),
  };
}

const answer = (name) => jest.fn((message) => ({ refused: name, message }));

const makeCtx = ({ user, params = {}, query = {}, body = {}, files }) => ({
  params,
  query,
  state: { user: { id: user.id, role: user.role, username: user.username } },
  request: { body, files, query, headers: {} },
  notFound: answer("notFound"),
  forbidden: answer("forbidden"),
  badRequest: answer("badRequest"),
  conflict: answer("conflict"),
});

module.exports = { createFakeStrapi, makeCtx, IDEA, MESSAGE, USER, MUNICIPALITY };
