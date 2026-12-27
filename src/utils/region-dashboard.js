"use strict";

const {
  SENT_TO_FUNDING,
  GRANT_NOTICE,
  REJECTION_NOTICE,
  IN_IMPLEMENTATION,
  COMPLETED,
  STOPPED,
  isApproved,
  isSubmitted,
  funnelKey,
} = require("./project-status");
const { planSums } = require("./financial-plan");

const IN_PROGRESS = "inProgress";
const STATUS_ORDER = [
  IN_PROGRESS,
  SENT_TO_FUNDING,
  GRANT_NOTICE,
  IN_IMPLEMENTATION,
  COMPLETED,
  STOPPED,
  REJECTION_NOTICE,
];

const DAY_MS = 24 * 60 * 60 * 1000;
const PLAUSIBLE_YEARS = { from: 1990, to: 2100 };

const roundTo = (value, digits) => Number(value.toFixed(digits));
const sum = (items, pick) => roundTo(items.reduce((total, item) => total + pick(item), 0), 2);
const percentOf = (part, total) => (total > 0 ? roundTo((part / total) * 100, 1) : 0);
const listOf = (value) => String(value ?? "").split(",").map((part) => part.trim()).filter(Boolean);
const byTitle = (a, b) => a.title.localeCompare(b.title, "de");

function yearOf(date) {
  if (!date) return null;
  const year = Number(String(date).slice(0, 4));
  return year >= PLAUSIBLE_YEARS.from && year <= PLAUSIBLE_YEARS.to ? year : null;
}

const withSums = (projects) => projects.map((project) => ({ ...project, sums: planSums(project.financialPlan) }));

function successRate(projects) {
  const approved = projects.filter(isApproved).length;
  const decidedOrSubmitted = projects.filter(isSubmitted).length;
  return {
    approved,
    decidedOrSubmitted,
    percent: decidedOrSubmitted > 0 ? percentOf(approved, decidedOrSubmitted) : null,
  };
}

function approvalTime(projects) {
  const durations = projects
    .filter((project) => isApproved(project) && project.sentToFundingAt && project.grantNoticeAt)
    .map((project) => new Date(project.grantNoticeAt) - new Date(project.sentToFundingAt))
    .filter((duration) => duration >= 0);
  const total = durations.reduce((all, duration) => all + duration, 0);
  return {
    averageDays: durations.length > 0 ? roundTo(total / durations.length / DAY_MS, 1) : null,
    projects: durations.length,
  };
}

function statusCounts(projects) {
  return STATUS_ORDER.map((status) => {
    const count = projects.filter((project) => funnelKey(project) === status).length;
    return { status, count, percent: percentOf(count, projects.length) };
  });
}

function completionYears(approved) {
  const dated = approved.filter((project) => yearOf(project.plannedEnd) !== null);
  const years = dated.map((project) => yearOf(project.plannedEnd));
  const first = Math.min(...years);
  const length = years.length > 0 ? Math.max(...years) - first + 1 : 0;
  return {
    years: Array.from({ length }, (_, index) => {
      const ofYear = dated.filter((project) => yearOf(project.plannedEnd) === first + index);
      return {
        year: first + index,
        ownFunds: sum(ofYear, (project) => project.sums.ownFunds),
        grantedFunding: sum(ofYear, (project) => project.sums.funding),
      };
    }),
    projectsWithoutYear: approved.length - dated.length,
  };
}

const uniqueRecords = (records) =>
  [...new Map(records.filter(Boolean).map(({ id, title }) => [id, { id, title }])).values()].sort(byTitle);

const uniqueYears = (dates) =>
  [...new Set(dates.map(yearOf).filter((year) => year !== null))].sort((a, b) => a - b);

function buildOverview(rawProjects, { withApprovalTime = false } = {}) {
  const projects = withSums(rawProjects);
  const approved = projects.filter(isApproved);
  return {
    banners: {
      totalProjects: projects.length,
      requestedFunding: sum(projects, (project) => project.sums.funding),
      grantedFunding: sum(approved, (project) => project.sums.funding),
      totalInvestment: sum(projects, (project) => project.sums.investment),
      ownFunds: sum(projects, (project) => project.sums.ownFunds),
      successRate: successRate(projects),
      ...(withApprovalTime && { approvalTime: approvalTime(projects) }),
    },
    statuses: statusCounts(projects),
    completionYears: completionYears(approved),
    filterOptions: {
      categories: uniqueRecords(projects.flatMap((project) => project.categories || [])),
      municipalities: uniqueRecords(projects.map((project) => project.municipality)),
      startYears: uniqueYears(projects.map((project) => project.plannedStart)),
      completionYears: uniqueYears(projects.map((project) => project.plannedEnd)),
    },
  };
}

const NO_CATEGORY = { id: null, title: null };

/**
 * @param {object[]} rawProjects
 * @param {{ category?: string, status?: string, startYear?: string, completionYear?: string }} [filters]
 *   comma lists; `status` takes the keys of the overview's `statuses`
 */
function buildCategoryBars(rawProjects, { category, status, startYear, completionYear } = {}) {
  const categoryIds = listOf(category);
  const statuses = listOf(status);
  const startYears = listOf(startYear).map(Number);
  const endYears = listOf(completionYear).map(Number);
  const matches = (allowed, value) => allowed.length === 0 || allowed.includes(value);

  const projects = withSums(
    rawProjects.filter(
      (project) =>
        matches(statuses, funnelKey(project)) &&
        matches(startYears, yearOf(project.plannedStart)) &&
        matches(endYears, yearOf(project.plannedEnd))
    )
  );

  const bars = new Map();
  for (const project of projects) {
    const categories = project.categories?.length > 0 ? project.categories : [NO_CATEGORY];
    for (const { id, title } of categories) {
      if (!matches(categoryIds, String(id))) continue;
      if (!bars.has(id)) bars.set(id, { id, title, projects: [] });
      bars.get(id).projects.push(project);
    }
  }

  return [...bars.values()]
    .map((bar) => ({
      id: bar.id,
      title: bar.title,
      projects: bar.projects.length,
      requestedFunding: sum(bar.projects, (project) => project.sums.funding),
      grantedFunding: sum(bar.projects.filter(isApproved), (project) => project.sums.funding),
    }))
    .sort((a, b) => b.requestedFunding - a.requestedFunding);
}

/**
 * One row per project: prioritized ones first in list order, then the most recently saved.
 *
 * @param {object[]} rawProjects
 * @param {number[]} [prioritizedIds] project ids in the order of the priority list
 */
function buildProjectList(rawProjects, prioritizedIds = []) {
  const projects = withSums(rawProjects);
  const listed = prioritizedIds.filter((id) => projects.some((project) => project.id === id));
  const priorities = new Map(listed.map((id, index) => [id, index + 1]));

  return projects
    .map((project) => ({
      id: project.id,
      title: project.title,
      updatedAt: project.updatedAt,
      status: funnelKey(project),
      priority: priorities.get(project.id) ?? null,
      categories: project.categories || [],
      municipality: project.municipality ?? null,
      landkreis: project.landkreis ?? null,
      location: project.location ?? null,
      startYear: yearOf(project.plannedStart),
      completionYear: yearOf(project.plannedEnd),
      requestedFunding: roundTo(project.sums.funding, 2),
      grantedFunding: isApproved(project) ? roundTo(project.sums.funding, 2) : 0,
    }))
    .sort(
      (a, b) =>
        (a.priority ?? Infinity) - (b.priority ?? Infinity) || new Date(b.updatedAt) - new Date(a.updatedAt)
    );
}

module.exports = { buildOverview, buildCategoryBars, buildProjectList };
