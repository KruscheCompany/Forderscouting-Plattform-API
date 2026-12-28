"use strict";

const { ROLES, isAdmin, isGuest, isMunicipalLeader } = require("../../utils/roles");
const { loadUserDetail, municipalityOfUser } = require("../../utils/scope-resolver");

const IDEA_UID = "api::guest-idea.guest-idea";
const MESSAGE_UID = "api::guest-idea-message.guest-idea-message";

const NO_IDEAS = Object.freeze({ id: Object.freeze({ $lt: 0 }) });

async function municipalityIdOf(strapi, user) {
  return municipalityOfUser(await loadUserDetail(strapi, user.id))?.id ?? null;
}

// The only place that decides which ideas a user may reach.
async function ideaFilterFor(strapi, user) {
  if (isAdmin(user)) return {};
  if (isGuest(user)) return { owner: { id: user.id } };
  if (isMunicipalLeader(user)) {
    const municipalityId = await municipalityIdOf(strapi, user);
    if (municipalityId) return { municipality: { id: municipalityId } };
  }
  return NO_IDEAS;
}

async function findIdeaFor(strapi, user, id, populate = {}) {
  const ideaId = Number(id);
  if (!Number.isInteger(ideaId) || ideaId <= 0) return null;
  const [idea] = await strapi.entityService.findMany(IDEA_UID, {
    filters: { $and: [{ id: ideaId }, await ideaFilterFor(strapi, user)] },
    populate,
  });
  return idea ?? null;
}

const leadersOf = (municipalityId) => ({
  role: { type: ROLES.LEADER },
  user_detail: { municipality: { id: municipalityId } },
});

// Without a leader nobody would see new ideas, so the switch alone is not enough.
async function isFeatureOn(strapi, municipalityId) {
  if (!municipalityId) return false;
  const municipality = await strapi.entityService.findOne("api::municipality.municipality", municipalityId, {
    fields: ["id", "guestIdeasEnabled"],
  });
  if (municipality?.guestIdeasEnabled !== true) return false;
  const leaders = await strapi.db
    .query("plugin::users-permissions.user")
    .count({ where: leadersOf(municipalityId) });
  return leaders > 0;
}

async function ideaIdOfFile(strapi, fileId) {
  const link = await strapi.db
    .connection("files_related_morphs")
    .where({ file_id: fileId, related_type: IDEA_UID })
    .first();
  return link?.related_id ?? null;
}

const isIdeaFile = async (strapi, fileId) => Boolean(await ideaIdOfFile(strapi, fileId));

// Files of anything but an idea are not restricted here.
async function mayOpenFile(strapi, userId, fileId) {
  const ideaId = await ideaIdOfFile(strapi, fileId);
  if (!ideaId) return true;
  const user = await strapi.db
    .query("plugin::users-permissions.user")
    .findOne({ where: { id: userId }, populate: { role: true } });
  return Boolean(user && !user.blocked && (await findIdeaFor(strapi, user, ideaId)));
}

module.exports = { IDEA_UID, MESSAGE_UID, municipalityIdOf, ideaFilterFor, findIdeaFor, leadersOf, isFeatureOn, isIdeaFile, mayOpenFile };
