"use strict";

const { t } = require("../../../utils/i18n");
const { resolveScope, resolveUserScope } = require("../../../utils/scope-resolver");
const { loadOwnAnchor } = require("../../../utils/project-create-target");
const { parseRelationId } = require("../../../utils/relation-id");
const {
  ROLES,
  typeOfUser,
  isAdmin,
  isGuest,
  isMunicipalRole,
  isMunicipalLeader,
  isDistrictRole,
  isDistrictLeader,
} = require("../../../utils/roles");
/**
 * prioritized-project controller
 */

const { createCoreController } = require("@strapi/strapi").factories;

const UID = "api::prioritized-project.prioritized-project";

// The two camelCase keys are dot-free on purpose: the translation sync re-nests
// keys on ".", and t() only resolves flat keys. de.json holds the German text
// (quoted in the comments).
const MESSAGES = {
  ADMIN_PICK_LIST: "Bitte wählen Sie eine Gemeinde aus, um die Priorisierung anzuzeigen.",
  NO_LANDKREIS: "Ihrem Konto ist kein Landkreis zugewiesen",
  NOT_IN_DISTRICT: "Diese Verwaltung gehört nicht zu Ihrem Landkreis",
  DISTRICT_LEADER_ONLY: "Nur die Landkreisleitung darf die Priorisierung ändern",
  // "Die Priorisierung einer Verwaltung kann nur von deren Koordinator*in geändert werden."
  MUNICIPALITY_LIST_READ_ONLY: "prioritizedProjectMunicipalityListReadOnly",
  // "Diese Projektidee gehört nicht zu Ihrem Landkreis."
  PROJECT_NOT_IN_DISTRICT: "prioritizedProjectNotInDistrict",
};

const forbidden = (error) => ({ status: 403, error });

const targetKey = (target) => ("municipality" in target ? "municipality" : "landkreis");

const reject = (ctx, { status, error }) =>
  status === 400 ? ctx.badRequest(t(ctx, error)) : ctx.forbidden(t(ctx, error));

module.exports = createCoreController(
  UID,
  ({ strapi }) => ({
    /**
     * Which priority list a request reads or writes.
     *
     * Read: admins pick one with ?municipality= or ?landkreis=; municipal roles
     * (and guests) get their own municipality; district roles get their
     * district's list, or a linked municipality's with ?municipality=.
     * Write: only the municipal leader (own municipality) and the district
     * leader (own district list, never while ?municipality= is set).
     *
     * `messages` lets a caller keep its own wording: `notLeader` (role may not
     * write) and `noMunicipality` (no municipality assigned).
     *
     * @returns {Promise<{ municipality: number|string } | { landkreis: number|string }
     *   | { status: 400|403, error: string }>} `error` is the German message,
     *   still to be translated.
     */
    async _resolveListTarget(ctx, { write = false, messages = {} } = {}) {
      const user = ctx.state.user;
      const notLeader = messages.notLeader || "Sie sind nicht berechtigt, die Priorisierung zu ändern.";
      const noMunicipality =
        messages.noMunicipality || "Sie sind nicht berechtigt. Keine Gemeinde zugewiesen.";
      const requestedMunicipality = ctx.query?.municipality;
      const requestedLandkreis = ctx.query?.landkreis;

      if (isAdmin(user)) {
        if (write) return forbidden(notLeader);
        if (requestedMunicipality) return { municipality: requestedMunicipality };
        if (requestedLandkreis) return { landkreis: requestedLandkreis };
        return { status: 400, error: MESSAGES.ADMIN_PICK_LIST };
      }

      if (isDistrictRole(user)) {
        if (write && !isDistrictLeader(user)) return forbidden(MESSAGES.DISTRICT_LEADER_ONLY);
        const { landkreisId } = await loadOwnAnchor(strapi, user.id);
        if (!landkreisId) return forbidden(MESSAGES.NO_LANDKREIS);

        if (write) {
          if (requestedMunicipality) return forbidden(MESSAGES.MUNICIPALITY_LIST_READ_ONLY);
          return { landkreis: landkreisId };
        }
        if (!requestedMunicipality) return { landkreis: landkreisId };

        const municipalityId = Number(requestedMunicipality);
        const scope = await resolveScope(strapi, { landkreisId });
        if (!scope || !scope.municipalityIds.includes(municipalityId)) {
          return forbidden(MESSAGES.NOT_IN_DISTRICT);
        }
        return { municipality: municipalityId };
      }

      if (isMunicipalRole(user)) {
        if (write && !isMunicipalLeader(user)) return forbidden(notLeader);
        const { municipalityId, landkreisId } = await loadOwnAnchor(strapi, user.id);
        if (municipalityId) return { municipality: municipalityId };
        // TRANSITIONAL: an old landkreis-only `authenticated` user keeps reading
        // the district list until an admin has moved them to landkreis_user/
        // landkreis_leader. Remove once that is done everywhere.
        if (!write && typeOfUser(user) === ROLES.USER && landkreisId) return { landkreis: landkreisId };
        return forbidden(noMunicipality);
      }

      // A guest may read, never write; their anchor is their location, so the
      // list is that of its municipality.
      if (!isGuest(user)) return forbidden(write ? notLeader : noMunicipality);
      if (write) return forbidden(notLeader);
      const scope = await resolveUserScope(strapi, user.id);
      const municipalityId = scope?.municipalityIds?.[0];
      return municipalityId ? { municipality: municipalityId } : forbidden(noMunicipality);
    },

    async find(ctx) {
      const target = await this._resolveListTarget(ctx, {
        messages: {
          noMunicipality:
            "Sie sind nicht berechtigt, die Priorisierung anzuzeigen. Keine Gemeinde zugewiesen.",
        },
      });
      if (target.status) return reject(ctx, target);
      const key = targetKey(target);

      return await strapi.entityService.findMany(UID, {
        filters: { [key]: { id: { $in: [target[key]] } } },
        sort: { position: "asc" },
        populate: {
          project: {
            fields: [
              "id",
              "title",
              "status",
              "projectStatus",
              "updatedAt",
              "applicationProcessSteps",
              "fundingMatches",
            ],
            populate: {
              municipality: { fields: ["id", "title"] },
              landkreis: { fields: ["id", "title"] },
              categories: { fields: ["id"] },
              tags: { fields: ["id"] },
              info: { fields: ["location"] },
              details: { fields: ["investive", "nonInvestive"] },
            },
          },
          prioritizedBy: {
            fields: ["username"],
            populate: { user_detail: { fields: ["fullName"] } },
          },
        },
      });
    },

    async create(ctx) {
      const target = await this._resolveListTarget(ctx, {
        write: true,
        messages: {
          notLeader: "Nur die Gemeindeleitung darf Projektideen priorisieren.",
          noMunicipality:
            "Sie sind nicht berechtigt, Projektideen zu priorisieren. Keine Gemeinde zugewiesen.",
        },
      });
      if (target.status) return reject(ctx, target);
      const key = targetKey(target);
      const listId = target[key];

      // Only a plain id: the same value is used as a filter and then linked,
      // so an operator object or a connect/set form must not get through.
      const { id: projectId } = parseRelationId(ctx.request.body?.data?.project);
      if (!projectId) {
        return ctx.badRequest(t(ctx, "Projekt-ID fehlt."));
      }

      const project = await strapi.entityService.findMany("api::project.project", {
        filters: { id: projectId, [key]: { id: listId } },
        fields: ["id"],
      });
      if (project.length === 0) {
        return ctx.forbidden(
          t(
            ctx,
            key === "landkreis"
              ? MESSAGES.PROJECT_NOT_IN_DISTRICT
              : "Diese Projektidee gehört nicht zu Ihrer Gemeinde."
          )
        );
      }

      const existing = await strapi.entityService.findMany(UID, {
        filters: { project: { id: projectId }, [key]: { id: listId } },
      });
      if (existing.length > 0) {
        return ctx.badRequest(t(ctx, "Diese Projektidee ist bereits priorisiert."));
      }

      const currentEntries = await strapi.entityService.findMany(UID, {
        filters: { [key]: { id: listId } },
        fields: ["position"],
      });
      const nextPosition =
        currentEntries.length === 0
          ? 0
          : Math.max(...currentEntries.map((e) => e.position || 0)) + 1;

      return await strapi.entityService.create(UID, {
        data: {
          project: projectId,
          [key]: listId,
          prioritizedBy: ctx.state.user.id,
          position: nextPosition,
        },
      });
    },

    async delete(ctx) {
      const target = await this._resolveListTarget(ctx, {
        write: true,
        messages: {
          notLeader: "Nur die Gemeindeleitung darf Priorisierungen entfernen.",
          noMunicipality:
            "Sie sind nicht berechtigt, Priorisierungen zu entfernen. Keine Gemeinde zugewiesen.",
        },
      });
      if (target.status) return reject(ctx, target);
      const key = targetKey(target);

      const entry = await strapi.entityService.findMany(UID, {
        filters: { id: ctx.params.id, [key]: { id: target[key] } },
      });
      if (entry.length === 0) {
        return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Priorisierung zu entfernen."));
      }

      return await strapi.entityService.delete(UID, ctx.params.id);
    },

    async reorder(ctx) {
      const target = await this._resolveListTarget(ctx, {
        write: true,
        messages: {
          notLeader: "Nur die Gemeindeleitung darf die Reihenfolge ändern.",
          noMunicipality:
            "Sie sind nicht berechtigt, die Reihenfolge zu ändern. Keine Gemeinde zugewiesen.",
        },
      });
      if (target.status) return reject(ctx, target);
      const key = targetKey(target);

      const order = ctx.request.body?.order;
      if (!Array.isArray(order) || order.length === 0) {
        return ctx.badRequest(t(ctx, "Reihenfolge fehlt."));
      }

      const ownRows = await strapi.entityService.findMany(UID, {
        filters: { [key]: { id: target[key] }, id: { $in: order } },
        fields: ["id"],
      });
      if (ownRows.length !== order.length) {
        return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Reihenfolge zu setzen."));
      }

      for (let i = 0; i < order.length; i++) {
        await strapi.entityService.update(UID, order[i], { data: { position: i } });
      }

      return { success: true };
    },
  })
);
