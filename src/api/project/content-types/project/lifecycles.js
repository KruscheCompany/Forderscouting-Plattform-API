"use strict";

const { ApplicationError } = require("@strapi/utils").errors;
const { SENT_TO_FUNDING, GRANT_NOTICE } = require("../../../../utils/project-status");

const STATUS_TIMESTAMP_FIELD = {
  [SENT_TO_FUNDING]: "sentToFundingAt",
  [GRANT_NOTICE]: "grantNoticeAt",
};

const isEmptyId = (id) => id === null || id === undefined || id === "";

// What an update does to a single relation: "set" links one (a bare id, an
// { id } object or a non-empty connect/set list), "clear" removes it (null,
// "", { id: null }, an empty list or set, a disconnect), "unchanged" leaves the
// stored link (key absent, an empty connect).
const relationChange = (value) => {
  if (value === undefined) return "unchanged";
  if (value === null || value === "") return "clear";
  if (typeof value !== "object") return "set";
  if (Array.isArray(value)) return value.length > 0 ? "set" : "clear";
  if ("id" in value) return isEmptyId(value.id) ? "clear" : "set";
  if (["connect", "set"].some((key) => Array.isArray(value[key]) && value[key].length > 0)) return "set";
  if (Array.isArray(value.set) || (Array.isArray(value.disconnect) && value.disconnect.length > 0)) return "clear";
  return "unchanged";
};

const DISTRICT_PROJECT_MESSAGE = "Ein Landkreis-Projekt kann keiner Verwaltung zugeordnet werden";
const BOTH_LEVELS_MESSAGE =
  "Ein Projekt kann nicht gleichzeitig einer Verwaltung und einem Landkreis zugeordnet werden";

// A project belongs to a municipality or to a landkreis (district-level),
// never to both. An update that links one while the other stays set is refused.
// A district project never gets a municipality, not even when the same update
// clears its landkreis; a municipal project may become district-level when the
// same update clears its municipality.
const assertSingleLevel = async (data, id) => {
  const municipality = relationChange(data.municipality);
  const landkreis = relationChange(data.landkreis);
  if (municipality !== "set" && landkreis !== "set") return;
  if (municipality === "set" && landkreis === "set") throw new ApplicationError(BOTH_LEVELS_MESSAGE);
  if (municipality === "clear") return;

  const stored = await strapi.db.query("api::project.project").findOne({
    where: { id },
    select: ["id"],
    populate: { landkreis: { select: ["id"] }, municipality: { select: ["id"] } },
  });
  if (!stored) return;
  if (municipality === "set" && stored.landkreis) throw new ApplicationError(DISTRICT_PROJECT_MESSAGE);
  if (landkreis === "set" && stored.municipality) throw new ApplicationError(BOTH_LEVELS_MESSAGE);
};

module.exports = {
  async beforeUpdate(event) {
    const { data, where } = event.params;
    if (!data || !where || !where.id) return;
    await assertSingleLevel(data, where.id);
    const field = STATUS_TIMESTAMP_FIELD[data.status];
    if (!field) return;

    const stored = await strapi.db
      .query("api::project.project")
      .findOne({ where: { id: where.id }, select: ["status"] });
    // The edit form sends the unchanged status back on every save; only a real change counts.
    if (!stored || stored.status === data.status) return;

    data[field] = new Date().toISOString();
  },

  async afterUpdate(event) {
    const { params, result } = event;
    const submittedMatches = params.data && params.data.fundingMatches;
    // fundingCheckSteps is only ever sent alongside fundingMatches by the funding-check
    // submit flow (ProjectFundingCheckCreate.vue's performFundingUpdate) - gating on it
    // too keeps this reconciliation from firing on some other update that happens to
    // round-trip an unchanged fundingMatches array for an unrelated reason.
    if (!Array.isArray(submittedMatches) || submittedMatches.length === 0 || !params.data.fundingCheckSteps) {
      return;
    }

    // Re-evaluated on every submit (not just the first) so a suggestion the user
    // accepted but later deselects, or vice versa, keeps tracking their latest decision.
    // Includes "ignored" here too - a suggestion dismissed via the ignore endpoint never
    // enters fundingMatches in the first place, so its external_id can never match below
    // and it stays untouched; only suggestions actually sitting in the grid (accepted at
    // some point) can ever be re-evaluated here.
    const reconsiderableSuggestions = await strapi.entityService.findMany(
      "api::funding-suggestion.funding-suggestion",
      {
        filters: { project: { id: result.id }, status: { $in: ["notified", "accepted", "ignored"] } },
      }
    );
    if (reconsiderableSuggestions.length === 0) {
      return;
    }

    const submittedByExternalId = new Map(
      submittedMatches
        .filter((match) => match.external_id)
        .map((match) => [parseInt(match.external_id, 10), match])
    );

    for (const suggestion of reconsiderableSuggestions) {
      const submitted = submittedByExternalId.get(suggestion.external_id);
      if (!submitted) continue;
      await strapi.entityService.update(
        "api::funding-suggestion.funding-suggestion",
        suggestion.id,
        { data: { status: submitted.selected ? "accepted" : "ignored" } }
      );
    }
  },
};
