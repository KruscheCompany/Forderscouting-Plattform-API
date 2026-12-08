"use strict";

const toId = (value) => {
  if (Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^[1-9]\d*$/.test(value)) return Number(value);
  return null;
};

/**
 * Strictly reads a single relation off a request body, for relations whose
 * target must be authorized before it is linked. Only a bare positive id
 * (number or numeric string) or an object whose only key is `id` is
 * accepted. Strapi's other relation forms ({ connect }, { set }, arrays,
 * `{ id, connect }`, ...) are reported as present but invalid, so a caller
 * cannot slip a relation past the check that the id it validated is the one
 * Strapi stores.
 *
 * @returns {{ present: boolean, id: number|null }} present is false for
 *   undefined/null; id is null when present but not in an accepted form.
 */
function parseRelationId(value) {
  if (value === undefined || value === null) return { present: false, id: null };
  if (typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    return { present: true, id: keys.length === 1 && keys[0] === "id" ? toId(value.id) : null };
  }
  return { present: true, id: toId(value) };
}

module.exports = { parseRelationId };
