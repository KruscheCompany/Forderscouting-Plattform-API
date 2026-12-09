const schema = require('../../../src/api/funding-source/content-types/funding-source/schema.json');

describe('funding-source schema', () => {
  it('keeps the fundings back-relation private so it cannot be populated or filtered through the content API', () => {
    expect(schema.attributes.fundings.private).toBe(true);
  });
});

describe('funding-source federalState link', () => {
  it('ties a state source to its federal state so renames do not create duplicates', () => {
    expect(schema.attributes.federalState).toMatchObject({
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::federal-state.federal-state',
    });
  });
});

describe('funding-source routes', () => {
  it('exposes read-only endpoints (logos are managed in the Strapi admin panel)', () => {
    jest.resetModules();
    jest.doMock('@strapi/strapi', () => ({
      factories: { createCoreRouter: (uid, config) => config },
    }));
    const routes = require('../../../src/api/funding-source/routes/funding-source.js');
    expect(routes.only).toEqual(['find', 'findOne']);
  });
});
