"use strict";

const { t } = require("../../../utils/i18n");
const { projectScopeClause, resolveScope } = require("../../../utils/scope-resolver");
const { municipalOwnerIds, loadOwnAnchor } = require("../../../utils/project-create-target");
const { isAdmin, isDistrictRole } = require("../../../utils/roles");
/**
 *  municipality controller
 */

const { createCoreController } = require("@strapi/strapi").factories;

module.exports = createCoreController(
  "api::municipality.municipality",
  ({ strapi }) => ({
    async find(ctx) {
      const role = ctx.state.user.role.type;
      var filterObj = {
        fields: [
          "title",
          "verwaltungssitz",
          "financeContactEmail",
          "financeContactFirstName",
          "financeContactLastName",
          "personnelContactEmail",
          "personnelContactFirstName",
          "personnelContactLastName",
          "guestIdeasEnabled",
        ],
        populate: {
          projects: {
            fields: ["title", "visibility"],
            populate: {
              owner: { fields: ["username"] },
              categories: { fields: ["title"] },
              editors: { fields: ["username"] },
              readers: { fields: ["username"] },
            },
            filters: {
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
                  visibility: "listed only",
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
            },
          },
          user_details: {
            populate: {
              user: {
                populate: {
                  role: {
                    fields: ["type"],
                  },
              } },
            },
          },
          landkreise: { populate: { federalStates: true } },
          profile: true,
        },
      };
      // Every municipality is listed, but only the projects the user may see
      // are populated (same scope as GET /api/projects; null for admins).
      const scopeClause = await projectScopeClause(strapi, ctx.state.user);
      if (scopeClause) filterObj.populate.projects.filters.$and.push(scopeClause);
      const entries = await strapi.entityService.findMany(
        "api::municipality.municipality",
        filterObj
      );
      entries.forEach((entry) => {
        const federalStates = new Map();
        (entry.landkreise || []).forEach((landkreis) =>
          (landkreis.federalStates || []).forEach((federalState) =>
            federalStates.set(federalState.id, federalState)
          )
        );
        entry.federalStates = [...federalStates.values()];
        entry.dataSet = {};
        entry.users = "";
        entry.guests = "";
        entry.dataSet.projects = entry.projects.length;
        entry.dataSet.total = entry.dataSet.projects;
        //get users name in a string and remove excess data
        if (entry.user_details.length > 0) {
          entry.user_details.forEach((userDetails) => {
            if (userDetails.user.role.type === "guest")
              entry.guests += userDetails.fullName + ", ";
            else
              entry.users += userDetails.fullName + ", ";
          });
          entry.users = entry.users.slice(0, -2);
          entry.guests = entry.guests.slice(0, -2);
        }
        //add type = project to all entries in entry.projects
        entry.projects.forEach((project) => {
          project.type = "project";
        });
        entry.data = [...entry.projects];
        delete entry.projects;
        delete entry.user_details;
      });
      return entries;
    },
    // Who a district role (or an admin) may make owner of a new project of
    // this municipality; the same rule project.create applies.
    async ownerCandidates(ctx) {
      const user = ctx.state.user;
      const municipalityId = Number(ctx.params.id);
      if (!Number.isInteger(municipalityId) || municipalityId <= 0 || (!isAdmin(user) && !isDistrictRole(user))) {
        return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Aktion durchzuführen"));
      }
      if (!isAdmin(user)) {
        const { landkreisId } = await loadOwnAnchor(strapi, user.id);
        const scope = landkreisId ? await resolveScope(strapi, { landkreisId }) : null;
        if (!scope?.municipalityIds.includes(municipalityId)) {
          return ctx.forbidden(t(ctx, "Diese Verwaltung gehört nicht zu Ihrem Landkreis"));
        }
      }
      const ids = await municipalOwnerIds(strapi, municipalityId);
      if (ids.length === 0) return [];
      const users = await strapi.entityService.findMany("plugin::users-permissions.user", {
        filters: { id: { $in: ids } },
        fields: ["id"],
        populate: { user_detail: { fields: ["fullName"] } },
      });
      return users
        .map((u) => ({ id: u.id, fullName: u.user_detail?.fullName ?? null }))
        .sort((a, b) => (a.fullName ?? "").localeCompare(b.fullName ?? "", "de"));
    },
    /**
     * Simple find method that returns only id and title,
     * @param {object} ctx - Strapi request context
     */
    async simpleFindMunicipalities(ctx) {
      try {
        // Never pass the caller's filters or sort on: through relations they reach
        // private user fields such as the password reset token.
        return await strapi.entityService.findMany("api::municipality.municipality", {
          fields: ["id", "title"],
          sort: "title:asc",
        });
      } catch (error) {
        strapi.log.error(error);
        ctx.throw(500, t(ctx, "internalError"));
      }
    },

    async publicFind() {
      const entries = await strapi.entityService.findMany(
        "api::municipality.municipality",
        {
          fields: ["id", "title"],
        }
      );
      return entries;
    },
    async delete(ctx) {
      const { id } = ctx.params;
      const entries = await strapi.entityService.findMany(
        "api::municipality.municipality",
        {
          filters: {
            id,
          },
          fields: ["title"],
          populate: { user_details: true, locations: { fields: ["id"] } },
        }
      );
      if (entries.length == 0) return ctx.badRequest(t(ctx, "Keine Gemeinde gefunden"));
      else if (entries[0].user_details.length > 0)
        return ctx.forbidden(t(ctx, "municipalityDeleteHasUsers"));
      // Guests are linked through their Ort only, so they are not in user_details.
      else if (entries[0].locations.length > 0)
        return ctx.forbidden(t(ctx, "municipalityDeleteHasLocations"));
      else return super.delete(ctx);
    },
    async count() {
      return await strapi.db.query("api::municipality.municipality").count();
    },
  })
);
