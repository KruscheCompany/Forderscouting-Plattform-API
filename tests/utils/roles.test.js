"use strict";

const {
  ROLES,
  roleTypeOf,
  typeOfUser,
  isAdmin,
  isGuest,
  isMunicipalRole,
  isMunicipalLeader,
  isDistrictRole,
  isDistrictLeader,
  isAnyLeader,
  canCreateRole,
  findRoleIdsByType,
} = require("../../src/utils/roles");

const ALL_TYPES = Object.values(ROLES);
const userOf = (type) => ({ id: 1, role: { type } });

describe("ROLES", () => {
  test("holds the six role types", () => {
    expect(ROLES).toEqual({
      ADMIN: "admin",
      USER: "authenticated",
      LEADER: "leader",
      GUEST: "guest",
      DISTRICT_LEADER: "landkreis_leader",
      DISTRICT_USER: "landkreis_user",
    });
  });
});

describe("roleTypeOf", () => {
  test.each([
    ["user", "authenticated"],
    ["User", "authenticated"],
    ["authenticated", "authenticated"],
    ["Leader", "leader"],
    ["Guest", "guest"],
    ["admin", "admin"],
    ["landkreis_leader", "landkreis_leader"],
    ["Landkreis Leader", "landkreis_leader"],
    ["landkreis_user", "landkreis_user"],
    ["Landkreis User", "landkreis_user"],
  ])("%s -> %s", (name, type) => {
    expect(roleTypeOf(name)).toBe(type);
  });

  test.each([["bogus"], [""], [undefined], [null], [42]])("unknown %p -> null", (name) => {
    expect(roleTypeOf(name)).toBeNull();
  });
});

describe("typeOfUser", () => {
  test("returns the role type", () => {
    expect(typeOfUser(userOf("leader"))).toBe("leader");
  });

  test.each([[undefined], [null], [{}], [{ role: null }], [{ role: {} }]])("%p -> null", (user) => {
    expect(typeOfUser(user)).toBeNull();
  });
});

describe("predicates", () => {
  const cases = {
    isAdmin: [isAdmin, ["admin"]],
    isGuest: [isGuest, ["guest"]],
    isMunicipalRole: [isMunicipalRole, ["authenticated", "leader"]],
    isMunicipalLeader: [isMunicipalLeader, ["leader"]],
    isDistrictRole: [isDistrictRole, ["landkreis_leader", "landkreis_user"]],
    isDistrictLeader: [isDistrictLeader, ["landkreis_leader"]],
    isAnyLeader: [isAnyLeader, ["leader", "landkreis_leader"]],
  };

  describe.each(Object.entries(cases))("%s", (name, [fn, trueFor]) => {
    test.each(ALL_TYPES)("type %s", (type) => {
      expect(fn(userOf(type))).toBe(trueFor.includes(type));
    });

    test.each([[undefined], [null], [{}]])("false for %p", (user) => {
      expect(fn(user)).toBe(false);
    });
  });
});

describe("canCreateRole", () => {
  test.each(ALL_TYPES)("admin may create %s", (target) => {
    expect(canCreateRole("admin", target)).toBe(true);
  });

  test("admin may not create an unknown type", () => {
    expect(canCreateRole("admin", "bogus")).toBe(false);
  });

  test("leader only creates guest", () => {
    expect(canCreateRole("leader", "guest")).toBe(true);
    expect(canCreateRole("leader", "admin")).toBe(false);
    expect(canCreateRole("leader", "leader")).toBe(false);
    expect(canCreateRole("leader", "authenticated")).toBe(false);
    expect(canCreateRole("leader", "landkreis_user")).toBe(false);
  });

  test.each(["authenticated", "guest", "landkreis_leader", "landkreis_user", "bogus", null, undefined])(
    "%p creates nothing",
    (caller) => {
      ALL_TYPES.forEach((target) => expect(canCreateRole(caller, target)).toBe(false));
    }
  );
});

describe("findRoleIdsByType", () => {
  test("maps type to id with a single query", async () => {
    const findMany = jest.fn().mockResolvedValue([{ id: 4, type: "leader" }]);
    const strapi = { db: { query: jest.fn().mockReturnValue({ findMany }) } };

    await expect(findRoleIdsByType(strapi)).resolves.toEqual({ leader: 4 });
    expect(strapi.db.query).toHaveBeenCalledTimes(1);
    expect(strapi.db.query).toHaveBeenCalledWith("plugin::users-permissions.role");
    expect(findMany).toHaveBeenCalledWith({ select: ["id", "type"] });
  });

  test("returns an empty map when there are no roles", async () => {
    const strapi = { db: { query: () => ({ findMany: async () => [] }) } };
    await expect(findRoleIdsByType(strapi)).resolves.toEqual({});
  });
});
