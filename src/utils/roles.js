"use strict";

// Role types as Strapi derives them from the role name. The admin form calls
// the regular role "user"; its type is "authenticated".
const ROLES = {
  ADMIN: "admin",
  USER: "authenticated",
  LEADER: "leader",
  GUEST: "guest",
  DISTRICT_LEADER: "landkreis_leader",
  DISTRICT_USER: "landkreis_user",
};

const KNOWN_TYPES = Object.values(ROLES);

// Admin-form role name -> role type. Case-insensitive; spaces become
// underscores ("Landkreis Leader" -> "landkreis_leader"). Unknown -> null.
const roleTypeOf = (roleName) => {
  if (typeof roleName !== "string") return null;
  const normalized = roleName.trim().toLowerCase().replace(/\s+/g, "_");
  if (normalized === "user") return ROLES.USER;
  return KNOWN_TYPES.includes(normalized) ? normalized : null;
};

const typeOfUser = (user) => user?.role?.type ?? null;

const isAdmin = (user) => typeOfUser(user) === ROLES.ADMIN;
const isGuest = (user) => typeOfUser(user) === ROLES.GUEST;
const isMunicipalRole = (user) => [ROLES.USER, ROLES.LEADER].includes(typeOfUser(user));
const isMunicipalLeader = (user) => typeOfUser(user) === ROLES.LEADER;
const isDistrictRole = (user) =>
  [ROLES.DISTRICT_LEADER, ROLES.DISTRICT_USER].includes(typeOfUser(user));
const isDistrictLeader = (user) => typeOfUser(user) === ROLES.DISTRICT_LEADER;
const isAnyLeader = (user) => isMunicipalLeader(user) || isDistrictLeader(user);

// Admin creates any known role; a municipal leader only guests; nobody else.
const canCreateRole = (callerType, targetType) => {
  if (callerType === ROLES.ADMIN) return KNOWN_TYPES.includes(targetType);
  if (callerType === ROLES.LEADER) return targetType === ROLES.GUEST;
  return false;
};

// { [type]: id } for the roles that exist; missing roles are simply absent.
const findRoleIdsByType = async (strapi) => {
  const roles = await strapi.db
    .query("plugin::users-permissions.role")
    .findMany({ select: ["id", "type"] });
  return Object.fromEntries(roles.map((role) => [role.type, role.id]));
};

module.exports = {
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
};
