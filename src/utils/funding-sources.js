"use strict";

const SOURCE_UID = "api::funding-source.funding-source";
const STATE_UID = "api::federal-state.federal-state";

const FIXED_SOURCES = [
  { key: "eu", title: "EU" },
  { key: "bund", title: "Bund" },
  { key: "landkreis", title: "Landkreis" },
  { key: "stiftung", title: "Stiftung" },
];

const TRANSLITERATIONS = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

function slugifyStateTitle(title) {
  return String(title)
    .toLowerCase()
    .replace(/[äöüß]/g, (char) => TRANSLITERATIONS[char])
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function loadSources(strapi) {
  return strapi.entityService.findMany(SOURCE_UID, {
    fields: ["key", "title"],
    populate: { federalState: { fields: ["id"] } },
    pagination: { limit: -1 },
  });
}

/**
 * Makes sure exactly one funding source belongs to the given federal state.
 * The source is tied to the state by the federalState relation, not by its key,
 * so renaming a state renames its source instead of creating a second one.
 * The key is kept on rename: it names the bundled logo file in the FE.
 * `sources` is the already loaded list; it is kept up to date in place.
 */
async function syncStateSource(strapi, state, sources) {
  const list = sources || (await loadSources(strapi));

  const linked = list.find((source) => source.federalState?.id === state.id);
  if (linked) {
    if (linked.title === state.title) return "unchanged";
    await strapi.entityService.update(SOURCE_UID, linked.id, { data: { title: state.title } });
    linked.title = state.title;
    return "updated";
  }

  const key = slugifyStateTitle(state.title);
  const sameKey = list.find((source) => source.key === key);
  if (sameKey && !sameKey.federalState) {
    // Created before sources were linked to states: link it.
    await strapi.entityService.update(SOURCE_UID, sameKey.id, {
      data: { title: state.title, federalState: state.id },
    });
    sameKey.title = state.title;
    sameKey.federalState = { id: state.id };
    return "linked";
  }
  if (sameKey) {
    strapi.log.warn(
      `Funding source key "${key}" for federal state ${state.id} is already used by another state`
    );
    return "skipped";
  }

  const created = await strapi.entityService.create(SOURCE_UID, {
    data: { key, title: state.title, federalState: state.id },
  });
  list.push({ ...created, key, title: state.title, federalState: { id: state.id } });
  return "created";
}

async function findStateSourceIds(strapi, stateIds) {
  if (!stateIds.length) return [];
  const linked = await strapi.entityService.findMany(SOURCE_UID, {
    fields: ["id"],
    filters: { federalState: { id: { $in: stateIds } } },
    pagination: { limit: -1 },
  });
  return linked.map((source) => source.id);
}

async function deleteSources(strapi, sourceIds) {
  for (const id of sourceIds) {
    await strapi.entityService.delete(SOURCE_UID, id);
  }
  return { deleted: sourceIds.length };
}

async function seedFundingSources(strapi) {
  const sources = await loadSources(strapi);
  const states = await strapi.entityService.findMany(STATE_UID, {
    fields: ["title"],
    pagination: { limit: -1 },
  });

  const counts = { created: 0, updated: 0, linked: 0 };

  for (const fixed of FIXED_SOURCES) {
    if (sources.some((source) => source.key === fixed.key)) continue;
    const created = await strapi.entityService.create(SOURCE_UID, { data: fixed });
    sources.push({ ...created, ...fixed });
    counts.created += 1;
  }

  for (const state of states) {
    const outcome = await syncStateSource(strapi, state, sources);
    if (outcome in counts) counts[outcome] += 1;
  }

  return counts;
}

module.exports = {
  FIXED_SOURCES,
  slugifyStateTitle,
  syncStateSource,
  findStateSourceIds,
  deleteSources,
  seedFundingSources,
};
