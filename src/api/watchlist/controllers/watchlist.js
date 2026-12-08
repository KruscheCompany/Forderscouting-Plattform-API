"use strict";

const { t } = require("../../../utils/i18n");
const { isProjectInScope, projectScopeClause } = require("../../../utils/scope-resolver");
const { parseRelationId } = require("../../../utils/relation-id");
const { fundingVisibleClause } = require("../../../utils/funding-visibility");
/**
 *  watchlist controller
 */

const { createCoreController } = require("@strapi/strapi").factories;

module.exports = createCoreController(
  "api::watchlist.watchlist",
  ({ strapi }) => ({
    async create(ctx) {
      ctx.request.body.data.owner = ctx.state.user;
      const body = ctx.request.body.data;
      const project = parseRelationId(body.project);
      const funding = parseRelationId(body.funding);
      if (project.present === funding.present || (funding.present && !funding.id))
        return ctx.badRequest(t(ctx, "watchlistSingleDocument"));
      let target;
      if (project.present) {
        if (!project.id || !(await isProjectInScope(strapi, ctx.state.user, project.id)))
          return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Projektidee zu merken"));
        // Store exactly the relation that was checked.
        body.project = { id: project.id };
        target = { project: { id: project.id } };
      } else {
        if (!(await this._isFundingVisible(ctx.state.user, funding.id)))
          return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Förder-Kurzinfo zu merken"));
        body.funding = { id: funding.id };
        target = { funding: { id: funding.id } };
      }
      const exist = await this.checkIfExists(ctx, {
        filters: { owner: { id: ctx.state.user.id }, ...target },
      });
      if (exist)
        return ctx.badRequest(t(ctx, "Sie haben diesen Artikel bereits in Ihrer Merkliste."));
      else return await super.create(ctx);
    },
    // Not used by the FE; the core update would let anyone move any entry to
    // another owner or to a project outside their scope.
    async update(ctx) {
      return ctx.forbidden(t(ctx, "watchlistReadOnly"));
    },
    async _isFundingVisible(user, fundingId) {
      const visible = fundingVisibleClause(user);
      if (!visible) return true;
      const found = await strapi.entityService.findMany("api::funding.funding", {
        fields: ["id"],
        filters: { $and: [{ id: fundingId }, visible] },
      });
      return found.length > 0;
    },
    async findOne(ctx) {
      const [entry] = await strapi.entityService.findMany("api::watchlist.watchlist", {
        filters: { id: ctx.params.id, owner: { id: ctx.state.user.id } },
      });
      return entry ?? ctx.notFound();
    },
    async find(ctx) {
      const scope = await projectScopeClause(strapi, ctx.state.user);
      const fundingVisible = fundingVisibleClause(ctx.state.user);
      const entries = await strapi.entityService.findMany(
        "api::watchlist.watchlist",
        {
          filters: {
            owner: { id: ctx.state.user.id },
            $or: [
              { funding: { $and: [{ archived: false }, ...(fundingVisible ? [fundingVisible] : [])] } },
              { project: { $and: [{ archived: false }, ...(scope ? [scope] : [])] } },
            ],
          },
          populate: {
            owner: { fields: ["username"] },
            project: {
              fields: [
                "title",
                "visibility",
                "published",
                "plannedStart",
                "plannedEnd",
                "status",
                "updatedAt",
                "applicationProcessSteps",
                "fundingMatches"
              ],
              populate: {
                owner: { fields: ["username"] },
                categories: { fields: ["title"] },
                editors: { fields: ["username"] },
                readers: { fields: ["username"] },
              },
            },
            funding: {
              fields: ["title", "plannedStart", "plannedEnd", "visibility"],
              populate: {
                owner: { fields: ["username"] },
                categories: { fields: ["title"] },
                editors: { fields: ["username"] },
                readers: { fields: ["username"] },
              },
            },
          },
        }
      );
      entries.forEach((entry) => {
        //add type = project to all entries in entry.projects
        entry.project == null
          ? delete entry.project
          : (entry.project.type = "project");

        //add type = funding to all entries in entry.funding
        entry.funding == null
          ? delete entry.funding
          : (entry.funding.type = "Funding");
      });

      return entries;
    },
    async delete(ctx) {
      var entry = await strapi.entityService.findMany(
        "api::watchlist.watchlist",
        {
          populate: {
            owner: { fields: ["username"] },
          },
          filters: {
            owner: { id: ctx.state.user.id },
            id: ctx.params.id,
          },
        }
      );
      if (entry.length == 0)
        return ctx.forbidden(t(ctx, "Sie dürfen diese Merkliste nicht löschen."));
      else return await super.delete(ctx);
    },
    async checkIfExists(ctx, filters) {
      const entries = await strapi.entityService.findMany(
        "api::watchlist.watchlist",
        filters
      );
      return entries.length > 0;
    },
    async count(ctx) {
      return await strapi.db
        .query("api::watchlist.watchlist")
        .count({ where: { owner: { id: ctx.state.user.id } } });
    },
  })
);
