"use strict";

const { errors } = require("@strapi/utils");
const { IDEA_UID, isIdeaFile } = require("./access");

const GUARDED = ["beforeCreate", "beforeUpdate"];

const refuse = () => {
  throw new errors.ForbiddenError("Sie sind nicht berechtigt, diese Aktion durchzuführen");
};

// Media can be written as an id, a record, a list of both, or { set, connect }.
function fileIdsIn(value) {
  if (value === undefined || value === null || value === "") return [];
  if (Array.isArray(value)) return value.flatMap(fileIdsIn);
  if (typeof value === "object") return [value.id, value.set, value.connect].flatMap(fileIdsIn);
  // MySQL also reads " 5" or "5abc" as 5, so an unusual id is refused, not skipped.
  return /^\d+$/.test(String(value)) ? [Number(value)] : refuse();
}

/**
 * Attaching a file to a record hands its address to everyone who may read that
 * record. Strapi checks no owner here, and file ids are easy to guess, so files
 * of guest ideas stay with their idea.
 */
function guardIdeaFiles(strapi) {
  strapi.db.lifecycles.subscribe(async ({ action, model, params }) => {
    if (!GUARDED.includes(action) || model.uid === IDEA_UID || !params.data) return;
    const attributes = strapi.getModel(model.uid)?.attributes ?? {};
    const ids = Object.keys(attributes)
      .filter((name) => attributes[name].type === "media")
      .flatMap((name) => fileIdsIn(params.data[name]));
    for (const id of new Set(ids)) {
      if (await isIdeaFile(strapi, id)) refuse();
    }
  });
}

module.exports = { guardIdeaFiles };
