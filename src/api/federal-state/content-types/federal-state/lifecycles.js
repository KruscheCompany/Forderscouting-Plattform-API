"use strict";

const {
  syncStateSource,
  findStateSourceIds,
  deleteSources,
} = require("../../../../utils/funding-sources");

const STATE_UID = "api::federal-state.federal-state";

// Keeps each federal state's funding source in step with the state.
// A failure is logged and never blocks saving the state: the bootstrap
// seed repairs a missing or stale source on the next boot.
async function safely(action, run) {
  try {
    await run();
  } catch (error) {
    strapi.log.error(`Funding source ${action} failed: ${error.message}`);
  }
}

// Deleting a state removes its funding source. The source ids are looked up
// before the delete (the link still exists then) and the sources are deleted
// only after the state delete succeeded, so a failed delete loses nothing.
async function rememberSources(event, stateIds) {
  event.state = event.state || {};
  event.state.fundingSourceIds = [];
  if (!stateIds.length) return;
  await safely("lookup", async () => {
    event.state.fundingSourceIds = await findStateSourceIds(strapi, stateIds);
  });
}

async function deleteRememberedSources(event) {
  const ids = event.state?.fundingSourceIds || [];
  if (!ids.length) return;
  await safely("removal", () => deleteSources(strapi, ids));
}

module.exports = {
  async afterCreate({ result }) {
    await safely("sync", () => syncStateSource(strapi, result));
  },

  async afterUpdate({ result }) {
    if (!result?.id || !result.title) return;
    await safely("sync", () => syncStateSource(strapi, result));
  },

  async beforeDelete(event) {
    const id = event.params?.where?.id;
    await rememberSources(event, id ? [id] : []);
  },

  async afterDelete(event) {
    await deleteRememberedSources(event);
  },

  // Bulk delete in the Content Manager goes through deleteMany, not delete.
  async beforeDeleteMany(event) {
    let stateIds = [];
    await safely("lookup", async () => {
      const states = await strapi.db
        .query(STATE_UID)
        .findMany({ where: event.params?.where || {}, select: ["id"] });
      stateIds = states.map((state) => state.id);
    });
    await rememberSources(event, stateIds);
  },

  async afterDeleteMany(event) {
    await deleteRememberedSources(event);
  },
};
