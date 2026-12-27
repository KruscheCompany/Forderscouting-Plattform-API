"use strict";

const { buildOverview, buildCategoryBars, buildProjectList } = require("../../src/utils/region-dashboard");

const plan = (investment, funding, own) => ({
  costAndFinance: [
    { title: "Gesamtinvestition", value: investment },
    { title: "Fördermittel", value: funding },
    { title: "Eigenmittel", value: own },
    { title: "Drittmittel", value: "" },
  ],
});

const CLIMATE = { id: 1, title: "Klimaschutz" };
const MOBILITY = { id: 2, title: "Mobilität" };

const project = (overrides = {}) => ({
  id: 1,
  status: null,
  projectStatus: null,
  plannedStart: null,
  plannedEnd: null,
  sentToFundingAt: null,
  grantNoticeAt: null,
  categories: [CLIMATE],
  municipality: null,
  financialPlan: plan("1.000,00", "600,00", "400,00"),
  ...overrides,
});

describe("overview banners", () => {
  const ALL_STATES = [
    project({ id: 1 }),
    project({ id: 2, status: "sentToFunding" }),
    project({ id: 3, status: "grantNotice" }),
    project({ id: 4, status: "grantNotice", projectStatus: "inImplementation" }),
    project({ id: 5, status: "grantNotice", projectStatus: "completed" }),
    project({ id: 6, status: "grantNotice", projectStatus: "stoppedOrPostponed" }),
    project({ id: 7, status: "rejectionNotice" }),
    project({ id: 8, status: "rejectionNotice", projectStatus: "completed" }),
  ];

  test("requested, investment and own funds cover all projects, granted only approved ones that were not stopped", () => {
    expect(buildOverview(ALL_STATES).banners).toMatchObject({
      totalProjects: 8,
      requestedFunding: 4800,
      grantedFunding: 1800,
      totalInvestment: 8000,
      ownFunds: 3200,
    });
  });

  test("success rate ignores in-progress and stopped projects and keeps a rejected project rejected", () => {
    // approved 3, 4, 5 of submitted 2 + approved 3, 4, 5 + rejected 7, 8
    expect(buildOverview(ALL_STATES).banners.successRate).toEqual({ approved: 3, decidedOrSubmitted: 6, percent: 50 });
  });

  test("success rate is null while nothing was submitted", () => {
    expect(buildOverview([project()]).banners.successRate).toEqual({
      approved: 0,
      decidedOrSubmitted: 0,
      percent: null,
    });
  });

  test("sums do not carry floating point noise", () => {
    const cents = [project({ financialPlan: plan("0,10", "0,10", "0,10") }), project({ financialPlan: plan("0,20", "0,20", "0,20") })];
    expect(buildOverview(cents).banners.totalInvestment).toBe(0.3);
  });

  describe("average time to approval", () => {
    const approvedAfter = (days, overrides = {}) =>
      project({
        status: "grantNotice",
        sentToFundingAt: "2026-01-01T00:00:00.000Z",
        grantNoticeAt: new Date(Date.UTC(2026, 0, 1 + days)).toISOString(),
        ...overrides,
      });

    test("is left out unless asked for", () => {
      expect(buildOverview([approvedAfter(10)]).banners).not.toHaveProperty("approvalTime");
    });

    test("averages approved projects that have both dates", () => {
      const projects = [
        approvedAfter(10),
        approvedAfter(21),
        approvedAfter(500, { status: "rejectionNotice" }),
        approvedAfter(500, { sentToFundingAt: null }),
        approvedAfter(-5),
      ];
      expect(buildOverview(projects, { withApprovalTime: true }).banners.approvalTime).toEqual({
        averageDays: 15.5,
        projects: 2,
      });
    });

    test("is null without any measured project", () => {
      expect(buildOverview([project()], { withApprovalTime: true }).banners.approvalTime).toEqual({
        averageDays: null,
        projects: 0,
      });
    });
  });
});

describe("overview charts", () => {
  test("each project has exactly one status and every status is listed", () => {
    const { statuses } = buildOverview([
      project(),
      project({ status: "grantNotice" }),
      project({ status: "grantNotice", projectStatus: "completed" }),
      project({ status: "rejectionNotice", projectStatus: "completed" }),
    ]);
    expect(statuses).toEqual([
      { status: "inProgress", count: 1, percent: 25 },
      { status: "sentToFunding", count: 0, percent: 0 },
      { status: "grantNotice", count: 1, percent: 25 },
      { status: "inImplementation", count: 0, percent: 0 },
      { status: "completed", count: 1, percent: 25 },
      { status: "stoppedOrPostponed", count: 0, percent: 0 },
      { status: "rejectionNotice", count: 1, percent: 25 },
    ]);
  });

  test("no projects give zero percent, not NaN", () => {
    expect(buildOverview([]).statuses.every((s) => s.count === 0 && s.percent === 0)).toBe(true);
  });

  test("the line chart sums approved projects by completion year and fills gaps", () => {
    const { completionYears } = buildOverview([
      project({ status: "grantNotice", plannedEnd: "2027-12-31" }),
      project({ status: "grantNotice", projectStatus: "completed", plannedEnd: "2025-01-01" }),
      project({ status: "grantNotice", plannedEnd: "2027-01-01" }),
      project({ status: "grantNotice", plannedEnd: null }),
      project({ status: "sentToFunding", plannedEnd: "2030-01-01" }),
    ]);
    expect(completionYears).toEqual({
      years: [
        { year: 2025, ownFunds: 400, grantedFunding: 600 },
        { year: 2026, ownFunds: 0, grantedFunding: 0 },
        { year: 2027, ownFunds: 800, grantedFunding: 1200 },
      ],
      projectsWithoutYear: 1,
    });
  });

  test("a mistyped far-off year does not fill thousands of years", () => {
    const { completionYears } = buildOverview([
      project({ status: "grantNotice", plannedEnd: "0202-01-01" }),
      project({ status: "grantNotice", plannedEnd: "2027-01-01" }),
    ]);
    expect(completionYears.years.map((y) => y.year)).toEqual([2027]);
    expect(completionYears.projectsWithoutYear).toBe(1);
  });

  test("filter options come from the projects themselves", () => {
    const { filterOptions } = buildOverview([
      project({ plannedStart: "2026-02-01", plannedEnd: "2028-02-01", categories: [MOBILITY, CLIMATE], municipality: { id: 11, title: "Seeheim" } }),
      project({ plannedStart: "2025-02-01", plannedEnd: "2028-05-01", municipality: { id: 10, title: "Musterdorf" } }),
    ]);
    expect(filterOptions).toEqual({
      categories: [CLIMATE, MOBILITY],
      municipalities: [
        { id: 10, title: "Musterdorf" },
        { id: 11, title: "Seeheim" },
      ],
      startYears: [2025, 2026],
      completionYears: [2028],
    });
  });
});

describe("category bars", () => {
  test("a project counts in each of its categories, largest request first", () => {
    const bars = buildCategoryBars([
      project({ categories: [CLIMATE, MOBILITY], status: "grantNotice" }),
      project({ categories: [MOBILITY], status: "sentToFunding" }),
    ]);
    expect(bars).toEqual([
      { id: 2, title: "Mobilität", projects: 2, requestedFunding: 1200, grantedFunding: 600 },
      { id: 1, title: "Klimaschutz", projects: 1, requestedFunding: 600, grantedFunding: 600 },
    ]);
  });

  test("projects without a category are kept in a group of their own", () => {
    expect(buildCategoryBars([project({ categories: [] })])).toEqual([
      { id: null, title: null, projects: 1, requestedFunding: 600, grantedFunding: 0 },
    ]);
  });

  test("a category filter shows only the chosen bars", () => {
    const projects = [project({ categories: [CLIMATE, MOBILITY] }), project({ categories: [MOBILITY] })];
    expect(buildCategoryBars(projects, { category: "1" }).map((b) => b.id)).toEqual([1]);
    expect(buildCategoryBars(projects, { category: "1,2" }).map((b) => b.id)).toEqual([2, 1]);
  });

  test("the status filter uses the same single status as the pie chart", () => {
    const projects = [
      project({ status: "grantNotice" }),
      project({ status: "grantNotice", projectStatus: "completed" }),
      project({ status: "rejectionNotice", projectStatus: "completed" }),
      project(),
    ];
    expect(buildCategoryBars(projects, { status: "completed" })[0].projects).toBe(1);
    expect(buildCategoryBars(projects, { status: "grantNotice" })[0].projects).toBe(1);
    expect(buildCategoryBars(projects, { status: "inProgress,rejectionNotice" })[0].projects).toBe(2);
  });

  test("start and completion year filter together", () => {
    const projects = [
      project({ plannedStart: "2026-01-01", plannedEnd: "2027-01-01" }),
      project({ plannedStart: "2026-01-01", plannedEnd: "2028-01-01" }),
      project(),
    ];
    expect(buildCategoryBars(projects, { startYear: "2026" })[0].projects).toBe(2);
    expect(buildCategoryBars(projects, { startYear: "2026", completionYear: "2028" })[0].projects).toBe(1);
    expect(buildCategoryBars(projects, { completionYear: "2031" })).toEqual([]);
  });
});

describe("project list", () => {
  const listed = (overrides) => project({ title: "Idee", updatedAt: "2026-01-01T00:00:00.000Z", ...overrides });

  test("a row carries what the table and its filters need", () => {
    const [row] = buildProjectList([
      listed({
        id: 7,
        status: "grantNotice",
        projectStatus: "inImplementation",
        plannedStart: "2026-03-01",
        plannedEnd: "2028-03-01",
        municipality: { id: 10, title: "Musterdorf" },
        location: { id: 7, title: "Viöl", latitude: 54.56, longitude: 9.18 },
      }),
    ]);
    expect(row).toEqual({
      id: 7,
      title: "Idee",
      updatedAt: "2026-01-01T00:00:00.000Z",
      status: "inImplementation",
      priority: null,
      categories: [CLIMATE],
      municipality: { id: 10, title: "Musterdorf" },
      landkreis: null,
      location: { id: 7, title: "Viöl", latitude: 54.56, longitude: 9.18 },
      startYear: 2026,
      completionYear: 2028,
      requestedFunding: 600,
      grantedFunding: 600,
    });
  });

  test("prioritized projects come first in their list order, the rest newest first", () => {
    const rows = buildProjectList(
      [
        listed({ id: 1, updatedAt: "2026-01-01T00:00:00.000Z" }),
        listed({ id: 2, updatedAt: "2026-05-01T00:00:00.000Z" }),
        listed({ id: 3, updatedAt: "2026-02-01T00:00:00.000Z" }),
        listed({ id: 4, updatedAt: "2025-01-01T00:00:00.000Z" }),
      ],
      [4, 99, 1]
    );
    expect(rows.map(({ id, priority }) => [id, priority])).toEqual([[4, 1], [1, 2], [2, null], [3, null]]);
  });

  test("a project without a financial plan has no amounts", () => {
    const [row] = buildProjectList([listed({ status: "grantNotice", financialPlan: null })]);
    expect(row).toMatchObject({ requestedFunding: 0, grantedFunding: 0 });
  });

  test("the rows of a category add up to its bars", () => {
    const projects = [
      listed({ id: 1 }),
      listed({ id: 2, status: "grantNotice" }),
      listed({ id: 3, status: "grantNotice", projectStatus: "stoppedOrPostponed" }),
      listed({ id: 4, status: "rejectionNotice" }),
      listed({ id: 5, status: "grantNotice", categories: [CLIMATE, MOBILITY] }),
    ];
    const rows = buildProjectList(projects);
    for (const bar of buildCategoryBars(projects)) {
      const ofBar = rows.filter(({ categories }) => categories.some(({ id }) => id === bar.id));
      const total = (key) => ofBar.reduce((all, row) => all + row[key], 0);
      expect(ofBar).toHaveLength(bar.projects);
      expect(total("requestedFunding")).toBe(bar.requestedFunding);
      expect(total("grantedFunding")).toBe(bar.grantedFunding);
    }
  });
});
