"use strict";

const { resolveCreateTarget, loadOwnAnchor } = require("../../src/utils/project-create-target");
const { t } = require("../../src/utils/i18n");

const MESSAGES = {
  notInDistrict: "Diese Verwaltung gehört nicht zu Ihrem Landkreis",
  // Dot-free key: the translation sync re-nests keys on ".", which t() cannot read.
  noUsers: "projectCreateNoMunicipalityUsers",
  wrongOwner: "Bitte wählen Sie eine*n Benutzer*in dieser Verwaltung aus",
  noMunicipality: "Ihrem Konto ist keine Verwaltung zugewiesen",
  noLandkreis: "Ihrem Konto ist kein Landkreis zugewiesen",
};

const DETAILS = {
  2: { id: 102, municipality: { id: 10 }, landkreis: null },
  4: { id: 104, municipality: { id: 10 }, landkreis: null },
  6: { id: 106, municipality: null, landkreis: { id: 3 } },
  7: { id: 107, municipality: null, landkreis: { id: 3 } },
  8: { id: 108, municipality: null, landkreis: { id: 3 } },
  9: { id: 109, municipality: { id: 999 }, assignedLocation: { id: 100, municipality: { id: 10 } } },
  12: { id: 112, municipality: null, landkreis: null },
};

const RECORDS = {
  "api::municipality.municipality": {
    10: { id: 10, landkreise: [{ id: 3, federalStates: [] }], locations: [{ id: 100 }, { id: 101 }] },
    11: { id: 11, landkreise: [{ id: 3, federalStates: [] }], locations: [{ id: 110 }] },
    20: { id: 20, landkreise: [{ id: 4, federalStates: [] }], locations: [{ id: 200 }] },
  },
  "api::landkreis.landkreis": {
    3: {
      id: 3,
      federalStates: [],
      municipalities: [
        { id: 10, locations: [{ id: 100 }, { id: 101 }] },
        { id: 11, locations: [{ id: 110 }] },
      ],
    },
  },
};

const USERS_BY_MUNICIPALITY = { 10: [{ id: 55 }, { id: 56 }], 11: [] };

const userFindMany = jest.fn(async ({ where }) => USERS_BY_MUNICIPALITY[where.user_detail.municipality.id] || []);

const strapi = {
  entityService: {
    findMany: jest.fn(async (uid, { filters }) => {
      if (uid !== "api::user-detail.user-detail") return [];
      const detail = DETAILS[filters.user.id];
      return detail ? [detail] : [];
    }),
    findOne: jest.fn(async (uid, id) => RECORDS[uid]?.[id] ?? null),
  },
  db: { query: jest.fn(() => ({ findMany: userFindMany })) },
};

const user = (id, type) => ({ id, role: { type } });

beforeEach(() => {
  strapi.entityService.findMany.mockClear();
  strapi.entityService.findOne.mockClear();
  userFindMany.mockClear();
});

describe("resolveCreateTarget - admin", () => {
  test("takes the municipality and editors from the body and skips the location check", async () => {
    const target = await resolveCreateTarget(strapi, user(1, "admin"), {
      municipality: { id: 20 },
      landkreis: null,
      editors: [{ id: 30 }, 31],
      owner: 77,
      ownerUser: 55,
    });

    expect(target).toEqual({
      municipalityId: 20,
      landkreisId: null,
      ownerId: 1,
      editorIds: [30, 31],
      locationIds: null,
    });
    expect(strapi.entityService.findMany).not.toHaveBeenCalled();
  });

  test("takes a landkreis from the body for a district-level project", async () => {
    const target = await resolveCreateTarget(strapi, user(1, "admin"), { municipality: "", landkreis: 4 });

    expect(target).toMatchObject({ municipalityId: null, landkreisId: 4, ownerId: 1 });
  });

  test("an admin setting both a municipality and a landkreis: 400", async () => {
    const target = await resolveCreateTarget(strapi, user(1, "admin"), { municipality: 10, landkreis: { id: 3 } });

    expect(target).toEqual({
      status: 400,
      error: "Ein Projekt kann nicht gleichzeitig einer Verwaltung und einem Landkreis zugeordnet werden",
    });
  });

  test("an empty municipality from the form becomes null", async () => {
    const target = await resolveCreateTarget(strapi, user(1, "admin"), { municipality: "" });

    expect(target).toMatchObject({ municipalityId: null, landkreisId: null, editorIds: [] });
  });
});

describe("resolveCreateTarget - municipal roles", () => {
  test.each(["leader", "authenticated"])("a %s always gets their own municipality, whatever the body says", async (type) => {
    const userId = type === "leader" ? 2 : 4;
    const target = await resolveCreateTarget(strapi, user(userId, type), {
      municipality: 99,
      landkreis: 3,
      ownerUser: 55,
      editors: [55],
    });

    expect(target).toEqual({
      municipalityId: 10,
      landkreisId: null,
      ownerId: userId,
      editorIds: [55],
      locationIds: [100, 101],
    });
  });

  test("a legacy landkreis-only authenticated user is a municipal user without municipality: 403", async () => {
    const target = await resolveCreateTarget(strapi, user(6, "authenticated"), { municipality: 10 });

    expect(target).toEqual({ status: 403, error: MESSAGES.noMunicipality });
  });

  test("a municipal user without user detail: 403", async () => {
    const target = await resolveCreateTarget(strapi, user(404, "leader"), {});

    expect(target).toEqual({ status: 403, error: MESSAGES.noMunicipality });
  });
});

describe("resolveCreateTarget - district roles creating for a municipality", () => {
  test.each([
    ["landkreis_user", 7],
    ["landkreis_leader", 8],
  ])("a %s creating for a municipality of their district: owner is the chosen user, creator is editor", async (type, userId) => {
    const target = await resolveCreateTarget(strapi, user(userId, type), { municipality: { id: 10 }, ownerUser: 55 });

    expect(target).toEqual({
      municipalityId: 10,
      landkreisId: null,
      ownerId: 55,
      editorIds: [userId],
      locationIds: [100, 101],
    });
    expect(strapi.db.query).toHaveBeenCalledWith("plugin::users-permissions.user");
    expect(userFindMany).toHaveBeenCalledWith({
      where: {
        role: { type: { $in: ["authenticated", "leader"] } },
        $or: [{ blocked: false }, { blocked: { $null: true } }],
        user_detail: { municipality: { id: 10 } },
      },
      select: ["id"],
    });
  });

  test("ownerUser may be sent as an object or a string id", async () => {
    const asObject = await resolveCreateTarget(strapi, user(7, "landkreis_user"), { municipality: 10, ownerUser: { id: 56 } });
    const asString = await resolveCreateTarget(strapi, user(7, "landkreis_user"), { municipality: "10", ownerUser: "56" });

    expect(asObject).toMatchObject({ municipalityId: 10, ownerId: 56 });
    expect(asString).toMatchObject({ municipalityId: 10, ownerId: 56 });
  });

  test("a municipality outside the district: 403", async () => {
    const target = await resolveCreateTarget(strapi, user(7, "landkreis_user"), { municipality: 20, ownerUser: 55 });

    expect(target).toEqual({ status: 403, error: MESSAGES.notInDistrict });
    expect(userFindMany).not.toHaveBeenCalled();
  });

  test("a municipality that has no users yet: 400", async () => {
    const target = await resolveCreateTarget(strapi, user(7, "landkreis_user"), { municipality: 11, ownerUser: 55 });

    expect(target).toEqual({ status: 400, error: MESSAGES.noUsers });
  });

  test("an owner who is not a user of that municipality: 400", async () => {
    const target = await resolveCreateTarget(strapi, user(7, "landkreis_user"), { municipality: 10, ownerUser: 77 });

    expect(target).toEqual({ status: 400, error: MESSAGES.wrongOwner });
  });

  test("a missing owner: 400", async () => {
    const target = await resolveCreateTarget(strapi, user(8, "landkreis_leader"), { municipality: 10 });

    expect(target).toEqual({ status: 400, error: MESSAGES.wrongOwner });
  });
});

describe("resolveCreateTarget - district-level projects", () => {
  test.each([
    ["landkreis_user", 7],
    ["landkreis_leader", 8],
  ])("a %s without municipality creates in their own landkreis, body landkreis ignored", async (type, userId) => {
    const target = await resolveCreateTarget(strapi, user(userId, type), { landkreis: 99, ownerUser: 55, editors: [55] });

    expect(target).toEqual({
      municipalityId: null,
      landkreisId: 3,
      ownerId: userId,
      editorIds: [55],
      locationIds: [100, 101, 110],
    });
    expect(userFindMany).not.toHaveBeenCalled();
  });

  test("a district user without landkreis: 403", async () => {
    const target = await resolveCreateTarget(strapi, user(12, "landkreis_user"), {});

    expect(target).toEqual({ status: 403, error: MESSAGES.noLandkreis });
  });
});

describe("resolveCreateTarget - guests", () => {
  test("a guest creates in their location's municipality, limited to their location", async () => {
    const target = await resolveCreateTarget(strapi, user(9, "guest"), { municipality: 20, landkreis: 3 });

    expect(target).toEqual({
      municipalityId: 10,
      landkreisId: null,
      ownerId: 9,
      editorIds: [],
      locationIds: [100],
    });
  });

  test("a guest without location gets no allowed location (the Ort check then refuses)", async () => {
    const target = await resolveCreateTarget(strapi, user(404, "guest"), {});

    expect(target).toEqual({ municipalityId: null, landkreisId: null, ownerId: 404, editorIds: [], locationIds: [] });
  });
});

describe("resolveCreateTarget - editors chosen on the create form", () => {
  test("a district user creating for a municipality keeps themselves and adds the chosen editors, deduplicated", async () => {
    const target = await resolveCreateTarget(strapi, user(7, "landkreis_user"), {
      municipality: 10,
      ownerUser: 55,
      editors: [{ id: 60 }, 61, "62", { id: 7 }, 60],
    });

    expect(target.editorIds).toEqual([7, 60, 61, 62]);
  });

  test("a leader's chosen editors are kept", async () => {
    const target = await resolveCreateTarget(strapi, user(2, "leader"), { editors: [{ id: 60 }, 61] });

    expect(target.editorIds).toEqual([60, 61]);
  });

  test("a guest's chosen editors are kept", async () => {
    const target = await resolveCreateTarget(strapi, user(9, "guest"), { editors: [{ id: 60 }] });

    expect(target.editorIds).toEqual([60]);
  });

  test("junk editor entries are ignored", async () => {
    const target = await resolveCreateTarget(strapi, user(8, "landkreis_leader"), {
      editors: [null, undefined, "", "abc", {}, { id: null }, true, 1.5, -3, [], { id: 63 }],
    });

    expect(target.editorIds).toEqual([63]);
  });

  test("an editors value that is not a list is ignored", async () => {
    const target = await resolveCreateTarget(strapi, user(2, "leader"), { editors: "60" });

    expect(target.editorIds).toEqual([]);
  });

  test("an admin's editors are deduplicated", async () => {
    const target = await resolveCreateTarget(strapi, user(1, "admin"), { editors: [{ id: 30 }, 30, "30"] });

    expect(target.editorIds).toEqual([30]);
  });
});

describe("resolveCreateTarget - unknown roles", () => {
  test("a user without a known role: 403", async () => {
    const target = await resolveCreateTarget(strapi, { id: 2, role: null }, { municipality: 10 });

    expect(target).toEqual({ status: 403, error: MESSAGES.noMunicipality });
  });
});

describe("loadOwnAnchor", () => {
  test("returns the stored municipality and landkreis ids", async () => {
    expect(await loadOwnAnchor(strapi, 2)).toEqual({ municipalityId: 10, landkreisId: null });
    expect(await loadOwnAnchor(strapi, 7)).toEqual({ municipalityId: null, landkreisId: 3 });
  });

  test("a user without detail has no anchor", async () => {
    expect(await loadOwnAnchor(strapi, 404)).toEqual({ municipalityId: null, landkreisId: null });
  });
});

describe("create-target messages translate through t()", () => {
  const ctxFor = (language) => ({ request: { headers: { "accept-language": language } } });

  test("the no-users message resolves in German and English", () => {
    expect(t(ctxFor("de"), MESSAGES.noUsers)).toBe(
      "Diese Verwaltung hat noch keine Benutzer*innen. Ein Projekt kann erst angelegt werden, wenn es dort Benutzer*innen gibt."
    );
    expect(t(ctxFor("en-US"), MESSAGES.noUsers)).toBe(
      "This administration has no users yet. A project can only be created once it has users."
    );
  });

  test.each(Object.values(MESSAGES).concat("Der gewählte Ort liegt nicht in Ihrem Landkreis"))(
    "%s has an English translation",
    (message) => {
      expect(t(ctxFor("en"), message)).not.toBe(message);
    }
  );
});
