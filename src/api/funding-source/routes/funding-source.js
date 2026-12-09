'use strict';

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::funding-source.funding-source', {
  only: ['find', 'findOne'],
});
