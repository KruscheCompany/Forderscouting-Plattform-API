"use strict";

/**
 * Filters of the project dashboard (table, stats, archive) by Landkreis and
 * Verwaltung. For non-admins the clauses are pushed next to the user's scope
 * clause, so they can only narrow what the user may see.
 */

const { isAdmin, isDistrictRole } = require("./roles");
const { loadOwnAnchor } = require("./project-create-target");
const { resolveScope } = require("./scope-resolver");

function parseIds(value) {
  if (value === null || value === undefined) return [];
  return [
    ...new Set(
      String(value)
        .split(",")
        .map((part) => Number(part.trim()))
        .filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];
}

const districtLevelClause = (landkreisId) => ({
  $and: [{ landkreis: { id: landkreisId } }, { municipality: { id: { $null: true } } }],
});

const wholeLandkreisClause = (landkreisId) => ({
  $or: [{ landkreis: { id: landkreisId } }, { municipality: { landkreise: { id: landkreisId } } }],
});

/**
 * @param {object} strapi
 * @param {object} user - ctx.state.user
 * @param {{ municipality?: string, districtLevel?: string, landkreis?: string }} [query]
 *   municipality: comma list of ids; districtLevel: a Landkreis id (district
 *   roles always get their own); landkreis: admin only.
 * @returns {Promise<object|null>} a clause for `$and`, or null for no filter
 */
async function levelFilterClause(strapi, user, query = {}) {
  const admin = isAdmin(user);
  if (!admin && !isDistrictRole(user)) return null;
  const { municipality, districtLevel, landkreis } = query || {};

  const entries = [];
  const municipalityIds = parseIds(municipality);
  if (municipalityIds.length > 0) entries.push({ municipality: { id: { $in: municipalityIds } } });

  if (parseIds(districtLevel).length > 0) {
    const landkreisId = admin
      ? parseIds(districtLevel)[0]
      : (await loadOwnAnchor(strapi, user.id)).landkreisId;
    if (landkreisId) entries.push(districtLevelClause(landkreisId));
  }

  const entriesClause = entries.length === 0 ? null : entries.length === 1 ? entries[0] : { $or: entries };
  const landkreisId = admin ? parseIds(landkreis)[0] : undefined;
  if (!landkreisId) return entriesClause;
  return entriesClause ? { $and: [wholeLandkreisClause(landkreisId), entriesClause] } : wholeLandkreisClause(landkreisId);
}

const MATCHES_NO_LIST = { id: { $null: true } };
const LIST_TYPES = ["landkreis", "municipality"];

function parseListTargets(value) {
  return String(value)
    .split(",")
    .map((part) => {
      const [type, rawId] = part.trim().split(":");
      const id = Number(rawId);
      return LIST_TYPES.includes(type) && Number.isInteger(id) && id > 0 ? { type, id } : null;
    })
    .filter(Boolean);
}

/**
 * Which priority lists the table's exclusion looks at: the table hides only
 * projects on the lists shown above it. Missing param (an old FE) and
 * municipal roles keep today's lookup of every list.
 *
 * @param {object} strapi
 * @param {object} user - ctx.state.user
 * @param {string} [prioritizedIn] - "landkreis:3,municipality:12"; "" for no list
 * @returns {Promise<object|null>} filters for the prioritized-project lookup, or null for all
 */
async function prioritizedListFilter(strapi, user, prioritizedIn) {
  if (prioritizedIn === undefined || prioritizedIn === null) return null;
  const admin = isAdmin(user);
  if (!admin && !isDistrictRole(user)) return null;

  let targets = parseListTargets(prioritizedIn);
  if (!admin && targets.length > 0) {
    // From the Landkreis, never resolveUserScope: a stray municipality on a
    // district user's profile would win there.
    const { landkreisId } = await loadOwnAnchor(strapi, user.id);
    const scope = landkreisId ? await resolveScope(strapi, { landkreisId }) : null;
    const municipalityIds = scope?.municipalityIds || [];
    targets = targets.filter(({ type, id }) =>
      type === "landkreis" ? id === landkreisId : municipalityIds.includes(id)
    );
  }
  if (targets.length === 0) return MATCHES_NO_LIST;
  return { $or: targets.map(({ type, id }) => ({ [type]: { id } })) };
}

module.exports = { levelFilterClause, parseIds, prioritizedListFilter };
