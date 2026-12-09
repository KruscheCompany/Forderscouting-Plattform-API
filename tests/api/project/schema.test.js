'use strict';

const projectSchema = require('../../../src/api/project/content-types/project/schema.json');
const landkreisSchema = require('../../../src/api/landkreis/content-types/landkreis/schema.json');
const prioritizedProjectSchema = require('../../../src/api/prioritized-project/content-types/prioritized-project/schema.json');

describe('project landkreis relation', () => {
  it('links a project to one landkreis, inversed by projects', () => {
    expect(projectSchema.attributes.landkreis).toEqual({
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::landkreis.landkreis',
      inversedBy: 'projects',
    });
  });
});

describe('landkreis projects back-relation', () => {
  it('maps the projects back-relation to the project landkreis attribute', () => {
    expect(landkreisSchema.attributes.projects).toEqual({
      type: 'relation',
      relation: 'oneToMany',
      target: 'api::project.project',
      mappedBy: 'landkreis',
      private: true,
    });
  });

  it('keeps the projects back-relation private so it cannot be populated through the content API', () => {
    expect(landkreisSchema.attributes.projects.private).toBe(true);
  });
});

describe('prioritized-project landkreis relation', () => {
  it('links a district priority list entry to one landkreis', () => {
    expect(prioritizedProjectSchema.attributes.landkreis).toEqual({
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::landkreis.landkreis',
    });
  });
});
