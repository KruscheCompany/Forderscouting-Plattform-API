"use strict";

const { t } = require("../../../utils/i18n");
const { createCoreController } = require("@strapi/strapi").factories;

module.exports = createCoreController(
  "api::maintenance-mode.maintenance-mode",
  ({ strapi }) => ({
    async find(ctx) {
      return strapi.entityService.findMany("api::maintenance-mode.maintenance-mode");
    },

    async update(ctx) {
      if (!ctx.state.user || ctx.state.user.role.type !== "admin") {
        return ctx.forbidden(
          t(ctx, "maintenanceModeAdminOnly")
        );
      }
      return super.update(ctx);
    },
  })
);
