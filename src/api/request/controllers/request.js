"use strict";

const { t } = require("../../../utils/i18n");
const { buildEmailHtml, escapeHtml } = require("../../../utils/email-template");
const { municipalityOfUser, isProjectInScope, resolveUserScope } = require("../../../utils/scope-resolver");
const { ROLES, isGuest, isMunicipalLeader } = require("../../../utils/roles");
const { parseRelationId } = require("../../../utils/relation-id");
/**
 *  request controller
 */

const { createCoreController } = require("@strapi/strapi").factories;

module.exports = createCoreController("api::request.request", ({ strapi }) => ({
  async create(ctx) {
    const data = ctx.request.body.data;
    const user = ctx.state.user;

    const project = parseRelationId(data?.project);
    const funding = parseRelationId(data?.funding);
    // Approval grants whichever document the request names, so it must name
    // exactly one, in a form whose id is the one stored.
    if (project.present === funding.present || (funding.present && !funding.id))
      return ctx.badRequest(t(ctx, "requestSingleDocument"));
    if (project.present) {
      if (!project.id || !(await isProjectInScope(strapi, user, project.id)))
        return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, für diese Projektidee eine Anfrage zu stellen"));
      // Store exactly the relation that was checked, in the `{ id }` shape
      // the request lifecycle (afterCreate) reads.
      data.project = { id: project.id };
    }
    if (funding.present) data.funding = { id: funding.id };

    // Who asks and the approval state are decided server-side, never by the
    // client: access is later granted to `data.user`.
    data.user = { id: user.id };
    data.guest = isGuest(user);
    data.leaderApproved = false;
    data.approved = false;

    const duplicateFilters = { user: { id: user.id }, type: data.type };
    if (project.present) duplicateFilters.project = data.project;
    else duplicateFilters.funding = data.funding;
    const exists = await strapi.entityService.findMany("api::request.request", {
      filters: duplicateFilters,
    });
    if (exists.length > 0) {
      ctx.throw(
        400,
        t(ctx, "Request to {type} this document already exists.", {
          type: data.type,
        })
      );
    } else return await super.create(ctx);
  },
  async update(ctx) {
    const approve = ctx.request.body.data?.approved == true;
    // Guest pre-approval is a municipal-leader step only (there are no
    // district guests); district leaders approve as document owners below.
    // Anything that is not a pending guest request of the leader's own
    // municipality goes through the owner path like for every other user.
    if (
      isMunicipalLeader(ctx.state.user) &&
      (await this._isPendingGuestRequestOfLeader(ctx.state.user.id, ctx.params.id))
    ) {
      if (!approve) return await super.delete(ctx);
      ctx.request.body.data.leaderApproved = true;
      ctx.request.body.data.approved = false;
      return await super.update(ctx);
    }
    const request = await strapi.entityService.findMany(
      "api::request.request",
      {
        fields: ["approved", "type"],
        filters: {
          approved: false,
          id: ctx.params.id,
          // A guest's request reaches the owner only after the municipal leader
          // pre-approved it; old rows can have guest = NULL.
          $and: [{ $or: [{ guest: false }, { guest: { $null: true } }, { leaderApproved: true }] }],
          $or: [
            {
              project: {
                owner: ctx.state.user.id,
              },
            },
            {
              funding: {
                owner: ctx.state.user.id,
              },
            },
          ],
        },
        populate: {
          user: {
            fields: ["username", "email", "id"],
            populate: {
              user_detail: {
                fields: ["fullName"],
                populate: {
                  municipality: { fields: ["title", "id"] },
                  landkreis: { fields: ["title", "id"] },
                  assignedLocation: {
                    fields: ["id"],
                    populate: { municipality: { fields: ["title", "id"] } },
                  },
                },
              },
              role: { fields: ["type"] },
            },
          },
          funding: { fields: ["title"], populate: { owner: { fields: ["id"] } } },
          project: { fields: ["title"], populate: { owner: { fields: ["id"] } } },
        },
      }
    );

    // Acceptance grants the funding before the project, so the approver
    // must own that document, not merely either one.
    const granted = request[0]?.funding ?? request[0]?.project;
    if (!granted || granted.owner?.id !== ctx.state.user.id)
      return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Anfrage anzunehmen."));

    const requesterDetail = request[0].user.user_detail;
    const requesterMunicipality = municipalityOfUser({
      ...requesterDetail,
      roleType: request[0].user.role?.type,
    });
    // Who is told about the accepted request: the municipal leader of the
    // requester's municipality, or - for a requester anchored only to a
    // landkreis (district user, legacy landkreis-only user) - the district
    // leader of that landkreis. Guests are always anchored by location.
    const requesterLandkreisId =
      !requesterMunicipality && request[0].user.role?.type !== ROLES.GUEST
        ? requesterDetail?.landkreis?.id ?? null
        : null;
    let leaderFilters = null;
    if (requesterMunicipality)
      leaderFilters = {
        role: { type: ROLES.LEADER },
        user_detail: { municipality: { id: requesterMunicipality.id } },
      };
    else if (requesterLandkreisId)
      leaderFilters = {
        role: { type: ROLES.DISTRICT_LEADER },
        user_detail: { landkreis: { id: requesterLandkreisId } },
      };
    const leader = !leaderFilters ? [] : await strapi.entityService.findMany(
      "plugin::users-permissions.user",
      {
        fields: ["username", "email"],
        populate: {
          role: { fields: ["type"] },
          user_detail: {
            populate: {
              notifications: { populate: { email: "*" } },
              municipality: true,
              landkreis: true,
            },
          },
        },
        filters: leaderFilters,
      }
    );

    // Awaited so a failed grant keeps the request and reaches the caller
    // instead of an unhandled rejection that stops the process.
    if (approve && request[0].funding != null) await this.acceptFunding(ctx, request[0], leader);
    else if (approve && request[0].project != null) await this.acceptProject(ctx, request[0], leader);
    return await super.delete(ctx);
  },

  async _isPendingGuestRequestOfLeader(leaderId, requestId) {
    const scope = await resolveUserScope(strapi, leaderId);
    const locationIds = scope?.locationIds ?? [];
    if (locationIds.length === 0) return false;
    const pending = await strapi.entityService.findMany("api::request.request", {
      fields: ["id"],
      filters: {
        id: requestId,
        guest: true,
        leaderApproved: false,
        user: { user_detail: { assignedLocation: { id: { $in: locationIds } } } },
      },
    });
    return pending.length > 0;
  },

  async _grantAccess(uid, documentId, request) {
    const field = { edit: "editors", view: "readers" }[request.type];
    if (!field) return;
    await strapi.entityService.update(uid, documentId, {
      data: { [field]: { connect: [request.user.id] } },
    });
  },

  // The access is already granted when this runs; a mail failure must not
  // turn the approval into an error.
  async _notify(mail, requestId) {
    try {
      await strapi.plugins["email"].services.email.send(mail);
    } catch (e) {
      // Never log the recipient address or the provider's raw error text.
      strapi.log.error(`Request approval email for request ${requestId} failed (${e.code ?? e.name})`);
    }
  },

  async acceptFunding(ctx, request, leader) {
    await this._grantAccess("api::funding.funding", request.funding.id, request);

    if (
      request &&
      request.user &&
      request.user.role.type == "guest" &&
      request.user.email
    ) {
      await this._notify({
        to: request.user.email,
        from: process.env.DEF_FROM,
        replyTo: process.env.DEF_FROM,
        subject: `Dokumentantrag angenommen`,
        html: buildEmailHtml({
          greeting: request.user.username ? `Guten Tag ${escapeHtml(request.user.username)},` : undefined,
          bodyHtml: `<p style="margin-top: 0;">Der Eigentümer des Dokuments "${escapeHtml(request.funding.title)}" hat Ihren Antrag auf Zugriff auf das Dokument angenommen. Sie haben jetzt Zugang.</p>`,
        }),
      }, request.id);
    }
  },
  async acceptProject(ctx, request, leader) {
    await this._grantAccess("api::project.project", request.project.id, request);
    if (request.type == "duplicate") {
      try {
        await strapi
          .controller("api::project.project")
          .duplicateProjectFromRequest(ctx, request);
      } catch (e) {
        return ctx.badRequest(e);
      }
    }

    if (
      request &&
      request.user &&
      request.user.role.type == "guest" &&
      request.user.email
    ) {
      await this._notify({
        to: request.user.email,
        from: process.env.DEF_FROM,
        replyTo: process.env.DEF_FROM,
        subject: `Dokumentantrag angenommen`,
        html: buildEmailHtml({
          greeting: request.user.username ? `Guten Tag ${escapeHtml(request.user.username)},` : undefined,
          bodyHtml: `<p style="margin-top: 0;">Der Eigentümer des Dokuments "${escapeHtml(request.project.title)}" hat Ihren Antrag auf Zugriff auf das Dokument angenommen. Sie haben jetzt Zugang.</p>`,
        }),
      }, request.id);
    }

    if (leader && leader.length > 0) {
      await this._notify({
        to: leader[0].email,
        from: process.env.DEF_FROM,
        replyTo: process.env.DEF_FROM,
        subject: `Der Antrag auf Zugriff auf ${request.project.title} wurde angenommen.`,
        html: buildEmailHtml({
          greeting: leader[0].username ? `Guten Tag ${escapeHtml(leader[0].username)},` : undefined,
          bodyHtml: `<p style="margin-top: 0;">Der Antrag auf Zugriff auf den ${escapeHtml(request.project.title)} durch den ${escapeHtml(request.user.username)} wurde vom Eigentümer des Dokuments angenommen.</p>`,
        }),
      }, request.id);
    }
  },
}));
