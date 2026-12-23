"use strict";

/**
 * Where a new project goes and who owns it, decided from the creator's role
 * and stored anchor instead of from the request body. A client-supplied
 * municipality, landkreis or owner is only honoured for admins; district roles
 * may pick a municipality of their landkreis and one of its users as owner.
 * The editors chosen on the create form are kept for every role.
 */

const { resolveScope } = require("./scope-resolver");
const { ROLES, isAdmin, isGuest, isMunicipalRole, isDistrictRole } = require("./roles");

const MESSAGES = {
  NOT_IN_DISTRICT: "Diese Verwaltung gehört nicht zu Ihrem Landkreis",
  // A dot-free key: the translation sync re-nests keys on ".", and t() only
  // resolves flat keys. de.json holds the German text: "Diese Verwaltung hat
  // noch keine Benutzer*innen. Ein Projekt kann erst angelegt werden, wenn es
  // dort Benutzer*innen gibt."
  NO_MUNICIPALITY_USERS: "projectCreateNoMunicipalityUsers",
  WRONG_OWNER: "Bitte wählen Sie eine*n Benutzer*in dieser Verwaltung aus",
  NO_MUNICIPALITY: "Ihrem Konto ist keine Verwaltung zugewiesen",
  NO_LANDKREIS: "Ihrem Konto ist kein Landkreis zugewiesen",
  BOTH_LEVELS: "Ein Projekt kann nicht gleichzeitig einer Verwaltung und einem Landkreis zugeordnet werden",
};

const MUNICIPAL_OWNER_TYPES = [ROLES.USER, ROLES.LEADER];

// Lenient on purpose (unlike relation-id.js): the result is only used to look
// up and validate a target, and the controller links the validated ids itself.
// Accepts a bare id, a numeric string, `{ id }` or a `{ connect | set: [...] }` list.
function relationIdOf(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" || typeof value === "string") {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
  }
  if (typeof value !== "object" || Array.isArray(value)) return null;
  if (value.id !== null && value.id !== undefined) return relationIdOf(value.id);
  const listed = ["connect", "set"].map((key) => value[key]?.[0]).find(Boolean);
  return listed ? relationIdOf(listed) : null;
}

function relationIdsOf(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(relationIdOf).filter((id) => id !== null))];
}

const withEditors = (ids, data) => [...new Set([...ids, ...relationIdsOf(data.editors)])];

async function loadDetail(strapi, userId) {
  const details = await strapi.entityService.findMany("api::user-detail.user-detail", {
    filters: { user: { id: userId } },
    populate: {
      municipality: { fields: ["id"] },
      landkreis: { fields: ["id"] },
      assignedLocation: { fields: ["id"], populate: { municipality: { fields: ["id"] } } },
    },
  });
  return details?.[0] ?? null;
}

async function loadOwnAnchor(strapi, userId) {
  const detail = await loadDetail(strapi, userId);
  return {
    municipalityId: detail?.municipality?.id ?? null,
    landkreisId: detail?.landkreis?.id ?? null,
  };
}

const forbidden = (error) => ({ status: 403, error });
const badRequest = (error) => ({ status: 400, error });

async function municipalOwnerIds(strapi, municipalityId) {
  const users = await strapi.db.query("plugin::users-permissions.user").findMany({
    where: {
      role: { type: { $in: MUNICIPAL_OWNER_TYPES } },
      // A user whose `blocked` was never set (NULL) is not blocked.
      $or: [{ blocked: false }, { blocked: { $null: true } }],
      user_detail: { municipality: { id: municipalityId } },
    },
    select: ["id"],
  });
  return (users || []).map((u) => u.id);
}

async function districtTarget(strapi, user, data, detail) {
  const landkreisId = detail?.landkreis?.id;
  if (!landkreisId) return forbidden(MESSAGES.NO_LANDKREIS);
  const districtScope = await resolveScope(strapi, { landkreisId });
  if (!districtScope) return forbidden(MESSAGES.NO_LANDKREIS);

  const municipalityId = relationIdOf(data.municipality);
  if (municipalityId === null) {
    return {
      municipalityId: null,
      landkreisId,
      ownerId: user.id,
      editorIds: withEditors([], data),
      locationIds: districtScope.locationIds,
    };
  }

  if (!districtScope.municipalityIds.includes(municipalityId)) return forbidden(MESSAGES.NOT_IN_DISTRICT);

  const ownerIds = await municipalOwnerIds(strapi, municipalityId);
  if (ownerIds.length === 0) return badRequest(MESSAGES.NO_MUNICIPALITY_USERS);
  const ownerId = relationIdOf(data.ownerUser);
  if (ownerId === null || !ownerIds.includes(ownerId)) return badRequest(MESSAGES.WRONG_OWNER);

  const municipalityScope = await resolveScope(strapi, { municipalityId });
  return {
    municipalityId,
    landkreisId: null,
    ownerId,
    editorIds: withEditors([user.id], data),
    locationIds: municipalityScope?.locationIds ?? [],
  };
}

/**
 * @param {object} strapi
 * @param {object} user - ctx.state.user ({ id, role: { type } })
 * @param {object} data - the request body's `data`
 * @returns {Promise<{ municipalityId: number|null, landkreisId: number|null, ownerId: number,
 *   editorIds: number[], locationIds: number[]|null } | { status: 400|403, error: string }>}
 *   `locationIds` null means any Ort is allowed (admin). `error` is the German
 *   message, still to be translated.
 */
async function resolveCreateTarget(strapi, user, data = {}) {
  if (isAdmin(user)) {
    const municipalityId = relationIdOf(data.municipality);
    const landkreisId = relationIdOf(data.landkreis);
    if (municipalityId !== null && landkreisId !== null) return badRequest(MESSAGES.BOTH_LEVELS);
    return {
      municipalityId,
      landkreisId,
      ownerId: user.id,
      editorIds: relationIdsOf(data.editors),
      locationIds: null,
    };
  }

  const detail = await loadDetail(strapi, user.id);

  if (isDistrictRole(user)) return districtTarget(strapi, user, data, detail);

  if (isGuest(user)) {
    const location = detail?.assignedLocation;
    return {
      municipalityId: location?.municipality?.id ?? null,
      landkreisId: null,
      ownerId: user.id,
      editorIds: withEditors([], data),
      locationIds: location ? [location.id] : [],
    };
  }

  // Municipal roles, including old landkreis-only `authenticated` users, who
  // have no municipality to create in until they are moved to landkreis_user.
  const municipalityId = isMunicipalRole(user) ? detail?.municipality?.id : null;
  if (!municipalityId) return forbidden(MESSAGES.NO_MUNICIPALITY);
  const scope = await resolveScope(strapi, { municipalityId });
  if (!scope) return forbidden(MESSAGES.NO_MUNICIPALITY);
  return {
    municipalityId,
    landkreisId: null,
    ownerId: user.id,
    editorIds: withEditors([], data),
    locationIds: scope.locationIds,
  };
}

module.exports = { resolveCreateTarget, loadOwnAnchor, municipalOwnerIds };
