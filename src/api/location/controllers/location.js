const { t } = require("../../../utils/i18n");
const { resolveUserScope } = require("../../../utils/scope-resolver");
const { parseRelationId } = require("../../../utils/relation-id");
const { ROLES } = require("../../../utils/roles");
const { parseIds } = require("../../../utils/dashboard-filters");
'use strict';

/**
 * location controller
 */

const { createCoreController } = require('@strapi/strapi').factories;

async function existingMunicipalityId(strapi, value) {
  const { id } = parseRelationId(value);
  if (id === null) return null;
  const municipality = await strapi.entityService.findOne('api::municipality.municipality', id, { fields: ['id'] });
  return municipality ? id : null;
}

const POSTAL_CODE = /^\d{5}$/;
// Generous bounds of Germany: they catch swapped or mistyped values.
const BOUNDS = { latitude: [47, 55.2], longitude: [5.5, 15.5] };

const isBlank = (value) => value === null || value === undefined || value === '';

// Normalizes position and postal code in place. Returns null or the error message.
function checkPosition(data = {}) {
  if (data.postalCode !== undefined) {
    data.postalCode = isBlank(data.postalCode) ? null : String(data.postalCode).trim();
    if (data.postalCode !== null && !POSTAL_CODE.test(data.postalCode)) {
      return 'Bitte geben Sie eine fünfstellige Postleitzahl an';
    }
  }

  if (data.latitude === undefined && data.longitude === undefined) return null;
  if (isBlank(data.latitude) && isBlank(data.longitude)) {
    Object.assign(data, { latitude: null, longitude: null });
    return null;
  }
  for (const [key, [min, max]] of Object.entries(BOUNDS)) {
    const value = isBlank(data[key]) ? NaN : Number(data[key]);
    if (!(value >= min && value <= max)) {
      return 'Bitte geben Sie einen gültigen Breiten- und Längengrad in Deutschland an';
    }
    data[key] = value;
  }
  return null;
}

async function isTitleTaken(strapi, { title, municipality, exceptId }) {
  if (!title || !municipality) return false;
  const [other] = await strapi.entityService.findMany('api::location.location', {
    fields: ['id'],
    filters: {
      title: { $eqi: String(title).trim() },
      municipality: { id: municipality },
      ...(exceptId && { id: { $ne: exceptId } }),
    },
    limit: 1,
  }) || [];
  return Boolean(other);
}

const TITLE_TAKEN = 'Diesen Ort gibt es in dieser Verwaltung bereits';

module.exports = createCoreController('api::location.location', ({ strapi }) => ({
  // A guest's municipality is derived from their Ort, so an Ort must never be
  // saved without one.
  async create(ctx) {
    const data = ctx.request.body?.data;
    const municipality = await existingMunicipalityId(strapi, data?.municipality);
    if (municipality === null) return ctx.badRequest(t(ctx, "Bitte wählen Sie eine Verwaltung aus"));
    data.municipality = municipality;
    const positionError = checkPosition(data);
    if (positionError) return ctx.badRequest(t(ctx, positionError));
    if (await isTitleTaken(strapi, data)) return ctx.badRequest(t(ctx, TITLE_TAKEN));
    return super.create(ctx);
  },
  async update(ctx) {
    const data = ctx.request.body?.data;
    if (data?.municipality !== undefined) {
      const municipality = await existingMunicipalityId(strapi, data.municipality);
      if (municipality === null) return ctx.badRequest(t(ctx, "Bitte wählen Sie eine Verwaltung aus"));
      data.municipality = municipality;
    }
    const positionError = checkPosition(data);
    if (positionError) return ctx.badRequest(t(ctx, positionError));
    if (data?.title !== undefined || data?.municipality !== undefined) {
      const exceptId = Number(ctx.params.id);
      const saved = await strapi.entityService.findOne('api::location.location', exceptId, {
        fields: ['title'],
        populate: { municipality: { fields: ['id'] } },
      });
      const title = data.title ?? saved?.title;
      const municipality = data.municipality ?? saved?.municipality?.id;
      if (await isTitleTaken(strapi, { title, municipality, exceptId })) {
        return ctx.badRequest(t(ctx, TITLE_TAKEN));
      }
    }
    return super.update(ctx);
  },
  // A guest's access hangs on their Ort. For every other role it is an optional
  // profile field that an admin cannot change, so it does not block.
  async delete(ctx) {
    const guests = await strapi.db.query('api::user-detail.user-detail').count({
      where: { assignedLocation: { id: ctx.params.id }, user: { role: { type: ROLES.GUEST } } },
    });
    if (guests > 0) return ctx.forbidden(t(ctx, "locationDeleteHasGuests"));
    return super.delete(ctx);
  },
  async find(ctx) {
      const entities = await strapi.entityService.findMany(
        "api::location.location",
        {
          populate: ["municipality"],
        }
      );
      return entities;
    },
  async findByMunicipality(ctx) {
    const isAdmin = ctx.state.user.role.type === 'admin';
    const { municipalityId } = ctx.query;

    // Initialize filter with the title field selection
    const filters = {
      fields: ['title'],
    };

    // Get user's municipality/landkreis scope - for all users
    const scope = await resolveUserScope(strapi, ctx.state.user.id);
    const userLocationIds = scope ? scope.locationIds : [];

    // Check if the user has a municipality/landkreis assigned
    if (!isAdmin && !scope) {
      return ctx.forbidden(t(ctx, "locationsNoMunicipalityAssigned"));
    }

    // Apply municipality filter based on user role and parameters:
    // 1. For non-admin users: Always filter by the locations in their derived scope
    // 2. For admin users:
    //    a. If municipalityId is provided (can be comma-separated for multiple), filter by those municipalities
    //    b. Otherwise, return all locations (no filter)
    if (!isAdmin) {
      // Non-admin users always get filtered by their municipality/landkreis scope;
      // municipalityId can only narrow it, never widen it.
      filters.filters = {
        id: { $in: userLocationIds },
      };
      if (municipalityId) {
        filters.filters.municipality = { id: { $in: parseIds(municipalityId) } };
      }
    } else if (municipalityId) {
      filters.filters = { municipality: { id: { $in: parseIds(municipalityId) } } };
    }
    // If admin without municipalityId, no filter is applied - returning all locations

    const locations = await strapi.entityService.findMany('api::location.location',
      filters);
    return locations;
  },

  async findGroupedByMunicipality(ctx) {
    const filters = {
      fields: ['title'],
      populate: { municipality: { fields: ['title'] } },
    };
    const locations = await strapi.entityService.findMany('api::location.location',
      filters);
    const groupedLocations = locations.reduce((acc, location) => {
      if (!location.municipality) return acc;
      if (!acc[location.municipality.title]) {
        acc[location.municipality.title] = [];
      }
      acc[location.municipality.title].push(location.title);
      return acc;
    }, {});

    // Sort the locations alphabetically within each municipality
    Object.keys(groupedLocations).forEach(municipality => {
      groupedLocations[municipality].sort((a, b) => a.localeCompare(b));
    });

    return groupedLocations;
  }
}));
