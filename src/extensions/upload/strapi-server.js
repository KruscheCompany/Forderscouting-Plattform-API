"use strict";

const { IDEA_UID, isIdeaFile } = require("../../api/guest-idea/access");
const { t } = require("../../utils/i18n");

const NOT_ALLOWED = "Sie sind nicht berechtigt, diese Aktion durchzuführen";

// MySQL ignores case and trailing spaces when it compares the stored type.
const namesIdea = (ref) => String(ref ?? "").trim().toLowerCase() === IDEA_UID;

// Strapi's upload API works on any file by its id and checks no owner. Files of
// guest ideas are private, so they are changed only through the idea itself.
module.exports = (plugin) => {
  const controller = plugin.controllers["content-api"];

  const guard = (action, idOf) => {
    const original = controller[action];
    controller[action] = async function (ctx) {
      const id = idOf(ctx);
      if (id !== undefined) {
        if (!/^\d+$/.test(id) || Array.isArray(id)) return ctx.badRequest(t(ctx, "invalidRequestData"));
        if (await isIdeaFile(strapi, Number(id))) return ctx.forbidden(t(ctx, NOT_ALLOWED));
      }
      if (namesIdea(ctx.request.body?.ref)) return ctx.forbidden(t(ctx, NOT_ALLOWED));
      return original.call(this, ctx);
    };
  };

  guard("upload", (ctx) => ctx.query.id || undefined);
  guard("destroy", (ctx) => ctx.params.id);

  return plugin;
};
