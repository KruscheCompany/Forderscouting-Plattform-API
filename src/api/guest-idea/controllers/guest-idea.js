"use strict";

const { t } = require("../../../utils/i18n");
const { isAdmin, isGuest, isMunicipalLeader } = require("../../../utils/roles");
const { loadUserDetail, municipalityOfUser } = require("../../../utils/scope-resolver");
const { IDEA_UID, MESSAGE_UID, ideaFilterFor, findIdeaFor, municipalityIdOf, isFeatureOn } = require("../access");
const { parseEditedVersion, parseIdea, parseKeepIds, checkFiles, parseDecision, parseReply } = require("../input");
const { presentListItem, presentIdea, contactOf } = require("../present");
const { storeFiles, removeFiles, removeTemporaryFiles } = require("../files");
const { notifyMunicipality, notifyGuest } = require("../notify");

const PAGE_SIZE = 20;
const OLDEST_FIRST = [{ createdAt: "asc" }, { id: "asc" }];
const NOT_ALLOWED = "Sie sind nicht berechtigt, diese Aktion durchzuführen";

const FULL = {
  financialPlan: { populate: { costAndFinance: true } },
  links: true,
  media: true,
  files: true,
  location: { fields: ["id", "title"] },
  municipality: { fields: ["id", "title"] },
  owner: {
    fields: ["id", "email", "username"],
    populate: { role: { fields: ["type"] }, user_detail: { fields: ["fullName", "phone", "preferences"] } },
  },
};

const idsOf = (records) => (records || []).map(({ id }) => id);
const now = () => new Date().toISOString();

const nameOf = (detail, user) => detail?.fullName || user.username;

const statusFilter = (status) => {
  if (status === "open") return [{ status: "open" }];
  if (status === "answered") return [{ status: { $ne: "open" } }];
  return [];
};

const unreadFlagOf = (user) => {
  if (isGuest(user)) return "unreadForGuest";
  return isMunicipalLeader(user) ? "unreadForMunicipality" : null;
};

module.exports = ({ strapi }) => {
  const idea = (user, id) => findIdeaFor(strapi, user, id, FULL);

  const answerWith = async (user, id) => {
    const found = await idea(user, id);
    const messages = await strapi.entityService.findMany(MESSAGE_UID, {
      filters: { idea: { id: found.id } },
      sort: OLDEST_FIRST,
      populate: { author: { fields: ["id"] } },
    });
    return presentIdea(found, messages, user);
  };

  // The messages the list needs: guests see answers and news, others which ideas were reopened by an edit.
  const historyOf = async (ideas, user) => {
    const isNeeded = isGuest(user)
      ? ({ status, unreadForGuest }) => status !== "open" || unreadForGuest
      : ({ status, contentVersion }) => status === "open" && contentVersion > 1;
    const ids = idsOf(ideas.filter(isNeeded));
    if (!ids.length) return () => [];
    const messages = await strapi.entityService.findMany(MESSAGE_UID, {
      filters: { idea: { id: { $in: ids } }, kind: { $in: isGuest(user) ? ["decision", "reply"] : ["decision", "edited"] } },
      populate: { idea: { fields: ["id"] } },
      sort: OLDEST_FIRST,
    });
    return ({ id }) => messages.filter((message) => message.idea.id === id);
  };

  const addMessage = async (user, ideaId, data) =>
    strapi.entityService.create(MESSAGE_UID, {
      data: {
        ...data,
        idea: ideaId,
        author: user.id,
        authorName: nameOf(await loadUserDetail(strapi, user.id), user),
        fromGuest: isGuest(user),
      },
    });

  // Runs `save` with the ids of the uploaded files and removes them again if it fails.
  const withUploads = async (files, save) => {
    const { stored, error } = await storeFiles(strapi, files);
    if (error) return { error };
    try {
      return { saved: await save({ media: idsOf(stored.media), files: idsOf(stored.files) }, stored) };
    } catch (failure) {
      await removeFiles(strapi, [...stored.media, ...stored.files]);
      throw failure;
    }
  };

  const writeIfVersion = async (id, contentVersion, data, seen = {}) => {
    const { count } = await strapi.db.query(IDEA_UID).updateMany({ where: { id, contentVersion, ...seen }, data });
    return count > 0;
  };

  /**
   * Saves an edit only if nobody changed the idea since `version`. The version
   * goes up before and after saving: before, so that a second edit is refused;
   * after, so that nobody can decide on a half-saved state they happened to load.
   */
  const saveAsNextVersion = async (id, version, data) => {
    if (!(await writeIfVersion(id, version, { contentVersion: version + 1 }))) return false;
    try {
      await strapi.entityService.update(IDEA_UID, id, { data });
    } catch (failure) {
      await writeIfVersion(id, version + 1, { contentVersion: version });
      throw failure;
    }
    await writeIfVersion(id, version + 1, { contentVersion: version + 2, status: "open" });
    return true;
  };

  const withoutTemporaryFiles = (action) => async (ctx) => {
    try {
      return await action(ctx);
    } finally {
      await removeTemporaryFiles(strapi, ctx.request.files);
    }
  };

  return {
    async find(ctx) {
      const { user } = ctx.state;
      const flag = unreadFlagOf(user);
      const { results, pagination } = await strapi.entityService.findPage(IDEA_UID, {
        filters: { $and: [await ideaFilterFor(strapi, user), ...statusFilter(ctx.query.status)] },
        sort: [...(flag ? [{ [flag]: "desc" }] : []), { lastActivityAt: "desc" }],
        populate: { location: FULL.location, media: true },
        page: Math.max(1, Number.parseInt(ctx.query.page, 10) || 1),
        pageSize: PAGE_SIZE,
      });
      const { page, pageSize, total } = pagination;
      const messagesOf = await historyOf(results, user);
      return {
        data: results.map((entry) => presentListItem(entry, user, messagesOf(entry))),
        meta: { pagination: { page, pageSize, total } },
      };
    },

    async summary(ctx) {
      const { user } = ctx.state;
      const filter = await ideaFilterFor(strapi, user);
      const count = (...clauses) => strapi.entityService.count(IDEA_UID, { filters: { $and: [filter, ...clauses] } });
      const hasIdeas = (await count()) > 0;
      if (isAdmin(user)) return { enabled: false, count: 0, hasIdeas };
      const waiting = isGuest(user)
        ? { unreadForGuest: true }
        : { $or: [{ status: "open" }, { unreadForMunicipality: true }] };
      return {
        enabled: await isFeatureOn(strapi, await municipalityIdOf(strapi, user)),
        count: await count(waiting),
        hasIdeas,
      };
    },

    async findOne(ctx) {
      const { user } = ctx.state;
      const found = await findIdeaFor(strapi, user, ctx.params.id);
      if (!found) return ctx.notFound(t(ctx, "guestIdeaNotFound"));
      return answerWith(user, found.id);
    },

    create: withoutTemporaryFiles(async (ctx) => {
      const { user } = ctx.state;
      if (!isGuest(user)) return ctx.forbidden(t(ctx, NOT_ALLOWED));

      const detail = await loadUserDetail(strapi, user.id);
      const municipalityId = municipalityOfUser(detail)?.id;
      if (!municipalityId) return ctx.forbidden(t(ctx, "guestIdeaNoLocation"));
      if (!(await isFeatureOn(strapi, municipalityId))) return ctx.forbidden(t(ctx, "guestIdeasDisabled"));

      const input = parseIdea(ctx.request.body);
      if (input.error) return ctx.badRequest(t(ctx, input.error));
      const files = checkFiles(ctx.request.files, 0);
      if (files.error) return ctx.badRequest(t(ctx, files.error));

      const { saved, error } = await withUploads(files, (uploaded) =>
        strapi.entityService.create(IDEA_UID, {
          data: {
            ...input.data,
            ...uploaded,
            status: "open",
            contentVersion: 1,
            unreadForMunicipality: true,
            unreadForGuest: false,
            lastActivityAt: now(),
            owner: user.id,
            ownerName: nameOf(detail, user),
            municipality: municipalityId,
            location: detail.assignedLocation.id,
          },
        })
      );
      if (error) return ctx.badRequest(t(ctx, error));

      notifyMunicipality(strapi, await idea(user, saved.id), "created");
      return answerWith(user, saved.id);
    }),

    update: withoutTemporaryFiles(async (ctx) => {
      const { user } = ctx.state;
      if (!isGuest(user)) return ctx.forbidden(t(ctx, NOT_ALLOWED));
      const current = await idea(user, ctx.params.id);
      if (!current) return ctx.notFound(t(ctx, "guestIdeaNotFound"));

      const input = parseIdea(ctx.request.body);
      if (input.error) return ctx.badRequest(t(ctx, input.error));

      const edited = parseEditedVersion(ctx.request.body);
      if (edited.error) return ctx.badRequest(t(ctx, edited.error));
      if (edited.contentVersion !== current.contentVersion) return ctx.conflict(t(ctx, "guestIdeaEditOutdated"));

      const keepIds = parseKeepIds(ctx.request.body);
      const isKept = (field) => (file) => keepIds[field].includes(file.id);
      const kept = {
        media: (current.media || []).filter(isKept("media")),
        files: (current.files || []).filter(isKept("files")),
      };
      const dropped = [...(current.media || []), ...(current.files || [])].filter(
        (file) => !kept.media.includes(file) && !kept.files.includes(file)
      );
      const files = checkFiles(ctx.request.files, kept.media.length + kept.files.length);
      if (files.error) return ctx.badRequest(t(ctx, files.error));

      const { error, saved } = await withUploads(files, async (uploaded, stored) => {
        const isSaved = await saveAsNextVersion(current.id, edited.contentVersion, {
          ...input.data,
          media: [...idsOf(kept.media), ...uploaded.media],
          files: [...idsOf(kept.files), ...uploaded.files],
          status: "open",
          unreadForMunicipality: true,
          lastActivityAt: now(),
        });
        if (!isSaved) await removeFiles(strapi, [...stored.media, ...stored.files]);
        return isSaved;
      });
      if (error) return ctx.badRequest(t(ctx, error));
      if (!saved) return ctx.conflict(t(ctx, "guestIdeaEditOutdated"));

      await addMessage(user, current.id, { kind: "edited" });
      notifyMunicipality(strapi, await idea(user, current.id), "edited");
      // The edit is saved: a file that cannot be deleted must not turn it into an error.
      await removeFiles(strapi, dropped).catch((failure) => strapi.log.error(failure));
      return answerWith(user, current.id);
    }),

    async reply(ctx) {
      const { user } = ctx.state;
      const current = await idea(user, ctx.params.id);
      if (!current) return ctx.notFound(t(ctx, "guestIdeaNotFound"));
      const { text, error } = parseReply(ctx.request.body);
      if (error) return ctx.badRequest(t(ctx, error));

      const message = await addMessage(user, current.id, { kind: "reply", text });
      await strapi.entityService.update(IDEA_UID, current.id, {
        data: { [isGuest(user) ? "unreadForMunicipality" : "unreadForGuest"]: true, lastActivityAt: now() },
      });
      if (isGuest(user)) notifyMunicipality(strapi, current, "guestReply", message);
      else notifyGuest(strapi, current, "leaderReply", message);
      return answerWith(user, current.id);
    },

    async markRead(ctx) {
      const { user } = ctx.state;
      const current = await findIdeaFor(strapi, user, ctx.params.id);
      if (!current) return ctx.notFound(t(ctx, "guestIdeaNotFound"));
      const flag = unreadFlagOf(user);
      if (flag && current[flag]) {
        await strapi.entityService.update(IDEA_UID, current.id, { data: { [flag]: false } });
      }
      return { ok: true };
    },

    async decide(ctx) {
      const { user } = ctx.state;
      if (!isAdmin(user) && !isMunicipalLeader(user)) return ctx.forbidden(t(ctx, NOT_ALLOWED));
      const current = await idea(user, ctx.params.id);
      if (!current) return ctx.notFound(t(ctx, "guestIdeaNotFound"));

      const { data, error } = parseDecision(ctx.request.body, { hasPhone: Boolean(contactOf(current)?.phone) });
      if (error) return ctx.badRequest(t(ctx, error));
      const { contentVersion, currentStatus, ...message } = data;

      // One conditional write, so neither an edit by the guest nor an answer by
      // someone else can slip in between a check and the decision.
      const isDecided = await writeIfVersion(current.id, contentVersion, {
        status: message.decision, unreadForGuest: true, lastActivityAt: now(),
      }, { status: currentStatus });
      if (!isDecided) return ctx.conflict(t(ctx, "guestIdeaOutdated"));

      const saved = await addMessage(user, current.id, { kind: "decision", ...message });
      notifyGuest(strapi, current, "decision", saved);
      return answerWith(user, current.id);
    },

    async updateSettings(ctx) {
      const { user } = ctx.state;
      const municipalityId = isMunicipalLeader(user) ? await municipalityIdOf(strapi, user) : null;
      if (!municipalityId) return ctx.forbidden(t(ctx, NOT_ALLOWED));
      const enabled = ctx.request.body?.enabled;
      if (typeof enabled !== "boolean") return ctx.badRequest(t(ctx, "invalidRequestData"));
      await strapi.entityService.update("api::municipality.municipality", municipalityId, {
        data: { guestIdeasEnabled: enabled },
      });
      return { enabled };
    },
  };
};
