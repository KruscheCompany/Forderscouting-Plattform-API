"use strict";

const { t } = require("../../../utils/i18n");

/**
 *  category controller
 */

const { createCoreController } = require("@strapi/strapi").factories;

module.exports = createCoreController(
  "api::category.category",
  ({ strapi }) => ({
    async find(ctx) {
      if (!ctx.state.user) {
        const entries = await strapi.entityService.findMany(
          "api::category.category",
          filterObj
        );
        return entries;
      }
      const role = ctx.state.user.role.type;
      var filterObj = {
        fields: ["title"],
        populate: { projects: true, fundings: true },
      };
      if (role != "admin") delete filterObj.populate;
      const entries = await strapi.entityService.findMany(
        "api::category.category",
        filterObj
      );
      if (role === "admin")
        entries.forEach((entry) => {
          entry.dataSet = {};
          entry.dataSet.projects = entry.projects.length;
          entry.dataSet.fundings = entry.fundings.length;
          delete entry.projects;
          delete entry.fundings;
        });
      return entries;
    },

    /**
     * Simple find method that returns only id and title,
     * providing a lightweight endpoint for category selection interfaces.
     * @param {object} ctx - Strapi request context
     */
    async simpleFindCategories(ctx) {
      try {
        // Never pass the caller's filters or sort on: through relations they reach
        // private user fields such as the password reset token.
        return await strapi.entityService.findMany("api::category.category", {
          fields: ["id", "title"],
          sort: "title:asc",
        });
      } catch (error) {
        strapi.log.error(error);
        ctx.throw(500, t(ctx, "internalError"));
      }
    },
  })
);
