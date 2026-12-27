"use strict";

const { t } = require("../../../utils/i18n");
const { emitToUser } = require("../../../utils/socket");
const { buildEmailHtml, escapeHtml } = require("../../../utils/email-template");
const {
  resolveUserScope,
  municipalityOfUser,
  projectScopeClause,
  isProjectInScope,
  NO_PROJECTS,
} = require("../../../utils/scope-resolver");
const {
  ROLES,
  isAdmin: isAdminUser,
  isGuest: isGuestUser,
  isAnyLeader,
  isDistrictRole,
  isDistrictLeader,
} = require("../../../utils/roles");
const { resolveCreateTarget, loadOwnAnchor } = require("../../../utils/project-create-target");
const { levelFilterClause, prioritizedListFilter } = require("../../../utils/dashboard-filters");
const { auditLog } = require("../../../utils/audit-log");
const { planSums } = require("../../../utils/financial-plan");
const { buildOverview, buildCategoryBars, buildProjectList } = require("../../../utils/region-dashboard");
const { PROJECT_STATUSES, COUNTED_FILTER, isApproved, isCounted } = require("../../../utils/project-status");
const { ApplicationError } = require("@strapi/utils").errors;
const { createCoreController } = require("@strapi/strapi").factories;

// A legacy free-text Ort that was never linked to a location record reaches
// the API as `{ id: null }`, which Strapi cannot connect and turns into a 500.
function hasLocation(location) {
  if (location === null || location === undefined || location === "") return false;
  if (typeof location !== "object") return true;
  if (location.id !== null && location.id !== undefined) return true;
  return ["connect", "set"].some((key) => Array.isArray(location[key]) && location[key].length > 0);
}

function locationIdOf(location) {
  if (location === null || location === undefined || location === "") return null;
  if (typeof location !== "object") return Number(location);
  if (location.id !== null && location.id !== undefined) return Number(location.id);
  const listed = ["connect", "set"].map((key) => location[key]?.[0]).find(Boolean);
  return listed ? Number(listed.id ?? listed) : null;
}

// Strapi drops a relation from a request body when the caller's role may not
// `find` the target type, and authenticated users and leaders may only use the
// scoped findByMunicipality action. The Ort is therefore taken out of the body
// and linked by the controller once it is checked against the user's own scope.
//
// `allowedLocationIds` (create) are the Orte of the project's target; null
// allows any. Left out (update), the user's own scope decides.
async function takeLocationFromBody(
  strapi,
  ctx,
  { projectId, allowedLocationIds, outsideMessage = "Der gewählte Ort liegt nicht in Ihrer Verwaltung" } = {}
) {
  const data = ctx.request.body.data;
  const locationId = locationIdOf(data.location);
  delete data.location;
  if (locationId === null) return { locationId: null };
  if (isAdminUser(ctx.state.user) || allowedLocationIds === null) return { locationId };

  if (projectId) {
    const stored = await strapi.db
      .query("api::project.project")
      .findOne({ where: { id: projectId }, populate: { location: { select: ["id"] } } });
    if (stored?.location?.id === locationId) return { locationId: null };
  }
  const allowed =
    allowedLocationIds !== undefined
      ? allowedLocationIds
      : (await resolveUserScope(strapi, ctx.state.user.id))?.locationIds;
  if (!allowed?.includes(locationId)) {
    return { error: t(ctx, outsideMessage) };
  }
  return { locationId };
}

async function linkLocation(strapi, projectId, locationId) {
  if (locationId === null || locationId === undefined) return;
  await strapi.entityService.update("api::project.project", projectId, { data: { location: locationId } });
}

// Fields of a new project that only the server decides. They are kept off the
// body (Strapi may drop the relations anyway, see above) and linked after create.
const CREATE_TARGET_FIELDS = ["owner", "municipality", "landkreis", "editors", "ownerUser"];

// Read back after linking, so the create response carries them.
const LINKED_POPULATE = {
  owner: { fields: ["username"] },
  municipality: { fields: ["title"] },
  landkreis: { fields: ["title"] },
  location: { fields: ["title"] },
};

// Links the target and returns the project with LINKED_POPULATE. If linking
// fails, the half-made project (no owner, no municipality) is deleted on a
// best-effort basis and the original error is rethrown.
async function linkCreateTarget(strapi, projectId, target, locationId) {
  if (projectId === null || projectId === undefined) return null;
  const data = {
    owner: target.ownerId,
    municipality: target.municipalityId,
    landkreis: target.landkreisId,
    editors: target.editorIds,
  };
  if (locationId !== null && locationId !== undefined) data.location = locationId;
  try {
    return await strapi.entityService.update("api::project.project", projectId, {
      data,
      populate: LINKED_POPULATE,
    });
  } catch (linkError) {
    strapi.log.error(`project create: linking project ${projectId} failed, deleting it: ${linkError.message}`);
    try {
      await strapi.entityService.delete("api::project.project", projectId);
    } catch (cleanupError) {
      strapi.log.error(`project create: could not delete unlinked project ${projectId}: ${cleanupError.message}`);
    }
    throw linkError;
  }
}

// A populated relation in the create response's format: `{ data: { id, attributes } }`
// when the response uses attributes (Strapi's default), else the plain record.
function asResponseRelation(record, withAttributes) {
  if (!withAttributes) return record ?? null;
  if (!record) return { data: null };
  const { id, ...attributes } = record;
  return { data: { id, attributes } };
}

function withLinkedRelations(entity, linked) {
  if (!linked || !entity?.data) return entity;
  const withAttributes = Boolean(entity.data.attributes);
  const target = withAttributes ? entity.data.attributes : entity.data;
  Object.keys(LINKED_POPULATE).forEach((field) => {
    target[field] = asResponseRelation(linked[field], withAttributes);
  });
  return entity;
}

// An admin can reject (delete) a pending tag while a project form that still
// holds it is open; Strapi would then refuse the whole save over that one tag.
async function dropMissingTags(strapi, data) {
  const tags = data?.tags;
  if (!Array.isArray(tags) || tags.length === 0) return;
  const idOf = (tag) => (tag && typeof tag === "object" ? tag.id : tag);
  const ids = tags.map(idOf).filter((id) => id !== null && id !== undefined);
  if (ids.length === 0) return;
  const existing = await strapi.db.query("api::tag.tag").findMany({
    where: { id: { $in: ids } },
    select: ["id"],
  });
  const existingIds = new Set(existing.map((tag) => String(tag.id)));
  data.tags = tags.filter((tag) => existingIds.has(String(idOf(tag))));
}

const REMOVED_VISIBILITY = "only for me";

// findOne returns the project, or whatever ctx.forbidden() returned when the
// user may not see it (undefined in Strapi, a stub object in tests).
const isProjectRecord = (value) =>
  Boolean(value) && typeof value === "object" && value.id !== null && value.id !== undefined;

// A copy is a new project idea: the original's application and its outcome
// must not count a second time.
const COPY_STARTS_WITHOUT = ["status", "projectStatus", "sentToFundingAt", "grantNoticeAt"];

module.exports = createCoreController("api::project.project", ({ strapi }) => ({
  async find(ctx) {
    const userId = ctx.state.user.id;
    const filters = {
      $or: [
        { owner: { id: userId } },
        { editors: { id: userId } },
        { readers: { id: userId } },
        { visibility: "listed only" },
        { visibility: "all users" },
      ],
      $and: [
        {
          $or: [
            { published: true },
            { $and: [{ published: false }, { owner: { id: userId } }] },
          ],
        },
        { archived: false },
      ],
    };
    this._applyScope(filters, await projectScopeClause(strapi, ctx.state.user));

    return await strapi.entityService.findMany("api::project.project", {
      fields: [
        "title",
        "visibility",
        "published",
        "plannedStart",
        "plannedEnd",
        "status",
        "projectStatus",
        "updatedAt",
        "applicationProcessSteps",
        "fundingMatches",
      ],
      filters,
      populate: {
        owner: {
          fields: ["username"],
          populate: {
            user_detail: {
              fields: ["fullName", "location"],
              populate: { municipality: { fields: ["title"] } },
            },
          },
        },
        categories: { fields: ["title"] },
        editors: { fields: ["username"] },
        readers: { fields: ["username"] },
        tags: { fields: ["title", "status", "source"] },
        municipality: { fields: ["title", "id"] },
        landkreis: { fields: ["id", "title"] },
        info: "*",
      },
    });
  },
  async findOne(ctx) {
    let filters = {
      $or: [
        {
          owner: { id: ctx.state.user.id },
        },
        {
          editors: { id: ctx.state.user.id },
        },
        {
          readers: { id: ctx.state.user.id },
        },
        {
          visibility: "all users",
        },
      ],
      $and: [
        {
          $or: [
            {
              published: true,
            },
            {
              $and: [
                {
                  published: false,
                },
                {
                  owner: { id: ctx.state.user.id },
                },
              ],
            },
          ],
        },
        {
          archived: false,
        },
      ],
      id: ctx.params.id,
    };
    if (isAdminUser(ctx.state.user)) {
      filters = { id: ctx.params.id };
    } else {
      this._applyScope(filters, await projectScopeClause(strapi, ctx.state.user));
    }

    var entry = await strapi.entityService.findMany("api::project.project", {
      populate: {
        owner: { fields: ["username"], populate: { user_detail: { fields: ["id"] } } },
        editors: { fields: ["username"] },
        readers: { fields: ["username"] },
        categories: { fields: ["title"] },
        tags: { fields: ["title", "status", "source"] },
        info: "*",
        details: "*",
        links: "*",
        media: "*",
        files: "*",
        applicationDecisionFiles: "*",
        fundingGuideline: { fields: ["title"], populate: { info: { fields: ["email"] } } },
        municipality: { fields: ["title", "verwaltungssitz", "financeContactEmail", "personnelContactEmail"] },
        landkreis: { fields: ["id", "title"] },
        location: { fields: ["id", "title"] },
        financialPlan: { fields: ["description"], populate: { costAndFinance: "*" } },
      },
      filters,
    });
    if (entry.length == 0)
      return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Projektdetails anzuzeigen"));
    entry = entry[0];
    const count = await strapi.db.query("api::project.project").count({
      where: {
        dupFrom: entry.id,
      },
    });
    entry.duplications = count;
    const contactInfo = entry.owner?.user_detail
      ? await strapi
          .controller("api::user-detail.user-detail")
          .getContactPersonInfo(ctx, entry.owner.user_detail.id)
      : {};
    contactInfo.location = entry.info?.location ?? null;
    entry.info = contactInfo;
    if (entry.owner?.id == ctx.state.user.id) return this.getRequests(entry);
    else return entry;
  },
  async create(ctx) {
    const user = ctx.state.user;
    const data = ctx.request.body?.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return ctx.badRequest(t(ctx, "invalidRequestData"));
    }
    if (data.visibility === REMOVED_VISIBILITY) {
      return ctx.badRequest(t(ctx, "projectVisibilityOnlyForMeRemoved"));
    }
    // Only admins and district roles can create a district-level project,
    // which needs no Ort; everyone else is refused before any lookup.
    const mayBeDistrictLevel = isAdminUser(user) || isDistrictRole(user);
    if (!mayBeDistrictLevel && !hasLocation(data.location)) {
      return ctx.badRequest(t(ctx, "Bitte wählen Sie einen Ort aus"));
    }
    const target = await resolveCreateTarget(strapi, user, data);
    if (target.error) {
      const message = t(ctx, target.error);
      return target.status === 400 ? ctx.badRequest(message) : ctx.forbidden(message);
    }
    const districtLevel = Boolean(target.landkreisId) && !target.municipalityId;
    if (!districtLevel && !hasLocation(data.location)) {
      return ctx.badRequest(t(ctx, "Bitte wählen Sie einen Ort aus"));
    }
    CREATE_TARGET_FIELDS.forEach((field) => delete data[field]);
    await dropMissingTags(strapi, data);
    const { locationId, error } = await takeLocationFromBody(strapi, ctx, {
      allowedLocationIds: target.locationIds,
      ...(districtLevel && { outsideMessage: "Der gewählte Ort liegt nicht in Ihrem Landkreis" }),
    });
    if (error) return ctx.forbidden(error);
    const entity = await super.create(ctx);
    const linked = await linkCreateTarget(strapi, entity?.data?.id, target, locationId);
    return withLinkedRelations(entity, linked);
  },
  async update(ctx) {
    delete ctx.request.body.data.owner;
    if (ctx.request.body.data.visibility === REMOVED_VISIBILITY) {
      return ctx.badRequest(t(ctx, "projectVisibilityOnlyForMeRemoved"));
    }
    if (
      Object.prototype.hasOwnProperty.call(ctx.request.body.data, "location") &&
      !hasLocation(ctx.request.body.data.location)
    ) {
      return ctx.badRequest(t(ctx, "Bitte wählen Sie einen Ort aus"));
    }
    if (ctx.request.body.data.projectStatus) {
      const stored = await strapi.db
        .query("api::project.project")
        .findOne({ where: { id: ctx.params.id }, select: ["status"] });
      const sentStatus = ctx.request.body.data.status;
      const effectiveStatus = sentStatus !== undefined ? sentStatus : stored && stored.status;
      if (!effectiveStatus) {
        return ctx.badRequest(
          t(ctx, "projectStatusNeedsApplicationStatus")
        );
      }
    }
    await dropMissingTags(strapi, ctx.request.body.data);
    const user = ctx.state.user;
    const isAdmin = isAdminUser(user);
    if (!isAdmin) {
      delete ctx.request.body.data.municipality;
      delete ctx.request.body.data.landkreis;
    }
    let locationId = null;
    if (Object.prototype.hasOwnProperty.call(ctx.request.body.data, "location")) {
      const taken = await takeLocationFromBody(strapi, ctx, { projectId: ctx.params.id });
      if (taken.error) return ctx.forbidden(taken.error);
      locationId = taken.locationId;
    }
    let isArchiveChange = Object.prototype.hasOwnProperty.call(
      ctx.request.body.data,
      "archived"
    );

    // The edit form sends the whole loaded project back, `archived` included.
    // An unchanged value is not an archive action, for leaders neither: their
    // ordinary edits must still go through the owner/editor check below.
    if (isArchiveChange && !isAdmin) {
      const stored = await strapi.db
        .query("api::project.project")
        .findOne({ where: { id: ctx.params.id }, select: ["archived"] });
      if (stored && Boolean(stored.archived) === Boolean(ctx.request.body.data.archived)) {
        delete ctx.request.body.data.archived;
        isArchiveChange = false;
      }
    }

    if (isArchiveChange && !isAdmin) {
      if (!isAnyLeader(user)) {
        auditLog(strapi, ctx, "project.archive", {
          projectId: ctx.params.id,
          result: "denied",
          reason: "not-leader",
        });
        return ctx.forbidden(t(ctx, "projectArchiveLeaderOnly"));
      }
      // A municipal leader archives projects of their municipality, a district
      // leader the district-level projects of their landkreis.
      const archiveScope = await this._archiveScopeFilter(user);
      if (!archiveScope) {
        auditLog(strapi, ctx, "project.archive", {
          projectId: ctx.params.id,
          result: "denied",
          reason: isDistrictLeader(user) ? "no-landkreis-scope" : "no-municipality-scope",
        });
        return ctx.forbidden(t(ctx, "projectArchiveNoMunicipalityAssigned"));
      }
      const entry = await strapi.entityService.findMany(
        "api::project.project",
        {
          filters: {
            id: ctx.params.id,
            ...archiveScope,
          },
        }
      );
      if (entry.length === 0) {
        auditLog(strapi, ctx, "project.archive", {
          projectId: ctx.params.id,
          result: "denied",
          reason: "outside-scope",
        });
        return ctx.forbidden(t(ctx, "projectArchiveForbidden"));
      }
      auditLog(strapi, ctx, "project.archive", {
        projectId: ctx.params.id,
        result: "allowed",
        reason: "leader",
        archived: ctx.request.body.data.archived,
      });
      // Archive rights don't include edit rights: a leader who isn't owner or
      // editor may change only `archived`.
      const mayEdit = await strapi.entityService.findMany("api::project.project", {
        fields: ["id"],
        filters: await this._editFilters(user, ctx.params.id),
      });
      if (mayEdit.length === 0) {
        ctx.request.body.data = { archived: ctx.request.body.data.archived };
        locationId = null;
      }
      if (ctx.request.body.data.archived === true) {
        await this._cascadeDeletePrioritizedEntry(ctx.params.id);
      }
      const updated = await super.update(ctx);
      await linkLocation(strapi, ctx.params.id, locationId);
      return updated;
    }

    const filters = isAdmin ? { id: ctx.params.id } : await this._editFilters(user, ctx.params.id);
    var entry = await strapi.entityService.findMany("api::project.project", {
      populate: {
        owner: { fields: ["username"] },
      },
      filters,
    });
    if (entry.length == 0) {
      auditLog(strapi, ctx, "project.update", {
        projectId: ctx.params.id,
        result: "denied",
        reason: "no-match",
      });
      return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Projektdetails zu bearbeiten"));
    } else {
      auditLog(strapi, ctx, "project.update", {
        projectId: ctx.params.id,
        result: "allowed",
        reason: isAdmin ? "admin" : "owner-or-editor",
      });
      if (isArchiveChange && ctx.request.body.data.archived === true) {
        await this._cascadeDeletePrioritizedEntry(ctx.params.id);
      }
      const updated = await super.update(ctx);
      await linkLocation(strapi, ctx.params.id, locationId);
      return updated;
    }
  },
  async delete(ctx) {
    if (ctx.state.user.role.type == "admin") {
      await this._cascadeDeletePrioritizedEntry(ctx.params.id);
      return await super.delete(ctx);
    }
    const filters = { id: ctx.params.id, owner: { id: ctx.state.user.id } };
    this._applyScope(filters, await projectScopeClause(strapi, ctx.state.user));
    var entry = await strapi.entityService.findMany("api::project.project", {
      populate: {
        owner: { fields: ["username"] },
      },
      filters,
    });
    if (entry.length == 0)
      return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, dieses Projekt zu löschen"));
    await this._cascadeDeletePrioritizedEntry(ctx.params.id);
    return await super.delete(ctx);
  },
  async getRequests(entry) {
    const requests = await strapi.entityService.findMany(
      "api::request.request",
      {
        fields: ["approved"],
        filters: {
          approved: false,
          project: { id: entry.id },
        },
        populate: {
          user: { fields: "username" },
          project: { fields: ["title"] },
        },
      }
    );
    entry.requests = requests;
    return entry;
  },
  async count(where) {
    const condition = { archived: false, ...where };
    return await strapi.db.query("api::project.project").count({
      where: condition,
    });
  },
  async countArchived() {
    return await strapi.db.query("api::project.project").count({
      where: {
        archived: true,
      },
    });
  },
  async findArchived(ctx) {
    const isAdmin = isAdminUser(ctx.state.user);
    const isLeader = isAnyLeader(ctx.state.user);

    const {
      status,
      investive: detailsInvestive,
      categories,
      tags,
      search,
      location,
      applicationStep,
    } = ctx.query;

    const filters =
      isAdmin || isLeader
        ? { archived: true }
        : this._buildBaseFilters(ctx.state.user, { archived: true });
    if (!isAdmin) {
      const clause = await projectScopeClause(strapi, ctx.state.user);
      if (clause === NO_PROJECTS) {
        return ctx.forbidden(t(ctx, "projectArchivedNoMunicipalityAssigned"));
      }
      this._applyScope(filters, clause);
    }

    this._applyScope(filters, await levelFilterClause(strapi, ctx.state.user, ctx.query));
    this._applyCustomFilters(filters, {
      status,
      detailsInvestive,
      categories,
      tags,
      search,
      location,
    });

    const entries = await this._findArchivedEntries(filters);

    if (!applicationStep) {
      return entries;
    }

    const stepNames = applicationStep.includes(',')
      ? applicationStep.split(',').filter(Boolean)
      : [applicationStep];
    const stepOrder = ['aiFundingCheck', 'projectDevelopment', 'application'];

    return entries.filter((project) => {
      if (!project.applicationProcessSteps || !Array.isArray(project.applicationProcessSteps)) {
        return false;
      }

      return stepNames.some((targetStepName) => {
        const targetStepIndex = stepOrder.indexOf(targetStepName);
        if (targetStepIndex === -1) return false;

        const targetStep = project.applicationProcessSteps.find((step) => step.name === targetStepName);
        if (!targetStep || !targetStep.done) return false;

        for (let i = targetStepIndex + 1; i < stepOrder.length; i++) {
          const subsequentStep = project.applicationProcessSteps.find((step) => step.name === stepOrder[i]);
          if (subsequentStep && subsequentStep.done) return false;
        }

        return true;
      });
    });
  },
  async _findArchivedEntries(filters) {
    const entries = await strapi.entityService.findMany(
      "api::project.project",
      {
        fields: [
          "title",
          "plannedStart",
          "plannedEnd",
          "updatedAt",
          "status",
          "projectStatus",
          "applicationProcessSteps",
          "fundingMatches",
        ],
        sort: { updatedAt: "desc" },
        filters,
        populate: {
          owner: {
            fields: ["username"],
            populate: {
              user_detail: {
                fields: ["fullName"],
                populate: { municipality: { fields: ["title"] }, landkreis: { fields: ["title"] } },
              },
            },
          },
          categories: { fields: ["title"] },
          editors: { fields: ["username"] },
          readers: { fields: ["username"] },
          tags: { fields: ["title", "status", "source"] },
          municipality: { fields: ["title", "id"] },
          landkreis: { fields: ["id", "title"] },
          info: { fields: ["location"] },
        },
      }
    );
    return entries;
  },
  /**
   * API-token-only endpoint for external systems: lists all non-archived
   * projects with the same fields used for AI funding-match/questions
   * (see src/api/funding/controllers/funding.js proxyMatchFunding).
   */
  async listForScouting(ctx) {
    try {
      const parsedPage = Math.max(parseInt(ctx.query.page, 10) || 1, 1);
      const parsedPageSize = Math.min(
        Math.max(parseInt(ctx.query.pageSize, 10) || 100, 1),
        100
      );

      const [entries, total] = await Promise.all([
        strapi.entityService.findMany("api::project.project", {
          filters: { archived: false },
          fields: ["id", "title"],
          sort: { id: "asc" },
          start: (parsedPage - 1) * parsedPageSize,
          limit: parsedPageSize,
          populate: {
            details: {
              fields: [
                "startingCondition",
                "goals",
                "content",
                "valuesAndBenefits",
              ],
            },
            financialPlan: {
              fields: ["description"],
              populate: { costAndFinance: true },
            },
          },
        }),
        strapi.db.query("api::project.project").count({
          where: { archived: false },
        }),
      ]);

      const data = entries.map((project) => {
        const details = project.details || {};
        const financialPlan = project.financialPlan || {};
        const finances = `${financialPlan.description || ""} ${(
          financialPlan.costAndFinance || []
        )
          .map((item) => `${item.title}: ${item.value} Euro`)
          .join(", ")}`.trim();

        return {
          id: project.id,
          title: project.title,
          startingCondition: details.startingCondition || "",
          goals: details.goals || "",
          content: details.content || "",
          valuesAndBenefits: details.valuesAndBenefits || "",
          finances,
        };
      });

      return {
        data,
        meta: {
          pagination: {
            page: parsedPage,
            pageSize: parsedPageSize,
            total,
            pageCount: Math.ceil(total / parsedPageSize),
          },
        },
      };
    } catch (error) {
      strapi.log.error(error);
      ctx.throw(500, t(ctx, "internalError"));
    }
  },
  async publicFind() {
    const entries = await strapi.entityService.findMany(
      "api::project.project",
      {
        fields: ["title"],
        filters: {
          $or: [
            {
              visibility: "all users",
            },
            {
              visibility: "listed only",
            },
          ],
          published: true,
          archived: false,
        },
        populate: {
          categories: { fields: ["title"] },
        },
      }
    );
    return entries;
  },
  // Throws on any failure so the request controller keeps the request and
  // sends no acceptance mail.
  async duplicateProjectFromRequest(ctx, request) {
    const unavailable = () => {
      throw new ApplicationError(t(ctx, "projectDuplicateUnavailable"));
    };
    const project = await this.findOne({
      state: { user: ctx.state.user },
      params: { id: request.project.id },
      request: ctx.request,
      forbidden: unavailable,
      notFound: unavailable,
    });
    if (!isProjectRecord(project)) unavailable();
    return await this.duplicateProject(ctx, { ...request, project });
  },
  async duplicateProjectDirectly(ctx) {
    var userInfo = await strapi
      .controller("api::user-detail.user-detail")
      .find(ctx);
    var payload = {
      user: {
        id: ctx.state.user.id,
        role: ctx.state.user.role,
        user_detail: userInfo,
      },
    };
    var project = await this.findOne(ctx);
    if (!isProjectRecord(project)) {
      return ctx.forbidden(t(ctx, "Sie können diese Projektidee nicht duplizieren"));
    }
    payload.project = project;
    if (
      project.visibility == "all users" ||
      project.owner?.id == ctx.state.user.id
    )
      return await this.duplicateProject(ctx, payload);
    else
      return ctx.forbidden(t(ctx, "Sie können diese Projektidee nicht duplizieren"));
  },
  async duplicateProject(ctx, payload) {
    var project = payload.project;
    var projectID = payload.project.id;
    const original = {
      municipalityId: project.municipality?.id ?? null,
      landkreisId: project.landkreis?.id ?? null,
      locationId: project.location?.id ?? null,
    };
    project.title =
      `[Duplikat][${payload.user.user_detail.fullName}] ` + project.title;
    project.published = false;
    project.visibility = "listed only";
    project.archived = false;
    project.owner = payload.user.id;
    const isAdmin = payload.user.role?.type === "admin";
    const ownMunicipality = isAdmin
      ? null
      : municipalityOfUser({
          ...payload.user.user_detail,
          roleType: payload.user.role?.type,
        });
    // District roles: the copy becomes a district-level project of their own
    // landkreis, read from the stored profile (the payload's user detail is
    // not always populated with it).
    //
    // TRANSITIONAL: an old landkreis-only `authenticated` user (no stored
    // municipality, a landkreis) is treated like a district user, matching the
    // read scope projectScopeClause gives them. Remove together with that.
    let districtLandkreisId = null;
    let districtCopy = isDistrictRole(payload.user);
    if (districtCopy) {
      districtLandkreisId = (await loadOwnAnchor(strapi, payload.user.id)).landkreisId;
    } else if (payload.user.role?.type === ROLES.USER && !ownMunicipality) {
      const anchor = await loadOwnAnchor(strapi, payload.user.id);
      if (!anchor.municipalityId && anchor.landkreisId) {
        districtCopy = true;
        districtLandkreisId = anchor.landkreisId;
      }
    }
    if (isAdmin) {
      // Admins have no anchor: the copy stays where the original is.
      project.municipality = project.municipality?.id ?? null;
      project.landkreis = project.landkreis?.id ?? null;
    } else {
      // Municipal roles and guests: the copy goes to their own municipality.
      // District roles: set after filterObject below, which drops nulls.
      project.municipality = !districtCopy && ownMunicipality ? ownMunicipality.id : null;
      delete project.landkreis;
    }
    var keys = [
      "createdAt",
      "updatedAt",
      "editors",
      "readers",
      "media",
      "files",
      "id",
      "requests",
    ];
    var except = ["categories", "tags", "fundingGuideline"];
    var project = await this.filterObject(project, keys, except);
    project.dupFrom = { id: projectID };
    if (districtCopy) {
      project.municipality = null;
      project.landkreis = districtLandkreisId;
    }
    // Set here and not in `keys`, which also reach into nested objects.
    COPY_STARTS_WITHOUT.forEach((field) => delete project[field]);
    const staysInPlace =
      (project.municipality ?? null) === original.municipalityId &&
      (project.landkreis ?? null) === original.landkreisId;
    if (staysInPlace && original.locationId) project.location = original.locationId;
    else delete project.location;
    if (!staysInPlace) delete project.info?.location;
    return await strapi.entityService.create("api::project.project", {
      data: project,
    });
  },
  async totalDuplications() {
    return await strapi.db.query("api::project.project").count({
      where: {
        dupFrom: {
          id: {
            $notNull: true,
          },
        },
      },
    });
  },
  async filterObject(obj, keys, except) {
    for (var i in obj) {
      if (!obj.hasOwnProperty(i) || except.includes(i)) continue;
      if (
        obj[i] != null &&
        typeof obj[i] == "object" &&
        !Array.isArray(obj[i])
      ) {
        await this.filterObject(obj[i], keys, except);
      } else if (keys.includes(i) || obj[i] == null) {
        delete obj[i];
      } else if (Array.isArray(obj[i])) {
        for (const ele of obj[i]) {
          await this.filterObject(ele, keys, except);
        }
      }
    }
    return obj;
  },
  async hasEditRole(ctx) {
    const project = await this.findOne(ctx);
    if (!isProjectRecord(project)) return false;
    const userId = ctx.state.user.id;
    return (
      (project.editors || []).some((editor) => (editor?.id ?? editor) == userId) ||
      project.owner?.id == userId
    );
  },
  async projectDashboardStat(ctx) {
    try {
      const {
        status: statusParam,
        investive: detailsInvestive,
        categories,
        tags,
        search,
        location,
        applicationStep,
      } = ctx.query;

      const baseFilters = this._buildBaseFilters(ctx.state.user);
      const isAdmin = isAdminUser(ctx.state.user);

      if (!isAdmin) {
        const clause = await projectScopeClause(strapi, ctx.state.user);
        if (clause === NO_PROJECTS) {
          return ctx.forbidden(t(ctx, "projectsNoMunicipalityAssigned"));
        }
        this._applyScope(baseFilters, clause);
      }

      // applicationStep is filtered in JS after fetch (Strapi doesn't support JSON field queries natively)
      this._applyScope(baseFilters, await levelFilterClause(strapi, ctx.state.user, ctx.query));
      this._applyCustomFilters(baseFilters, {
        status: statusParam,
        detailsInvestive,
        categories,
        tags,
        search,
        location,
      });

      let allProjects = await strapi.entityService.findMany(
        "api::project.project",
        {
          filters: baseFilters,
          populate: {
            financialPlan: {
              populate: {
                costAndFinance: true
              }
            }
          }
        }
      );

      if (applicationStep) {
        const stepNames = applicationStep.includes(',')
          ? applicationStep.split(',').filter(Boolean)
          : [applicationStep];

        // A project matches a step if that step is done but all subsequent steps are not.
        // stepOrder defines the pipeline sequence used to determine "subsequent".
        const stepOrder = ['aiFundingCheck', 'projectDevelopment', 'application'];

        allProjects = allProjects.filter(project => {
          if (!project.applicationProcessSteps || !Array.isArray(project.applicationProcessSteps)) {
            return false;
          }

          return stepNames.some(targetStepName => {
            const targetStepIndex = stepOrder.indexOf(targetStepName);
            if (targetStepIndex === -1) return false;

            const targetStep = project.applicationProcessSteps.find(step => step.name === targetStepName);
            if (!targetStep || !targetStep.done) return false;

            for (let i = targetStepIndex + 1; i < stepOrder.length; i++) {
              const subsequentStep = project.applicationProcessSteps.find(step => step.name === stepOrder[i]);
              if (subsequentStep && subsequentStep.done) return false;
            }

            return true;
          });
        });
      }

      const activeFilters = JSON.parse(JSON.stringify(baseFilters));
      const totalFilters = JSON.parse(JSON.stringify(baseFilters));

      // When no status filter is provided: active = inProgress (null), total excludes rejected and stopped projects
      if (!statusParam) {
        if (!activeFilters.$and) activeFilters.$and = [];
        activeFilters.$and.push({ status: null });

        if (!totalFilters.$and) totalFilters.$and = [];
        totalFilters.$and.push(COUNTED_FILTER);
      }

      let totalProjects, activeProjects;

      if (applicationStep) {
        const filteredForTotal = allProjects.filter(project => {
          if (statusParam) return true;
          return isCounted(project);
        });
        const filteredForActive = allProjects.filter(project => {
          if (statusParam) return true;
          return project.status === null;
        });
        totalProjects = filteredForTotal.length;
        activeProjects = filteredForActive.length;
      } else {
        totalProjects = await this.count(totalFilters);
        activeProjects = await this.count(activeFilters);
      }

      const financialSums = {
        gesamtinvestition: 0,
        foerdermittel: 0,
        Eigenmittel: 0,
        Drittmittel: 0
      };

      allProjects.forEach(project => {
        // Exclude rejected and stopped projects from financial sums when no explicit status filter is set
        if (!statusParam && !isCounted(project)) {
          return;
        }

        const sums = planSums(project.financialPlan);
        financialSums.gesamtinvestition += sums.investment;
        financialSums.foerdermittel += sums.funding;
        financialSums.Eigenmittel += sums.ownFunds;
        financialSums.Drittmittel += sums.thirdPartyFunds;
      });

      Object.keys(financialSums).forEach(key => {
        financialSums[key] = new Intl.NumberFormat('de-DE', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        }).format(financialSums[key]);
      });

      return {
        totalProjects,
        activeProjects,
        financialSums
      };
    } catch (error) {
      strapi.log.error(error);
      ctx.throw(500, t(ctx, "internalError"));
    }
  },

  // NO_PROJECTS when the user has no anchor.
  async _regionDashboardProjects(user, levelClause = null) {
    const scope = await projectScopeClause(strapi, user);
    if (scope === NO_PROJECTS) return NO_PROJECTS;
    const filters = this._applyScope(this._applyScope(this._buildBaseFilters(user), scope), levelClause);
    return await strapi.entityService.findMany("api::project.project", {
      fields: [
        "title",
        "updatedAt",
        "status",
        "projectStatus",
        "plannedStart",
        "plannedEnd",
        "sentToFundingAt",
        "grantNoticeAt",
      ],
      filters,
      populate: {
        categories: { fields: ["id", "title"] },
        municipality: { fields: ["id", "title"] },
        landkreis: { fields: ["id", "title"] },
        location: { fields: ["id", "title", "latitude", "longitude"] },
        financialPlan: { populate: { costAndFinance: true } },
      },
    });
  },

  async regionDashboard(ctx) {
    try {
      const { user } = ctx.state;
      const projects = await this._regionDashboardProjects(user);
      if (projects === NO_PROJECTS) return ctx.forbidden(t(ctx, "projectsNoMunicipalityAssigned"));
      return buildOverview(projects, { withApprovalTime: isAdminUser(user) || isAnyLeader(user) });
    } catch (error) {
      strapi.log.error(error);
      ctx.throw(500, t(ctx, "internalError"));
    }
  },

  async regionDashboardCategories(ctx) {
    try {
      const { user } = ctx.state;
      const levelClause = await levelFilterClause(strapi, user, ctx.query);
      const projects = await this._regionDashboardProjects(user, levelClause);
      if (projects === NO_PROJECTS) return ctx.forbidden(t(ctx, "projectsNoMunicipalityAssigned"));
      return buildCategoryBars(projects, ctx.query);
    } catch (error) {
      strapi.log.error(error);
      ctx.throw(500, t(ctx, "internalError"));
    }
  },

  // Project ids of the user's own priority list, in list order. An admin has none.
  async _ownPriorityOrder(user) {
    if (isAdminUser(user)) return [];
    const { municipalityId, landkreisId } = await loadOwnAnchor(strapi, user.id);
    const [level, id] =
      isDistrictRole(user) || !municipalityId ? ["landkreis", landkreisId] : ["municipality", municipalityId];
    if (!id) return [];
    const entries = await strapi.entityService.findMany("api::prioritized-project.prioritized-project", {
      fields: ["id"],
      filters: { [level]: { id } },
      sort: { position: "asc" },
      populate: { project: { fields: ["id"] } },
    });
    return entries.filter((entry) => entry.project).map((entry) => entry.project.id);
  },

  async regionDashboardProjects(ctx) {
    try {
      const { user } = ctx.state;
      if (isGuestUser(user)) return ctx.forbidden(t(ctx, "regionDashboardListForbidden"));
      const projects = await this._regionDashboardProjects(user);
      if (projects === NO_PROJECTS) return ctx.forbidden(t(ctx, "projectsNoMunicipalityAssigned"));
      return buildProjectList(projects, await this._ownPriorityOrder(user));
    } catch (error) {
      strapi.log.error(error);
      ctx.throw(500, t(ctx, "internalError"));
    }
  },

  async getApplicationProcess(ctx) {
    try {
      const {
          status,
        investive: detailsInvestive,
        categories,
        tags,
        search,
        location,
        applicationStep,
      } = ctx.query;

      const queryOptions = {
        fields: ["id", "title", "status", "projectStatus", "updatedAt", "applicationProcessSteps", "fundingMatches"],
        sort: 'updatedAt:desc',
        populate: {
          municipality: { fields: ["id", "title"] },
          landkreis: { fields: ["id", "title"] },
          info: { fields: ["location"] },
        }
      };

      const baseFilters = this._buildBaseFilters(ctx.state.user);
      const isAdmin = isAdminUser(ctx.state.user);

      const shownLists = await prioritizedListFilter(strapi, ctx.state.user, ctx.query.prioritizedIn);
      const prioritizedEntries = await strapi.entityService.findMany(
        "api::prioritized-project.prioritized-project",
        {
          fields: ["id"],
          ...(shownLists && { filters: shownLists }),
          populate: { project: { fields: ["id"] } },
        }
      );
      const prioritizedProjectIds = prioritizedEntries
        .filter((e) => e.project)
        .map((e) => e.project.id);
      if (prioritizedProjectIds.length > 0) {
        if (!baseFilters.$and) baseFilters.$and = [];
        baseFilters.$and.push({ id: { $notIn: prioritizedProjectIds } });
      }

      if (!isAdmin) {
        const clause = await projectScopeClause(strapi, ctx.state.user);
        if (clause === NO_PROJECTS) {
          return ctx.forbidden(t(ctx, "projectsNoMunicipalityAssigned"));
        }
        this._applyScope(baseFilters, clause);
      }

      // applicationStep is filtered in JS after fetch (Strapi doesn't support JSON field queries natively)
      this._applyScope(baseFilters, await levelFilterClause(strapi, ctx.state.user, ctx.query));
      this._applyCustomFilters(baseFilters, {
        status,
        detailsInvestive,
        categories,
        tags,
        search,
        location,
      });

      queryOptions.filters = baseFilters;

      let entries = await strapi.entityService.findMany(
        "api::project.project",
        queryOptions
      );

      if (applicationStep) {
        const stepNames = applicationStep.includes(',')
          ? applicationStep.split(',').filter(Boolean)
          : [applicationStep];

        // A project matches a step if that step is done but all subsequent steps are not.
        const stepOrder = ['aiFundingCheck', 'projectDevelopment', 'application'];

        entries = entries.filter(project => {
          if (!project.applicationProcessSteps || !Array.isArray(project.applicationProcessSteps)) {
            return false;
          }

          return stepNames.some(targetStepName => {
            const targetStepIndex = stepOrder.indexOf(targetStepName);
            if (targetStepIndex === -1) return false;

            const targetStep = project.applicationProcessSteps.find(step => step.name === targetStepName);
            if (!targetStep || !targetStep.done) return false;

            for (let i = targetStepIndex + 1; i < stepOrder.length; i++) {
              const subsequentStep = project.applicationProcessSteps.find(step => step.name === stepOrder[i]);
              if (subsequentStep && subsequentStep.done) return false;
            }

            return true;
          });
        });
      }

      return entries;
    } catch (error) {
      strapi.log.error(error);
      ctx.throw(500, t(ctx, "internalError"));
    }
  },

  async _cascadeDeletePrioritizedEntry(projectId) {
    const entries = await strapi.entityService.findMany(
      "api::prioritized-project.prioritized-project",
      { filters: { project: { id: projectId } }, fields: ["id"] }
    );
    for (const entry of entries) {
      await strapi.entityService.delete(
        "api::prioritized-project.prioritized-project",
        entry.id
      );
    }
  },

  // null when the leader has no anchor.
  async _archiveScopeFilter(user) {
    if (isDistrictLeader(user)) {
      const { landkreisId } = await loadOwnAnchor(strapi, user.id);
      return landkreisId ? { landkreis: { id: landkreisId } } : null;
    }
    const userScope = await resolveUserScope(strapi, user.id);
    const scopeIds = userScope ? userScope.municipalityIds : null;
    return scopeIds && scopeIds.length > 0 ? { municipality: { id: { $in: scopeIds } } } : null;
  },
  // A null clause (admin) leaves the filters untouched.
  _applyScope(filters, clause) {
    if (clause === null || clause === undefined) return filters;
    if (!filters.$and) filters.$and = [];
    filters.$and.push(clause);
    return filters;
  },

  async _editFilters(user, projectId) {
    const filters = { id: projectId, $or: [{ owner: { id: user.id } }, { editors: { id: user.id } }] };
    return this._applyScope(filters, await projectScopeClause(strapi, user));
  },

  _buildBaseFilters(user, { archived = false } = {}) {
    const filters = {
      $or: [
        { owner: { id: user.id } },
        { editors: { id: user.id } },
        { readers: { id: user.id } },
        { visibility: "listed only" },
        { visibility: "all users" },
      ],
      $and: [
        {
          $or: [
            { published: true },
            {
              $and: [
                { published: false },
                { owner: { id: user.id } },
              ],
            },
          ],
        },
        { archived },
      ],
    };

    return filters;
  },

  _applyCustomFilters(baseFilters, { status, detailsInvestive, categories, tags, search, location }) {
    const additionalFilters = [];

    if (search) {
      additionalFilters.push({ title: { $containsi: search } });
    }

    if (location) {
      const locations = location.includes(',') ? location.split(',').filter(Boolean) : [location];
      if (locations.length === 1) {
        additionalFilters.push({ info: { location: locations[0] } });
      } else if (locations.length > 1) {
        additionalFilters.push({ $or: locations.map(loc => ({ info: { location: loc } })) });
      }
    }

    // "inProgress" maps to a null status; the follow-up values live in projectStatus, the rest in status
    if (status !== undefined) {
      const statusValues = status.includes(',') ? status.split(',').filter(Boolean) : [status];

      if (statusValues.length > 0) {
        const statusConditions = [];

        if (statusValues.includes('inProgress')) {
          statusConditions.push({ status: null });
        }

        const stringValues = statusValues.filter(s => s !== 'inProgress');
        const applicationValues = stringValues.filter(s => !PROJECT_STATUSES.includes(s));
        const projectValues = stringValues.filter(s => PROJECT_STATUSES.includes(s));
        if (applicationValues.length > 0) {
          statusConditions.push({ status: { $in: applicationValues } });
        }
        if (projectValues.length > 0) {
          statusConditions.push({ projectStatus: { $in: projectValues } });
        }

        if (statusConditions.length === 1) {
          additionalFilters.push(statusConditions[0]);
        } else if (statusConditions.length > 1) {
          additionalFilters.push({ $or: statusConditions });
        }
      }
    }

    if (detailsInvestive !== undefined) {
      const investiveValues = detailsInvestive.includes(',') ? detailsInvestive.split(',').filter(Boolean) : [detailsInvestive];
      const booleanValues = investiveValues.filter(v => v === 'true' || v === 'false').map(v => v === 'true');
      // investive/nonInvestive are independent flags now (a project can be both),
      // so "true" and "false" each match their own field rather than one shared column.
      const investiveConditions = booleanValues.map(v =>
        v ? { details: { investive: true } } : { details: { nonInvestive: true } }
      );
      if (investiveConditions.length === 1) {
        additionalFilters.push(investiveConditions[0]);
      } else if (investiveConditions.length > 1) {
        additionalFilters.push({ $or: investiveConditions });
      }
    }

    if (categories) {
      const categoryIds = categories.split(',').filter(Boolean);
      if (categoryIds.length > 0) {
        additionalFilters.push({ categories: { id: { $in: categoryIds } } });
      }
    }

    if (tags) {
      const tagIds = tags.split(',').filter(Boolean);
      if (tagIds.length > 0) {
        additionalFilters.push({ tags: { id: { $in: tagIds } } });
      }
    }

    if (additionalFilters.length > 0) {
      if (!baseFilters.$and) {
        baseFilters.$and = [];
      }
      baseFilters.$and.push(...additionalFilters);
    }
  },

  async validateApplicationAccess(ctx) {
    try {
      const { id } = ctx.params;
      const loggedInUser = ctx.state.user;
      const isAdmin = isAdminUser(loggedInUser);
      const isGuest = isGuestUser(loggedInUser);

      if (!id) {
        return ctx.badRequest(t(ctx, "Project ID is required"));
      }

      const project = await strapi.entityService.findOne("api::project.project", id, {
        populate: {
          owner: { fields: ["id", "username"] },
          editors: { fields: ["id", "username"] },
          readers: { fields: ["id", "username"] },
          financialPlan: {
            fields: ["id"],
            populate: {
              costAndFinance: true
            }
          },
          info: { fields: ["location"] },
          location: { fields: ["id"] },
        },
      });

      if (!project) {
        return ctx.notFound(t(ctx, "Project not found"));
      }

      if (!isAdmin && !(await isProjectInScope(strapi, loggedInUser, project.id))) {
        return {
          id: project.id,
          accessGranted: false,
          message: isGuest
            ? // Dot-free key (see de.json): "Sie haben keinen Zugriff auf Projekte außerhalb Ihres Standorts."
              t(ctx, "projectOutsideLocationAccess")
            : t(ctx, "Sie sind nicht berechtigt, diese Projektdetails anzuzeigen"),
        };
      }

      if (
        project.visibility === "listed only" &&
        project.owner?.id !== loggedInUser.id &&
        !isAdmin
      ) {
        const hasReaderAccess = project.readers?.some(user => user.id === loggedInUser.id);
        const hasEditorAccess = project.editors?.some(user => user.id === loggedInUser.id);

        if (hasReaderAccess || hasEditorAccess) {
          return {
            id: project.id,
            financialPlan: project.financialPlan,
            accessGranted: true
          };
        } else {
          return {
            id: project.id,
            accessGranted: false,
            message: "Sie benötigen Zugriff, um dieses Projekt anzuzeigen. Bitte stellen Sie eine Anfrage."
          };
        }
      } else {
        return {
          id: project.id,
          financialPlan: project.financialPlan,
          accessGranted: true
        };
      }
    } catch (error) {
      strapi.log.error(error);
      ctx.throw(500, t(ctx, "internalError"));
    }
  },

  async receiveFundingMatches(ctx) {
    // Called by the AI vendor with a Strapi API token (Settings > API Tokens), not a
    // logged-in user - the api-token auth strategy never sets ctx.state.user, only
    // ctx.state.auth. Which specific actions the token may call is enforced by Strapi
    // itself (token type Full access, or Custom with this action selected).
    const isApiToken = ctx.state.auth && ctx.state.auth.strategy && ctx.state.auth.strategy.name === "api-token";
    if (!isApiToken) {
      return ctx.unauthorized(t(ctx, "apiTokenRequired"));
    }

    const projectId = ctx.params.projectId;
    const fundings = ctx.request.body && ctx.request.body.data && ctx.request.body.data.fundings;

    if (!Array.isArray(fundings) || fundings.length === 0) {
      return ctx.badRequest(t(ctx, "fundingSuggestionsFundingsRequired"));
    }

    const project = await strapi.entityService.findOne("api::project.project", projectId, {
      fields: ["title", "fundingMatches", "archived", "status", "projectStatus"],
      populate: {
        owner: {
          fields: ["username", "email"],
          populate: { user_detail: { populate: { notifications: { populate: { email: "*", app: "*" } } } } },
        },
        editors: {
          fields: ["username", "email"],
          populate: { user_detail: { populate: { notifications: { populate: { email: "*", app: "*" } } } } },
        },
      },
    });

    if (!project) {
      return ctx.notFound(t(ctx, "Project not found"));
    }

    // Archived and granted projects are done scouting - vendor syncs for them are a no-op.
    if (project.archived || isApproved(project)) {
      return { received: fundings.length, notified: 0, skipped: true };
    }

    const threshold = Number(process.env.AI_SUGGESTION_THRESHOLD || 0.8);

    const selectedScores = (project.fundingMatches || [])
      .filter((match) => match.selected && !match.isFehlanzeige)
      .map((match) => Number(match.score) || 0);
    const hasSelection = selectedScores.length > 0;
    const maxSelectedScore = hasSelection ? Math.max(...selectedScores) : null;

    const recipients = [project.owner, ...(project.editors || [])].filter(Boolean);

    let notifiedCount = 0;

    for (const incoming of fundings) {
      const externalId = parseInt(incoming.external_id, 10);
      const incomingScore = Number(incoming.score);
      if (!externalId || Number.isNaN(incomingScore) || !incoming.title) {
        continue;
      }

      const [existing] = await strapi.entityService.findMany(
        "api::funding-suggestion.funding-suggestion",
        {
          filters: { project: { id: projectId }, external_id: externalId },
          limit: 1,
        }
      );

      const fundingRecord = await strapi.entityService.findOne("api::funding.funding", externalId, {
        fields: ["id"],
      });

      // Once the user has accepted/ignored a suggestion, further vendor syncs must not
      // revert that decision back to "notified" or re-notify them for it.
      const isDecided = existing && (existing.status === "accepted" || existing.status === "ignored");
      const shouldNotify =
        !isDecided && (incomingScore >= threshold || (hasSelection && incomingScore > maxSelectedScore));
      const scoreChanged = existing ? Number(existing.score) !== incomingScore : true;
      const isNewlyNotified = shouldNotify && (!existing || existing.status !== "notified" || scoreChanged);

      const data = {
        project: projectId,
        funding: fundingRecord ? fundingRecord.id : null,
        external_id: externalId,
        vendorMatchId: incoming.id || null,
        title: incoming.title,
        score: incomingScore,
        reasoning: incoming.reasoning || null,
      };

      if (isNewlyNotified) {
        data.status = "notified";
        data.notifiedAt = new Date();
      }

      if (existing) {
        await strapi.entityService.update("api::funding-suggestion.funding-suggestion", existing.id, {
          data,
        });
      } else {
        await strapi.entityService.create("api::funding-suggestion.funding-suggestion", {
          data: { ...data, status: data.status || "new" },
        });
      }

      if (isNewlyNotified) {
        notifiedCount += 1;
        for (const recipient of recipients) {
          const prefs = recipient.user_detail && recipient.user_detail.notifications;
          if (!prefs) continue;
          if (prefs.email && prefs.email.fundingSuggestion) {
            await strapi.plugins["email"].services.email.send({
              to: recipient.email,
              from: process.env.DEF_FROM,
              replyTo: process.env.DEF_FROM,
              subject: `Neuer Fördermittel-Vorschlag für Ihr Projekt: ${project.title}`,
              html: buildEmailHtml({
                greeting: recipient.username ? `Guten Tag ${escapeHtml(recipient.username)},` : undefined,
                bodyHtml: `<p style="margin-top: 0;">Für Ihr Projekt "${escapeHtml(project.title)}" wurde ein passender Fördermittel-Vorschlag gefunden: <strong>${escapeHtml(incoming.title)}</strong> (${Math.round(incomingScore * 100)}% Übereinstimmung).</p><p>${escapeHtml(incoming.reasoning || "")}</p>`,
              }),
            });
          }
          if (prefs.app && prefs.app.fundingSuggestion) {
            emitToUser(recipient.id, "notification", { type: "fundingSuggestions" });
          }
        }
      }
    }

    return { received: fundings.length, notified: notifiedCount };
  },

  async listFundingSuggestions(ctx) {
    const projectId = ctx.params.projectId;
    const project = await strapi.entityService.findOne("api::project.project", projectId, {
      fields: ["id"],
      populate: {
        owner: { fields: ["id"] },
        editors: { fields: ["id"] },
      },
    });

    if (!project) {
      return ctx.notFound(t(ctx, "Project not found"));
    }

    const userId = ctx.state.user.id;
    const isOwner = project.owner && project.owner.id === userId;
    const isEditor = (project.editors || []).some((editor) => editor.id === userId);
    const isAdmin = isAdminUser(ctx.state.user);

    if (!isAdmin && (!(isOwner || isEditor) || !(await isProjectInScope(strapi, ctx.state.user, projectId)))) {
      return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Aktion durchzuführen"));
    }

    return await strapi.entityService.findMany("api::funding-suggestion.funding-suggestion", {
      fields: ["title", "score", "reasoning", "external_id", "vendorMatchId", "notifiedAt"],
      filters: { project: { id: projectId }, status: "notified" },
      sort: { score: "desc" },
    });
  },

  async ignoreFundingSuggestion(ctx) {
    const { projectId, suggestionId } = ctx.params;
    const project = await strapi.entityService.findOne("api::project.project", projectId, {
      fields: ["id"],
      populate: {
        owner: { fields: ["id"] },
        editors: { fields: ["id"] },
      },
    });

    if (!project) {
      return ctx.notFound(t(ctx, "Project not found"));
    }

    const userId = ctx.state.user.id;
    const isOwner = project.owner && project.owner.id === userId;
    const isEditor = (project.editors || []).some((editor) => editor.id === userId);
    const isAdmin = isAdminUser(ctx.state.user);

    if (!isAdmin && (!(isOwner || isEditor) || !(await isProjectInScope(strapi, ctx.state.user, projectId)))) {
      return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Aktion durchzuführen"));
    }

    const suggestion = await strapi.entityService.findOne(
      "api::funding-suggestion.funding-suggestion",
      suggestionId,
      {
        fields: ["id", "status"],
        populate: { project: { fields: ["id"] } },
      }
    );

    if (!suggestion || !suggestion.project || suggestion.project.id !== Number(projectId)) {
      return ctx.notFound(t(ctx, "fundingSuggestionNotFound"));
    }

    if (suggestion.status !== "notified") {
      return ctx.badRequest(t(ctx, "fundingSuggestionAlreadyHandled"));
    }

    await strapi.entityService.update("api::funding-suggestion.funding-suggestion", suggestion.id, {
      data: { status: "ignored" },
    });

    return { success: true };
  },
}));
