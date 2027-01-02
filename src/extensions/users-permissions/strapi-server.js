const { t } = require("../../utils/i18n");
const crypto = require("crypto");
const { buildEmailHtml, escapeHtml } = require("../../utils/email-template");
const { pickAssignedLevels, validateUserLevels, resolveUserScope } = require("../../utils/scope-resolver");
const { auditLog } = require("../../utils/audit-log");
const { meetsPasswordRules } = require("../../utils/password-policy");
const { ROLES, roleTypeOf, typeOfUser, canCreateRole, findRoleIdsByType } = require("../../utils/roles");

const USER_UID = "plugin::users-permissions.user";

// One leader per municipality, one district leader per landkreis.
const SINGLE_LEADER_RULES = {
  [ROLES.LEADER]: {
    level: "municipality",
    levelId: (levels) => levels.municipalityId,
    message: "Es kann nur eine*n Koordinator*in pro Verwaltung geben.",
  },
  [ROLES.DISTRICT_LEADER]: {
    level: "landkreis",
    levelId: (levels) => levels.landkreisId,
    // A dot-free key: the translation sync re-nests keys on ".", and t() only
    // resolves flat keys. de.json holds "Es kann nur eine*n Landkreis-Koordinator*in
    // pro Landkreis geben."
    message: "districtLeaderSingleLeader",
  },
};

module.exports = (plugin, env) => {
  const originalAuthCallback = plugin.controllers.auth.callback;

  // No password/JWT ever logged - just the attempted identifier and, on
  // success, the resolved user id. See docs/LOGGING_EXPANSION_PLAN.md Phase 2.
  plugin.controllers.auth.callback = async (ctx) => {
    const identifier = ctx.request.body?.identifier;
    try {
      const result = await originalAuthCallback(ctx);
      auditLog(strapi, ctx, "auth.login", {
        result: "allowed",
        userId: ctx.body?.user?.id,
      });
      return result;
    } catch (error) {
      auditLog(strapi, ctx, "auth.login", {
        result: "denied",
        identifier,
        reason: error.message,
      });
      throw error;
    }
  };

  for (const action of ["resetPassword", "changePassword"]) {
    const original = plugin.controllers.auth[action];
    plugin.controllers.auth[action] = async (ctx, next) => {
      const password = ctx.request.body?.password;
      if (typeof password === "string" && !meetsPasswordRules(password)) {
        return ctx.badRequest(t(ctx, "passwordMustMeetCriteria"));
      }
      return original(ctx, next);
    };
  }

  const sanitizeOutput = (user) => {
    const {
      password,
      resetPasswordToken,
      confirmationToken,
      ...sanitizedUser
    } = user; // be careful, you need to omit other private attributes yourself
    return sanitizedUser;
  };

  plugin.controllers.user.me = async (ctx) => {
    if (!ctx.state.user) {
      return ctx.unauthorized();
    }
    const user = await strapi.entityService.findOne(
      "plugin::users-permissions.user",
      ctx.state.user.id,
      {
        fields: ["username", "email"],
        populate: { role: { fields: ["type"] } },
      }
    );

    ctx.body = sanitizeOutput(user);
  };

  const USER_LIST_QUERY = {
    fields: ["username", "email", "updatedAt"],
    populate: {
      role: { fields: ["type"] },
      user_detail: {
        fields: ["fullName"],
        populate: {
          municipality: { fields: ["title", "verwaltungssitz"] },
          landkreis: { fields: ["title"] },
          assignedLocation: { fields: ["title"], populate: { municipality: { fields: ["id"] } } },
        },
      },
    },
  };

  // Outside the admin user management the FE only needs who someone is and
  // where they belong (editor picker, transfer dialogs), plus whether they are
  // a guest, who cannot receive data; email, role and activity stay with admins.
  const publicUserFields = ({ id, username, role, user_detail }) => ({
    id,
    username,
    isGuest: role?.type === ROLES.GUEST,
    user_detail: user_detail ?? null,
  });
  const userOutputFor = (caller) =>
    typeOfUser(caller) === ROLES.ADMIN ? sanitizeOutput : publicUserFields;

  plugin.controllers.user.findOne = async (ctx) => {
    const callerType = typeOfUser(ctx.state.user);
    if (callerType === ROLES.GUEST && String(ctx.params.id) !== String(ctx.state.user.id)) return ctx.notFound();
    const user = await strapi.entityService.findOne(USER_UID, ctx.params.id, USER_LIST_QUERY);
    if (!user) return ctx.notFound();
    ctx.body = userOutputFor(ctx.state.user)(user);
  };

  plugin.controllers.user.find = async (ctx) => {
    // Guests only read; they never pick, invite or transfer to other users.
    if (typeOfUser(ctx.state.user) === ROLES.GUEST) {
      ctx.body = [];
      return;
    }
    const callerScope = await _getUserScope(ctx);
    const users = await strapi.entityService.findMany(
      "plugin::users-permissions.user",
      {
        ...USER_LIST_QUERY,
        sort: {
          user_detail: {
            fullName: "asc",
          },
        },
      }
    );

    const scopeOf = (user) => {
      const detail = user.user_detail;
      if (detail?.municipality) return { type: "municipality", ...detail.municipality };
      if (detail?.landkreis) return { type: "landkreis", ...detail.landkreis };
      if (detail?.assignedLocation) return { type: "location", ...detail.assignedLocation };
      return null;
    };
    const typeRank = { municipality: 1, landkreis: 2, location: 3 };
    const isCallerScope = (scope) => Boolean(scope && callerScope && scope.type === callerScope.type && scope.id === callerScope.id);

    // Ids and titles are only comparable within one type, so types are ordered
    // first and titles only break ties between scopes of the same type.
    const sortedUsers = users.sort((a, b) => {
      const aScope = scopeOf(a);
      const bScope = scopeOf(b);
      const aIsCaller = isCallerScope(aScope);
      const bIsCaller = isCallerScope(bScope);
      if (aIsCaller !== bIsCaller) return aIsCaller ? -1 : 1;

      const aRank = aScope ? typeRank[aScope.type] : 0;
      const bRank = bScope ? typeRank[bScope.type] : 0;
      if (aRank !== bRank) return aRank - bRank;

      const aTitle = (aScope?.title || "").toLowerCase();
      const bTitle = (bScope?.title || "").toLowerCase();
      if (aTitle < bTitle) return -1;
      if (aTitle > bTitle) return 1;
      return 0;
    });

    ctx.body = sortedUsers.map(userOutputFor(ctx.state.user));
  };

  // The German error message when another user already holds the role at the same level, else null.
  async function singleLeaderConflict(roleType, levels, excludeUserId) {
    const rule = SINGLE_LEADER_RULES[roleType];
    if (!rule) return null;
    const where = {
      ...(excludeUserId !== undefined ? { id: { $ne: excludeUserId } } : {}),
      role: { type: roleType },
      user_detail: { [rule.level]: rule.levelId(levels) },
    };
    const other = await strapi.db.query(USER_UID).findOne({ where });
    return other ? rule.message : null;
  }

  plugin.controllers.user.create = async (ctx) => {
    // Captured before register() sees the request: only the whitelisted
    // fields below ever reach Strapi's register, so a caller cannot set
    // relations such as projectEditor/fundingEditor/watchlists on the user.
    const body = ctx.request.body || {};
    const roleIds = await findRoleIdsByType(strapi);
    // The FE sends lowercase role names; older clients sent "Guest"/"Leader".
    const roleType = roleTypeOf(body.role);
    const roleId = roleType ? roleIds[roleType] : undefined;
    if (!roleId) return ctx.badRequest(t(ctx, "Unbekannte Rolle"));

    const callerType = typeOfUser(ctx.state.user);
    if (!canCreateRole(callerType, roleType)) {
      auditLog(strapi, ctx, "user.create", { result: "denied", reason: "role", targetRole: roleType });
      return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, Benutzer*innen mit dieser Rolle anzulegen"));
    }

    const levels = pickAssignedLevels(body);
    const levelsError = await validateUserLevels(strapi, { roleType, ...levels });
    if (levelsError) return ctx.badRequest(t(ctx, levelsError));

    // A municipal leader only invites guests, and only into their own municipality.
    if (callerType === ROLES.LEADER) {
      const scope = await resolveUserScope(strapi, ctx.state.user.id);
      if (!scope?.locationIds?.includes(Number(levels.locationId))) {
        auditLog(strapi, ctx, "user.create", { result: "denied", reason: "location", locationId: levels.locationId });
        return ctx.forbidden(t(ctx, "Der gewählte Ort liegt nicht in Ihrer Verwaltung"));
      }
    }

    let registeredUser;
    let user_detail;
    try {
      const leaderError = await singleLeaderConflict(roleType, levels);
      if (leaderError) return ctx.badRequest(t(ctx, leaderError));

      ctx.request.body = { username: body.username, email: body.email, password: generatePassword() };
      await strapi.controller("plugin::users-permissions.auth").register(ctx);
      registeredUser = await strapi.query(USER_UID).findOne({
        where: { email: body.email },
      });
      const resetPasswordToken = crypto.randomBytes(64).toString("hex");
      user_detail = await strapi.entityService.create(
        "api::user-detail.user-detail",
        {
          data: {
            invite: true,
            municipality: levels.municipalityId,
            landkreis: levels.landkreisId,
            assignedLocation: levels.locationId,
            fullName: body.username,
            // A guest's scope also matches this free-text location, so only
            // admins may set it.
            location: callerType === ROLES.ADMIN ? body.location : null,
            categories: body.categories,
            notifications: {
              email: {},
              app: {},
            },
          },
        }
      );
      await strapi.query(USER_UID).update({
        where: { id: registeredUser.id },
        data: { resetPasswordToken, user_detail, role: { id: roleId } },
      });
      await sendPwdInEmail(body, resetPasswordToken);
      // register() answered with { jwt, user }: a login token for the new
      // account that the inviter must never receive.
      ctx.body = { user: { id: registeredUser.id, username: registeredUser.username, email: registeredUser.email } };
    } catch (error) {
      await rollbackInvite(registeredUser, user_detail);
      return ctx.badRequest(error.message, error.details);
    }
  };

  // A half-created invite (user without user_detail) breaks GET /api/users for
  // everyone, so a failed invite must not leave the registered user behind.
  async function rollbackInvite(registeredUser, userDetail) {
    try {
      if (userDetail) await strapi.entityService.delete("api::user-detail.user-detail", userDetail.id);
      if (registeredUser) await strapi.entityService.delete("plugin::users-permissions.user", registeredUser.id);
    } catch (rollbackError) {
      strapi.log.error(`Invite rollback failed: ${rollbackError.message}`, {
        userId: registeredUser?.id,
        stack: rollbackError.stack,
      });
    }
  }
  plugin.controllers.user.update = async (ctx) => {
    // Defensive: only admins hold this permission.
    if (typeOfUser(ctx.state.user) !== ROLES.ADMIN) {
      auditLog(strapi, ctx, "user.update", { result: "denied", reason: "role", targetUserId: ctx.params.id });
      return ctx.forbidden(t(ctx, "Sie sind nicht berechtigt, diese Aktion durchzuführen"));
    }

    const roleIds = await findRoleIdsByType(strapi);
    const roleType = roleTypeOf(ctx.request.body.data.role);
    const roleId = roleType ? roleIds[roleType] : undefined;
    if (!roleId) return ctx.badRequest(t(ctx, "Unbekannte Rolle"));
    ctx.request.body.data.role = { id: roleId };

    const levels = pickAssignedLevels(ctx.request.body.data);
    const levelsError = await validateUserLevels(strapi, { roleType, ...levels });
    if (levelsError) return ctx.badRequest(t(ctx, levelsError));

    const leaderError = await singleLeaderConflict(roleType, levels, ctx.params.id);
    if (leaderError) return ctx.badRequest(t(ctx, leaderError));

    await strapi.service("plugin::users-permissions.user").edit(ctx.params.id, ctx.request.body.data);
    const [userDetail] = await strapi.entityService.findMany("api::user-detail.user-detail", {
      fields: ["fullName"],
      filters: { user: { id: ctx.params.id } },
    });
    const isGuest = roleType === ROLES.GUEST;
    const sentLocation = Object.prototype.hasOwnProperty.call(ctx.request.body.data, "assignedLocation");
    // Only the anchor is stored; federalState is cleared explicitly so legacy
    // values disappear. A non-guest's assignedLocation is an optional profile
    // field, so it is left untouched unless the form actually sent it.
    return await strapi.db.query("api::user-detail.user-detail").update({
      where: { id: userDetail.id },
      data: {
        federalState: null,
        landkreis: levels.landkreisId,
        municipality: levels.municipalityId,
        ...(isGuest || sentLocation ? { assignedLocation: levels.locationId } : {}),
      },
    });

    // if (ctx.request.body.data.role == "admin")
    //   ctx.request.body.data.role = { id: 3 };
    // if (ctx.request.body.data.role == "user")
    //   ctx.request.body.data.role = { id: 1 };
  };
  plugin.controllers.user.destroy = async (ctx) => {
    if (
      ctx.state.user.id != ctx.request.params.id &&
      ctx.state.user.role.type != "admin"
    ) {
      return ctx.badRequest(t(ctx, "userDeleteOnlyOwn"));
    }
    let res = await strapi
      .controller("api::user-detail.user-detail")
      .countAndGetTransferableData({
        state: { user: { id: ctx.request.params.id } },
      });
    if (
      res.project.length > 0 ||
      res.funding.length > 0
    )
      return ctx.badRequest(t(ctx, "userDeleteHasData"));
    else {
      await strapi.query("api::user-detail.user-detail").delete({
        where: { user: ctx.request.params.id },
      });
      await strapi.query("api::request.request").delete({
        where: { user: ctx.request.params.id },
      });
      await strapi.query("api::watchlist.watchlist").delete({
        where: { owner: ctx.request.params.id },
      });

      return strapi
        .query("plugin::users-permissions.user")
        .delete({ where: { id: ctx.request.params.id } });
    }
  };

  function generatePassword() {
    //generate random secure password at least 8 characters long
    var length = 16,
      charset =
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*(_+-=[]{}<>/?",
      retVal = "";
    for (var i = 0, n = charset.length; i < length; ++i) {
      retVal += charset.charAt(Math.floor(Math.random() * n));
    }
    return retVal;
  }
  async function sendPwdInEmail(body, resetPasswordToken) {
    await strapi.plugins["email"].services.email.send({
      to: body.email,
      from: process.env.DEF_FROM,
      replyTo: process.env.DEF_FROM,
      subject: "Willkommen bei förderscouting-plattform",
      html: buildEmailHtml({
        // The FE sends plain text from a textarea.
        bodyHtml: escapeHtml(body.message).replace(/\r?\n/g, "<br>"),
        cta: {
          label: "Passwort zurücksetzen",
          url: `${process.env.RESET_PWD_PAGE}${resetPasswordToken}`,
        },
      }),
    });
  }
  async function _getUserScope(ctx) {
    const user = await strapi.entityService.findOne(
      "plugin::users-permissions.user",
      ctx.state.user.id,
      {
        fields: ["id"],
        populate: {
          user_detail: {
            populate: {
              municipality: { fields: ["id"] },
              landkreis: { fields: ["id"] },
              assignedLocation: { fields: ["id"] },
            },
          },
        },
      }
    );
    const detail = user.user_detail;
    if (detail?.municipality) return { type: "municipality", id: detail.municipality.id };
    if (detail?.landkreis) return { type: "landkreis", id: detail.landkreis.id };
    if (detail?.assignedLocation) return { type: "location", id: detail.assignedLocation.id };
    return null;
  }
  return plugin;
};
