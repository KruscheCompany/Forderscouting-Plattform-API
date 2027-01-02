"use strict";

const { t } = require("../../../utils/i18n");
const {
  resolveUserScope,
  municipalityOfUser,
  pickAssignedLevels,
  projectScopeClause,
} = require("../../../utils/scope-resolver");
const { ROLES, isAdmin, isMunicipalLeader } = require("../../../utils/roles");
const { isIdeaFile, mayOpenFile } = require("../../guest-idea/access");
const { issueFileToken, readerOfFile } = require("../../../utils/file-token");
/**
 *  user-detail controller
 */

const { isSubmitted, isApproved, funnelKey } = require("../../../utils/project-status");
const { planSums } = require("../../../utils/financial-plan");
const { createCoreController } = require("@strapi/strapi").factories;

const titlesOf = (strapi, uid, ids) =>
  ids.length > 0
    ? strapi.entityService.findMany(uid, { fields: ["title"], filters: { id: { $in: ids } } })
    : [];

const asRef = ({ id, title }) => ({ id, title });

// Same administration = same municipality (a guest's comes from their location),
// or, for two Landkreis-only users, the same Landkreis.
function sameAdministration(from, to) {
  const fromMunicipality = municipalityOfUser(from);
  const toMunicipality = municipalityOfUser(to);
  if (fromMunicipality || toMunicipality) {
    return Boolean(fromMunicipality && toMunicipality && fromMunicipality.id === toMunicipality.id);
  }
  if (from.roleType === "guest" || to.roleType === "guest") return false;
  return Boolean(from.landkreis && to.landkreis && from.landkreis.id === to.landkreis.id);
}

module.exports = createCoreController(
  "api::user-detail.user-detail",
  ({ strapi }) => ({
    async getEntry(ctx, populate, { resolve = populate } = {}) {
      var params = {
        fields: ["fullName"],
        filters: { user: { id: ctx.state.user.id } },
      };
      if (populate) {
        params.populate = {
          notifications: {
            populate: {
              app: true,
              email: true,
            },
          },
          municipality: {
            populate: {
              federalStates: true,
            },
          },
          landkreis: {
            populate: {
              federalStates: true,
              municipalities: true,
            },
          },
          assignedLocation: {
            populate: { municipality: { fields: ["title"] } },
          },
          federalState: true,
          profile: true,
        };
        delete params.fields;
      }
      const entries = await strapi.entityService.findMany(
        "api::user-detail.user-detail",
        params
      );
      if (resolve && entries.length > 0) {
        entries[0].resolved = await this._resolveLevels(ctx, entries[0]);
      }
      return entries;
    },
    async _resolveLevels(ctx, detail) {
      const roleType = ctx.state.user.role?.type;
      const scope = await resolveUserScope(strapi, ctx.state.user.id);
      const municipality = municipalityOfUser({ ...detail, roleType });
      const [federalStates, landkreise, municipalities] = await Promise.all([
        titlesOf(strapi, "api::federal-state.federal-state", scope?.federalStateIds ?? []),
        titlesOf(strapi, "api::landkreis.landkreis", scope?.landkreisIds ?? []),
        titlesOf(strapi, "api::municipality.municipality", municipality ? [municipality.id] : []),
      ]);
      return {
        federalStates: federalStates.map(asRef),
        landkreise: landkreise.map(asRef),
        municipality: municipalities[0] ? asRef(municipalities[0]) : null,
        locationIds: scope?.locationIds ?? [],
      };
    },
    async _ownDetail(ctx) {
      const entry = await this.getEntry(ctx, true, { resolve: false });
      return entry.length > 0
        ? entry[0]
        : ctx.badRequest(t(ctx, "Benutzer hat keinen Eintrag"));
    },
    async create(ctx) {
      if (ctx.request.body.data.invite) {
        let entity = await super.create(ctx);
        return entity;
      } else {
        return ctx.forbidden(t(ctx, "userDetailCreateForbidden"));
      }
    },
    async findOne(ctx) {
      if (ctx.state.user.role?.type !== "admin") {
        const [own] = await this.getEntry(ctx, false);
        if (!own || String(ctx.params.id) !== String(own.id)) return ctx.notFound();
      }
      return super.findOne(ctx);
    },
    async update(ctx) {
      var hasEntry = await this.getEntry(ctx, false);
      if (hasEntry.length > 0 && String(ctx.params.id) === String(hasEntry[0].id)) {
        delete ctx.request.body.data.municipality;
        delete ctx.request.body.data.landkreis;
        delete ctx.request.body.data.federalState;
        if (ctx.state.user.role?.type === "guest") {
          delete ctx.request.body.data.assignedLocation;
          delete ctx.request.body.data.location;
        } else if (ctx.request.body.data.assignedLocation) {
          const { locationId } = pickAssignedLevels(ctx.request.body.data);
          const scope = await resolveUserScope(strapi, ctx.state.user.id);
          if (!scope?.locationIds.includes(locationId)) {
            return ctx.forbidden(t(ctx, "Der gewählte Ort liegt nicht in Ihrer Verwaltung"));
          }
        }
        let entity = await super.update(ctx);
        return entity;
      } else {
        return ctx.forbidden(t(ctx, "userDetailUpdateForbidden"));
      }
    },
    async find(ctx) {
      var entry = await this.getEntry(ctx, true);
      return entry.length > 0
        ? entry[0]
        : ctx.badRequest(t(ctx, "Benutzer hat keinen Eintrag"));
    },
    async transferData(ctx) {
      const fromId =
        ctx.request != undefined && ctx.request.query.hasOwnProperty("fromId")
          ? ctx.request.query.fromId
          : ctx.state.user.id;
      // Only admins move someone else's data (user management); everyone else
      // only their own, whatever fromId the request carries.
      if (ctx.state.user.role.type !== "admin" && String(fromId) !== String(ctx.state.user.id)) {
        return ctx.forbidden(t(ctx, "Sie können nur Ihre eigenen Daten übertragen"));
      }
      if (String(fromId) === String(ctx.params.id)) {
        return ctx.badRequest(t(ctx, "dataTransferInvalidTarget"));
      }
      const toUser = await this.checkUserAvailable(ctx.params.id);
      const fromUser = await this.checkUserAvailable(fromId);
      if (!toUser || !fromUser) {
        return ctx.notFound(t(ctx, "dataTransferInvalidTarget"));
      }
      // Guests only read, so they must not become owners.
      if (toUser.role?.type === "guest") {
        return ctx.forbidden(t(ctx, "dataTransferToGuest"));
      }
      if (!sameAdministration(this._detailOf(fromUser), this._detailOf(toUser))) {
        return ctx.forbidden(t(ctx, "Sie können keine Daten an eine andere Verwaltung als Ihre eigene übertragen"));
      }
      const dataAndCount = await this.countAndGetTransferableData(ctx);
      await this.transferDataToUser(ctx, dataAndCount, fromId);
      return dataAndCount;
    },
    async countAndGetTransferableData(ctx) {
      const fromId =
        ctx.request != undefined && ctx.request.query.hasOwnProperty("fromId")
          ? ctx.request.query.fromId
          : ctx.state.user.id;
      var dataCount = {
        project: {},
        funding: {},
        watchlist: {},
        count: {
          projectsCount: 0,
          fundingsCount: 0,
          watchlistCount: 0,
        },
      };
      [dataCount.project, dataCount.count.projectsCount] = await strapi.db
        .query("api::project.project")
        .findWithCount({
          select: ["id"],
          where: {
            owner: { id: fromId },
          },
        });
      [dataCount.funding, dataCount.count.fundingsCount] = await strapi.db
        .query("api::funding.funding")
        .findWithCount({
          select: ["id"],
          where: {
            owner: { id: fromId },
          },
        });
      [dataCount.watchlist, dataCount.count.watchlistCount] = await strapi.db
        .query("api::watchlist.watchlist")
        .findWithCount({
          select: ["id"],
          where: {
            owner: { id: fromId },
          },
        });
      return dataCount;
    },
    async transferDataToUser(ctx, data, fromId) {
      ctx.request.query.data = ctx.request.query.data.toLowerCase();
      var dataToTransfer = ctx.request.query.data.split(",");

      //loop through the keys (items to transfer)
      for (var key in data) {
        //ignore the items that werent selected to transfer
        if (!dataToTransfer.includes(key) || key == "count") continue;

        if (key != "watchlist") {
          // Transfer reader and editor roles with constraint handling
          await this._transferEditorReaderRoles(ctx, key, fromId, data[key]);
        }

        //loop through the items to transfer each one of them
        for (var index = 0; index < data[key].length; index++) {
          //have to check each watchlist item to see if the user being transfered to already has one.
          //This is to prevent duplicates
          var item = data[key][index];
          if (key == "watchlist")
            var watchlistExist = await this.checkUserHasWatchlist(ctx, item);
          if (key == "watchlist" && !watchlistExist) continue;
          await strapi.db.query("api::" + key + "." + key).update({
            where: { id: item.id },
            data: {
              owner: {
                id: ctx.params.id,
              },
            },
          });
        }
      }
    },
    async _transferEditorReaderRoles(ctx, key, fromId, items) {
      const toUserId = ctx.params.id;
      const tableName = `${key}s`;

      // Get all document IDs for this type
      const documentIds = items.map(item => item.id);

      if (documentIds.length === 0) return;

      // For editors
      // First, check which documents the target user is already an editor of
      const existingEditorLinks = await strapi.db.connection.context.raw(
        `SELECT ${key}_id FROM ${tableName}_editors_links WHERE user_id = ?`,
        [toUserId]
      );

      const existingEditorDocIds = existingEditorLinks[0].map(row => row[`${key}_id`]);

      // Delete old user's editor links where target user already has editor access
      if (existingEditorDocIds.length > 0) {
        await strapi.db.connection.context.raw(
          `DELETE FROM ${tableName}_editors_links WHERE user_id = ? AND ${key}_id IN (?)`,
          [fromId, existingEditorDocIds]
        );
      }

      // Update remaining editor links (where target user is not already an editor)
      const docsToUpdate = documentIds.filter(id => !existingEditorDocIds.includes(id));
      if (docsToUpdate.length > 0) {
        await strapi.db.connection.context.raw(
          `UPDATE ${tableName}_editors_links SET user_id = ? WHERE user_id = ? AND ${key}_id IN (?)`,
          [toUserId, fromId, docsToUpdate]
        );
      }

      // For readers
      // Check which documents the target user is already a reader of
      const existingReaderLinks = await strapi.db.connection.context.raw(
        `SELECT ${key}_id FROM ${tableName}_readers_links WHERE user_id = ?`,
        [toUserId]
      );

      const existingReaderDocIds = existingReaderLinks[0].map(row => row[`${key}_id`]);

      // Delete old user's reader links where target user already has reader access
      if (existingReaderDocIds.length > 0) {
        await strapi.db.connection.context.raw(
          `DELETE FROM ${tableName}_readers_links WHERE user_id = ? AND ${key}_id IN (?)`,
          [fromId, existingReaderDocIds]
        );
      }

      // Update remaining reader links (where target user is not already a reader)
      const docsToUpdateReaders = documentIds.filter(id => !existingReaderDocIds.includes(id));
      if (docsToUpdateReaders.length > 0) {
        await strapi.db.connection.context.raw(
          `UPDATE ${tableName}_readers_links SET user_id = ? WHERE user_id = ? AND ${key}_id IN (?)`,
          [toUserId, fromId, docsToUpdateReaders]
        );
      }
    },
    _detailOf(user) {
      return { ...user.user_detail, roleType: user.role?.type ?? null };
    },
    async checkUserAvailable(id) {
      const user = await strapi.entityService.findOne(
        "plugin::users-permissions.user",
        id,
        {
          fields: ["username"],
          populate: {
            role: { fields: ["type"] },
            user_detail: {
              populate: {
                municipality: { fields: ["title"] },
                landkreis: { fields: ["title"] },
                assignedLocation: {
                  fields: ["id"],
                  populate: { municipality: { fields: ["id"] } },
                },
              },
            },
          },
        }
      );

      return user;
    },
    async checkUserHasWatchlist(ctx, item) {
      const currentWatchlist = await strapi.entityService.findOne(
        "api::watchlist.watchlist",
        item.id,
        {
          fields: ["id"],
          populate: {
            project: {
              fields: ["id"],
            },
            funding: {
              fields: ["id"],
            },
          },
        }
      );
      delete currentWatchlist.id;
      currentWatchlist.owner = {
        id: ctx.params.id,
      };
      const entry = await strapi.db.query("api::watchlist.watchlist").findOne({
        where: currentWatchlist,
      });
      return entry == null;
    },
    async dataOverview(ctx) {
      if (ctx.state.user.role.type == "admin")
        return await this.adminOverview(ctx);
      // let projects = await strapi.controller("api::project.project").find(ctx);
      const projectFilters = {
        $or: [
          { owner: { id: ctx.state.user.id } },
          { editors: { id: ctx.state.user.id } },
          { readers: { id: ctx.state.user.id } },
          { visibility: "listed only" },
          { visibility: "all users" },
        ],
        $and: [
          {
            $or: [
              { published: true },
              { $and: [{ published: false }, { owner: { id: ctx.state.user.id } }] },
            ],
          },
          { archived: false },
        ],
      };
      // Same project scope as GET /api/projects (null only for admins).
      const scopeClause = await projectScopeClause(strapi, ctx.state.user);
      if (scopeClause) projectFilters.$and.push(scopeClause);
      let projects = await strapi.entityService.findMany(
        "api::project.project",
        {
          fields: [
            "title",
            "visibility",
            "published",
            "plannedStart",
            "plannedEnd",
            "updatedAt"
          ],
          filters: projectFilters,
          populate: {
            owner: {
              fields: ["username"],
              populate: {
                user_detail: {
                  fields: ["fullName", "location"],
                  populate: {
                    municipality: { fields: ["title"] },
                  },
                },
              },
            },
            categories: { fields: ["title"] },
            editors: { fields: ["username"] },
            readers: { fields: ["username"] },
            tags: { fields: ["title"] },
            municipality: { fields: ["title", "id"] },
            info: "*",
          },
        }
      );
      // The /overview page always shows every funding regardless of the viewer's
      // assigned municipality/landkreis/federalState - unlike project ideas.
      ctx.query.allLocations = "true";
      let fundings = await strapi.controller("api::funding.funding").find(ctx);

      return { fundings, projects };
    },
    async adminOverview(ctx) {
      let projects = await strapi.entityService.findMany(
        "api::project.project",
        {
          fields: ["title", "plannedStart", "plannedEnd", "updatedAt"],
          populate: {
            owner: {
              fields: ["username"],
              populate: {
                user_detail: {
                  fields: ["fullName"],
                  populate: { municipality: { fields: ["title"] } },
                },
              },
            },
            categories: { fields: ["title"] },
            editors: { fields: ["username"] },
            readers: { fields: ["username"] },
            tags: { fields: ["title"] },
          },
          filters: {
            archived: false,
            published: true,
          },
        }
      );
      let fundings = await strapi.entityService.findMany(
        "api::funding.funding",
        {
          fields: ["title", "plannedStart", "plannedEnd", "updatedAt"],
          populate: {
            owner: {
              fields: ["username"],
              populate: {
                user_detail: {
                  fields: ["fullName"],
                  populate: { municipality: { fields: ["title"] } },
                },
              },
            },
            categories: { fields: ["title"] },
            editors: { fields: ["username"] },
            readers: { fields: ["username"] },
            tags: { fields: ["title"] },
          },
          filters: {
            archived: false,
            published: true,
          },
        }
      );
      return { fundings, projects };
    },
    async statsAndArchive(ctx) {
      if (!ctx.state.user || ctx.state.user.role.type !== "admin") {
        return ctx.forbidden(t(ctx, "statisticsAdminOnly"));
      }

      const projectTotalDups = await strapi
        .controller("api::project.project")
        .totalDuplications();

      const suggestions = await strapi.entityService.findMany(
        "api::funding-suggestion.funding-suggestion",
        { fields: ["score", "status"] }
      );
      const notifiedOrResolved = suggestions.filter((s) => s.status !== "new");
      const accepted = suggestions.filter((s) => s.status === "accepted").length;
      const ignored = suggestions.filter((s) => s.status === "ignored").length;
      const decided = accepted + ignored;
      const scoreBucket = (score) => {
        const pct = Number(score) * 100;
        if (pct >= 90) return "90+";
        if (pct >= 80) return "80-90";
        return "<80";
      };
      const buckets = ["90+", "80-90", "<80"].map((bucket) => {
        const inBucket = suggestions.filter((s) => scoreBucket(s.score) === bucket);
        const bucketAccepted = inBucket.filter((s) => s.status === "accepted").length;
        const bucketDecided = inBucket.filter((s) => s.status === "accepted" || s.status === "ignored").length;
        return {
          bucket,
          total: inBucket.length,
          accepted: bucketAccepted,
          ignored: inBucket.filter((s) => s.status === "ignored").length,
          acceptanceRate: bucketDecided > 0 ? bucketAccepted / bucketDecided : null,
        };
      });

      let stats = {
        fundings: await strapi.controller("api::funding.funding").count(),
        archivedFundings: await strapi
          .controller("api::funding.funding")
          .countArchived(),
        projects: await strapi.controller("api::project.project").count(),
        archivedProjects: await strapi
          .controller("api::project.project")
          .countArchived(),
        users: await strapi.db.query("plugin::users-permissions.user").count(),
        watchlists: await strapi.db.query("api::watchlist.watchlist").count(),
        municipalities: await strapi
          .controller("api::municipality.municipality")
          .count(),
        totalDups: projectTotalDups,
        projectTotalDups,
        aiSuggestions: {
          total: suggestions.length,
          notified: notifiedOrResolved.length,
          accepted,
          ignored,
          pending: notifiedOrResolved.length - decided,
          acceptanceRate: decided > 0 ? accepted / decided : null,
          byScoreBucket: buckets,
        },
      };
      let table = {
        projects: await strapi
          .controller("api::project.project")
          ._findArchivedEntries({ archived: true }),
        fundings: await strapi
          .controller("api::funding.funding")
          .findArchived(),
      };
      return { stats, table };
    },
    async marketingStats(ctx) {
      if (!ctx.state.user || ctx.state.user.role.type !== "admin") {
        return ctx.forbidden(t(ctx, "statisticsAdminOnly"));
      }

      const monthKey = (date) => {
        const d = new Date(date);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      };

      const now = new Date();
      const months = [];
      for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        months.push({
          key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
          label: d.toLocaleString("de-DE", { month: "short" }),
        });
      }
      const firstMonthKey = months[0].key;

      const buildSeries = (records) => {
        const perMonth = {};
        months.forEach((m) => (perMonth[m.key] = 0));
        let before = 0;
        records.forEach((r) => {
          const key = monthKey(r.createdAt);
          if (key < firstMonthKey) {
            before++;
            return;
          }
          if (perMonth[key] !== undefined) perMonth[key]++;
        });
        const news = months.map((m) => perMonth[m.key]);
        let running = before;
        const cum = news.map((n) => (running += n));
        return { before, news, cum };
      };

      const [allProjectDates, allFundingDates, allUsers, activeProjects, allMunicipalities] = await Promise.all([
        strapi.entityService.findMany("api::project.project", { fields: ["createdAt"] }),
        strapi.entityService.findMany("api::funding.funding", { fields: ["createdAt"] }),
        strapi.db.query("plugin::users-permissions.user").findMany({ select: ["createdAt"] }),
        strapi.entityService.findMany("api::project.project", {
          fields: ["title", "status", "projectStatus", "createdAt"],
          filters: { archived: false },
          populate: {
            municipality: { fields: ["id", "title"] },
            categories: { fields: ["id", "title"] },
            tags: { fields: ["id", "title"] },
            financialPlan: { populate: { costAndFinance: true } },
          },
        }),
        strapi.entityService.findMany("api::municipality.municipality", { fields: ["id", "title"] }),
      ]);

      const growth = {
        months: months.map((m) => m.label),
        projects: buildSeries(allProjectDates),
        fundings: buildSeries(allFundingDates),
        users: buildSeries(allUsers),
      };

      let totalInvestment = 0;
      let requestedFunding = 0;
      let securedFunding = 0;
      const municipalityCounts = new Map();
      const categoryCounts = new Map();
      const tagCounts = new Map();
      const funnelCounts = {
        inProgress: 0,
        sentToFunding: 0,
        grantNotice: 0,
        rejectionNotice: 0,
        inImplementation: 0,
        completed: 0,
        stoppedOrPostponed: 0,
      };
      const stories = [];

      activeProjects.forEach((project) => {
        const { investment, funding: foerdermittel } = planSums(project.financialPlan);
        totalInvestment += investment;
        if (isSubmitted(project)) requestedFunding += foerdermittel;
        if (isApproved(project)) securedFunding += foerdermittel;

        const statusKey = funnelKey(project);
        funnelCounts[statusKey] = (funnelCounts[statusKey] || 0) + 1;

        if (project.municipality) {
          const key = project.municipality.id;
          const entry = municipalityCounts.get(key) || { title: project.municipality.title, count: 0 };
          entry.count++;
          municipalityCounts.set(key, entry);
        }

        (project.categories || []).forEach((cat) => {
          const entry = categoryCounts.get(cat.id) || { title: cat.title, count: 0 };
          entry.count++;
          categoryCounts.set(cat.id, entry);
        });

        (project.tags || []).forEach((tag) => {
          const entry = tagCounts.get(tag.id) || { title: tag.title, count: 0 };
          entry.count++;
          tagCounts.set(tag.id, entry);
        });

        if (isApproved(project) && foerdermittel > 0) {
          stories.push({
            title: project.title,
            municipality: project.municipality ? project.municipality.title : null,
            category: project.categories && project.categories[0] ? project.categories[0].title : null,
            amount: foerdermittel,
          });
        }
      });

      const leaderboard = [...municipalityCounts.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);
      const topics = [...categoryCounts.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 11);
      const tags = [...tagCounts.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 11);
      stories.sort((a, b) => b.amount - a.amount);

      return {
        projectTotal: activeProjects.length,
        growth,
        funding: {
          totalInvestment,
          requestedFunding,
          securedFunding,
        },
        funnel: funnelCounts,
        regional: {
          activeMunicipalities: municipalityCounts.size,
          totalMunicipalities: allMunicipalities.length,
          leaderboard,
        },
        topics,
        tags,
        stories: stories.slice(0, 5),
      };
    },
    async notification(ctx) {
      const userDetails = await this._ownDetail(ctx);
      const userSettings = userDetails.notifications.app;
      const userId = ctx.state.user.id;
      const type = ctx.state.user.role.type;
      if (userSettings.dataRequests && type != "guest") {
        var requests = await this._getRequests(ctx);
      }
      // Guest join requests are a municipal-leader inbox; there are no
      // district guests, so district leaders don't get one.
      if (isAdmin(ctx.state.user) || isMunicipalLeader(ctx.state.user)) {
        if (userSettings.userJoinRequest) {
          var guest = await this._getGuestsRequests(ctx, type, userDetails);
        }
        if (userSettings.fundingComments && type == "admin") {
          var fundingComments = await this._getFundingComments(ctx);
        }
        if (userSettings.tagPendingApproval && type == "admin") {
          var pendingTags = await this._getPendingTags(ctx);
        }
      }

      if (type != "guest" && userSettings.tagReviewDecision) {
        var tagDecisions = await this._getTagDecisions(ctx);
      }

      let fundingSuggestions = [];
      if (type != "guest" && userSettings.fundingSuggestion) {
        fundingSuggestions = await this._getFundingSuggestions(ctx);
      }

      let fundingExpirey = [];
      if (userSettings.fundingExpiry)
        fundingExpirey = await strapi
          .controller("api::funding.funding")
          .getFundingExpirey(ctx);

      fundingExpirey = fundingExpirey
        .filter(
          (fe) =>
            !fe.read_notifications.some(
              (rn) => rn.user && rn.user.id === userId
            )
        )
        .map((fe) => {
          const { read_notifications, ...rest } = fe;
          return rest;
        });

      const systemNotices = await this._getSystemNotices(ctx);

      const lastSeen = userDetails.lastSeenNotificationsAt
        ? new Date(userDetails.lastSeenNotificationsAt)
        : null;
      const isNew = (timestamp) => !lastSeen || new Date(timestamp) > lastSeen;
      const countNew = (items) =>
        (items || []).filter((item) => isNew(item.createdAt)).length;
      const newNotificationsCount =
        countNew(requests) +
        countNew(guest) +
        countNew(fundingComments) +
        countNew(fundingExpirey) +
        countNew(pendingTags) +
        countNew(tagDecisions) +
        countNew(systemNotices) +
        (fundingSuggestions || []).reduce(
          (total, group) =>
            total + (group.suggestions || []).filter((s) => isNew(s.notifiedAt || s.createdAt)).length,
          0
        );

      return { requests, guest, fundingComments, fundingExpirey, pendingTags, tagDecisions, fundingSuggestions, systemNotices, newNotificationsCount };
    },
    async markNotificationsSeen(ctx) {
      const userDetails = await this._ownDetail(ctx);
      await strapi.entityService.update("api::user-detail.user-detail", userDetails.id, {
        data: { lastSeenNotificationsAt: new Date() },
      });
      return { success: true };
    },
    //This API is to get specific user-detail of a user. For project ideas. For the Contact Person information section
    async getContactPersonInfo(ctx, id) {
      const userContactInfo = await strapi.entityService.findOne(
        "api::user-detail.user-detail",
        id,
        {
          fields: ["fullName", "phone", "postalCode", "streetNo"],
          populate: {
            user: { fields: ["email"] },
          },
        }
      );
      userContactInfo.contactName = userContactInfo.fullName;
      delete userContactInfo.fullName;
      userContactInfo.email = userContactInfo.user.email;
      delete userContactInfo.user;
      delete userContactInfo.id;
      return userContactInfo;
    },
    async publicData() {
      var projects = await strapi
        .controller("api::project.project")
        .publicFind();
      var fundings = await strapi
        .controller("api::funding.funding")
        .publicFind();
      var municipalities = await strapi
        .controller("api::municipality.municipality")
        .publicFind();
      return { projects, fundings, municipalities };
    },
    async updateFileCaption(ctx) {
      const { id } = ctx.params;
      const { caption, docId, type } = ctx.request.body;
      if (!["funding", "project"].includes(type))
        return ctx.badRequest(t(ctx, "invalidType"));
      ctx.params.id = docId;
      const hasEditRole = await strapi
        .controller(`api::${type}.${type}`)
        .hasEditRole(ctx);
      if (hasEditRole && !(await isIdeaFile(strapi, id))) {
        const fileData = await strapi.plugins["upload"].services.upload.findOne(
          id
        );
        return await strapi.plugins["upload"].services.upload.updateFileInfo(
          id,
          {
            name: fileData.name,
            alternativeText: fileData.alternativeText,
            caption,
          }
        );
      } else
        return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Aktion durchzuführen"));
    },
    async _getFundingComments(ctx) {
      const fundingComments = await strapi.entityService.findMany(
        "api::funding-comment.funding-comment",
        {
          fields: ["comment", "created_at"],
          populate: {
            funding: { fields: ["title"] },
            owner: { fields: ["username"] },
            read_notifications: { populate: ["user"] },
          },
        }
      );

      // Post-filtering to ensure that none of the related read_notifications have user.id = userId
      const userId = ctx.state.user.id;
      const filteredFundingComments = fundingComments
        .filter(
          (fc) =>
            !fc.read_notifications.some(
              (rn) => rn.user && rn.user.id === userId
            )
        )
        .map((fc) => {
          const { read_notifications, ...rest } = fc;
          return rest;
        });

      return filteredFundingComments;
    },

    async _getPendingTags(ctx) {
      const userId = ctx.state.user.id;
      const tags = await strapi.entityService.findMany("api::tag.tag", {
        fields: ["title", "status", "createdAt"],
        filters: { status: "pending" },
        populate: { read_notifications: { populate: ["user"] } },
      });

      return tags
        .filter(
          (t) =>
            !t.read_notifications.some((rn) => rn.user && rn.user.id === userId)
        )
        .map((t) => {
          const { read_notifications, ...rest } = t;
          return rest;
        });
    },

    async _getSystemNotices(ctx) {
      const userId = ctx.state.user.id;
      const joinedAt = new Date(ctx.state.user.createdAt);
      const notices = await strapi.entityService.findMany(
        "api::system-notice.system-notice",
        {
          fields: ["key", "createdAt"],
          populate: { read_notifications: { populate: ["user"] } },
        }
      );

      return notices
        .filter(
          (n) =>
            new Date(n.createdAt) > joinedAt &&
            !n.read_notifications.some((rn) => rn.user && rn.user.id === userId)
        )
        .map((n) => {
          const { read_notifications, ...rest } = n;
          return rest;
        });
    },

    async _getTagDecisions(ctx) {
      const userId = ctx.state.user.id;
      const decisions = await strapi.entityService.findMany(
        "api::tag-decision.tag-decision",
        {
          fields: ["title", "decision", "createdAt"],
          filters: { submittedBy: userId },
          populate: { read_notifications: { populate: ["user"] } },
        }
      );

      return decisions
        .filter(
          (d) =>
            !d.read_notifications.some((rn) => rn.user && rn.user.id === userId)
        )
        .map((d) => {
          const { read_notifications, ...rest } = d;
          return rest;
        });
    },

    async _getFundingSuggestions(ctx) {
      const userId = ctx.state.user.id;
      const suggestions = await strapi.entityService.findMany(
        "api::funding-suggestion.funding-suggestion",
        {
          fields: ["title", "score", "reasoning", "notifiedAt", "createdAt"],
          filters: {
            status: "notified",
            project: { $or: [{ owner: { id: userId } }, { editors: { id: userId } }] },
          },
          populate: {
            project: { fields: ["title"] },
            read_notifications: { populate: ["user"] },
          },
        }
      );

      const unread = suggestions
        .filter(
          (s) => !s.read_notifications.some((rn) => rn.user && rn.user.id === userId)
        )
        .map((s) => {
          const { read_notifications, ...rest } = s;
          return rest;
        });

      const byProject = {};
      unread.forEach((s) => {
        const key = s.project.id;
        const timestamp = s.notifiedAt || s.createdAt;
        if (!byProject[key]) {
          byProject[key] = {
            id: key,
            project: s.project,
            createdAt: timestamp,
            suggestions: [],
          };
        }
        byProject[key].suggestions.push(s);
        if (new Date(timestamp) > new Date(byProject[key].createdAt)) {
          byProject[key].createdAt = timestamp;
        }
      });

      return Object.values(byProject);
    },

    async _getGuestsRequests(ctx, type, userDetails) {
      const userId = ctx.state.user.id;

      const options = {
        populate: {
          municipality: { fields: ["title", "id"] },
          categories: { fields: ["title", "id"] },
          read_notifications: { populate: ["user"] }, // Ensure user is populated in read_notifications
        },
        filters: {},
      };

      if (type === ROLES.LEADER) {
        const scope = await resolveUserScope(strapi, userId);
        const locationIds = scope?.locationIds ?? [];
        const inScope = { assignedLocation: { id: { $in: locationIds } } };
        const legacyMunicipalityOnly = userDetails.municipality
          ? [{ assignedLocation: null, municipality: { id: userDetails.municipality.id } }]
          : [];
        options.filters.$or = [inScope, ...legacyMunicipalityOnly];
      }

      const guestRequests = await strapi.entityService.findMany(
        "api::guest-request.guest-request",
        options
      );

      // Post-filtering to ensure that none of the related read_notifications have user.id = userId
      const filteredGuestRequests = guestRequests
        .filter(
          (gr) =>
            !gr.read_notifications.some(
              (rn) => rn.user && rn.user.id === userId
            )
        )
        .map((gr) => {
          const { read_notifications, ...rest } = gr;
          return rest;
        });

      return filteredGuestRequests;
    },
    async _getRequests(ctx) {
      const userId = ctx.state.user.id;
      const fields = ["approved", "type", "created_at"];
      const filters = {
        $or: [
          {
            read_notifications: {
              user: {
                id: {
                  $not: userId,
                },
              },
            },
          },
          {
            read_notifications: {
              user: null,
            },
          },
        ],
      };
      const populate = {
        user: {
          fields: ["username"],
          populate: {
            user_detail: {
              fields: ["fullName"],
              populate: {
                municipality: { fields: ["id"] },
                landkreis: { fields: ["id"] }
              }
            }
          }
        },
        funding: { fields: ["title"] },
        project: { fields: ["title"] },
        read_notifications: { populate: ["user"] },
      };

      // Guest pre-approval is municipal-leader only; district leaders see
      // requests as document owners (else branch), like a regular user.
      if (isMunicipalLeader(ctx.state.user)) {
        fields.push("guest", "leaderApproved");

        const leaderScope = await resolveUserScope(strapi, userId);

        // Requests a leader must pre-approve on behalf of guests in their scope
        const guestApprovalCondition = {
          guest: true,
          leaderApproved: false,
        };
        guestApprovalCondition.user = leaderScope?.locationIds.length
          ? { user_detail: { assignedLocation: { id: { $in: leaderScope.locationIds } } } }
          : { id: { $in: [] } };

        // Requests on projects/fundings the leader owns themselves - a leader is
        // also a regular document owner and must see requests the same way any
        // other owner would (this branch used to replace the filters entirely,
        // hiding these requests).
        const ownRequestsCondition = {
          $and: [
            {
              $or: [{ project: { owner: userId } }, { funding: { owner: userId } }],
            },
            {
              $or: [
                { $and: [{ guest: true }, { leaderApproved: true }] },
                { $and: [{ guest: false }, { leaderApproved: false }] },
              ],
            },
          ],
        };

        filters.$and = [{ $or: [guestApprovalCondition, ownRequestsCondition] }];

        populate.funding.populate = { owner: { fields: ["username"] } };
        populate.project.populate = { owner: { fields: ["username"] } };
      } else {
        fields.push("guest", "leaderApproved");
        filters.$and = [
          {
            $or: [
              {
                project: {
                  owner: userId,
                },
              },
              {
                funding: {
                  owner: userId,
                },
              },
            ],
          },
          {
            $or: [
              {
                $and: [{ guest: true }, { leaderApproved: true }],
              },
              {
                $and: [{ guest: false }, { leaderApproved: false }],
              },
            ],
          },
        ];
      }

      const requests = await strapi.entityService.findMany(
        "api::request.request",
        {
          filters,
          fields,
          populate,
        }
      );
      // Post-filtering to ensure that none of the related read_notifications have user.id = userId
      const filteredRequests = requests
        .filter(
          (gr) =>
            !gr.read_notifications.some(
              (rn) => rn.user && rn.user.id === userId
            )
        )
        .map((gr) => {
          const { read_notifications, ...rest } = gr;
          return rest;
        });
      return filteredRequests;
    },
    async changeOwnership(ctx) {
      const { type, id, newOwnerId } = ctx.request.body;

      if (!["funding", "project"].includes(type))
        return ctx.badRequest(t(ctx, "invalidType"));

      const isAdmin = ctx.state.user.role.type === "admin";
      const document = await strapi.db.query(`api::${type}.${type}`).findOne({
        select: ["id"],
        where: isAdmin ? { id } : { $and: [{ id }, { owner: { id: ctx.state.user.id } }] },
      });

      const newOwner = await this.checkUserAvailable(newOwnerId);

      if (document == null || newOwner == null)
        return ctx.notFound(t(ctx, "Projekt oder neuer Besitzer nicht gefunden"));

      if (newOwner.role?.type === "guest") {
        return ctx.forbidden(t(ctx, "dataTransferToGuest"));
      }

      if (!isAdmin) {
        const owner = await this.checkUserAvailable(ctx.state.user.id);
        if (!owner || !sameAdministration(this._detailOf(owner), this._detailOf(newOwner))) {
          return ctx.forbidden(t(ctx, "Sie können keine Daten an eine andere Verwaltung als Ihre eigene übertragen"));
        }
      }

      return await strapi.entityService.update(`api::${type}.${type}`, id, {
        data: {
          owner: newOwner.id,
        },
      });
    },
    async createFileToken(ctx) {
      // The public role may open files too, with a token.
      const { user } = ctx.state;
      if (!user) return ctx.unauthorized(t(ctx, "Ungültiges Token"));
      const document = await strapi.plugins.upload.services.upload.findOne(ctx.params.id);
      if (document == null || !(await mayOpenFile(strapi, user.id, document.id))) {
        return ctx.notFound(t(ctx, "Datei nicht gefunden"));
      }
      return { token: issueFileToken(strapi, document.id, user.id) };
    },
    async getFileAsPDF(ctx) {
      const userId = await readerOfFile(strapi, ctx);
      if (!userId) return ctx.unauthorized(t(ctx, "Ungültiges Token"));
      const fs = require("fs");
      const path = require("path");
      const axios = require("axios");
      const FormData = require("form-data");
      const { id } = ctx.params;

      const document = await strapi.plugins.upload.services.upload.findOne(id);
      if (document == null || !(await mayOpenFile(strapi, userId, document.id))) {
        return ctx.notFound(t(ctx, "Datei nicht gefunden"));
      }

      const filename = document.hash + document.ext;
      const uploadsDir = path.join(__dirname, "../../../../public/uploads/");
      const inputFilePath = path.join(uploadsDir, filename);
      const outputFilePath = inputFilePath.replace(
        path.extname(inputFilePath),
        ".pdf"
      );

      try {
        if (fs.existsSync(outputFilePath)) {
          // File exists, read and return it
          ctx.type = "application/pdf";
          ctx.body = fs.createReadStream(outputFilePath);
        } else {
          // File does not exist, convert it using Gotenberg
          const form = new FormData();
          form.append("files", fs.createReadStream(inputFilePath));

          const response = await axios.post(
            "http://localhost:3030/forms/libreoffice/convert",
            form,
            {
              headers: form.getHeaders(),
              responseType: "arraybuffer",
            }
          );

          if (response.status !== 200) {
            throw new Error(`Failed to convert file: ${response.statusText}`);
          }

          const buffer = await response.data;

          // Save the converted file
          fs.writeFileSync(outputFilePath, buffer);

          // Return the converted file
          ctx.type = "application/pdf";
          ctx.body = fs.createReadStream(outputFilePath);
        }
      } catch (err) {
        strapi.log.error(err);
        ctx.throw(500, t(ctx, "internalError"));
      }

      return document;
    },
  })
);
