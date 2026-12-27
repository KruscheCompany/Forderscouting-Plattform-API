"use strict";

const { ideaFilterFor, findIdeaFor, municipalityIdOf, isFeatureOn, IDEA_UID } = require("../../../src/api/guest-idea/access");

const user = (id, type) => ({ id, role: { type } });
const GUEST = user(5, "guest");
const LEADER = user(6, "leader");
const ADMIN = user(9, "admin");
const NOBODY = { id: { $lt: 0 } };

let details;
let ideas;
let municipality;
let leaderCount;
let strapi;

beforeEach(() => {
  details = {
    5: { assignedLocation: { id: 11, title: "Viöl", municipality: { id: 7 } }, municipality: null },
    6: { municipality: { id: 7 } },
  };
  ideas = [{ id: 3 }];
  municipality = { id: 7, guestIdeasEnabled: true };
  leaderCount = 1;
  strapi = {
    entityService: {
      findMany: jest.fn(async (uid, { filters }) => {
        if (uid === IDEA_UID) return ideas;
        const detail = details[filters.user.id];
        const type = { 5: "guest", 6: "leader" }[filters.user.id];
        return detail ? [{ ...detail, user: { role: { type } } }] : [];
      }),
      findOne: jest.fn(async () => municipality),
    },
    db: { query: jest.fn(() => ({ count: jest.fn(async () => leaderCount) })) },
  };
});

const ideaCalls = () => strapi.entityService.findMany.mock.calls.filter(([uid]) => uid === IDEA_UID);

describe("ideaFilterFor", () => {
  test.each([
    ["guest", GUEST, { owner: { id: 5 } }],
    ["leader", LEADER, { municipality: { id: 7 } }],
    ["admin", ADMIN, {}],
    ["authenticated", user(1, "authenticated"), NOBODY],
    ["landkreis_leader", user(2, "landkreis_leader"), NOBODY],
    ["landkreis_user", user(3, "landkreis_user"), NOBODY],
    ["unknown role", { id: 4 }, NOBODY],
  ])("%s", async (_name, caller, expected) => {
    expect(await ideaFilterFor(strapi, caller)).toEqual(expected);
  });

  test("leader without a municipality sees nothing", async () => {
    details[6] = { municipality: null };
    expect(await ideaFilterFor(strapi, LEADER)).toEqual(NOBODY);
  });
});

describe("findIdeaFor", () => {
  test("combines the id with the caller's filter", async () => {
    expect(await findIdeaFor(strapi, GUEST, "3", { owner: true })).toEqual({ id: 3 });
    expect(ideaCalls()[0][1]).toEqual({
      filters: { $and: [{ id: 3 }, { owner: { id: 5 } }] },
      populate: { owner: true },
    });
  });

  test("is null when nothing matches", async () => {
    ideas = [];
    expect(await findIdeaFor(strapi, GUEST, 3)).toBeNull();
  });

  test.each(["abc", "3;1", "0", undefined])("id %p is null without a query", async (id) => {
    expect(await findIdeaFor(strapi, ADMIN, id)).toBeNull();
    expect(ideaCalls()).toHaveLength(0);
  });
});

describe("municipalityIdOf", () => {
  test("a guest's comes from their Ort", async () => {
    expect(await municipalityIdOf(strapi, GUEST)).toBe(7);
  });

  test("is null for a guest without an Ort", async () => {
    details[5] = { assignedLocation: null, municipality: { id: 99 } };
    expect(await municipalityIdOf(strapi, GUEST)).toBeNull();
  });
});

describe("isFeatureOn", () => {
  test.each([
    [true, 1, true],
    [true, 0, false],
    [false, 1, false],
    [null, 1, false],
  ])("switch %s with %i leaders -> %s", async (enabled, leaders, expected) => {
    municipality.guestIdeasEnabled = enabled;
    leaderCount = leaders;
    expect(await isFeatureOn(strapi, 7)).toBe(expected);
  });

  test("is false without a municipality", async () => {
    expect(await isFeatureOn(strapi, null)).toBe(false);
  });
});
