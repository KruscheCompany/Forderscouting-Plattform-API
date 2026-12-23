"use strict";

const { planDistrictMigration } = require("../../scripts/hierarchy/district-plan");

// Prod-shaped: Landkreis 4 "Donnersbergkreis" with placeholder municipality 73
// and a real municipality 80; Landkreis 11 "Stadt Flensburg" whose municipality
// 75 has the same name but is a real city, not a placeholder.
const makeSnapshot = (overrides = {}) => ({
  placeholderTitles: ["Donnersbergkreis"],
  landkreise: [
    { id: 4, title: "Donnersbergkreis" },
    { id: 11, title: "Stadt Flensburg" },
  ],
  municipalities: [
    { id: 73, title: "Donnersbergkreis" },
    { id: 75, title: "Stadt Flensburg" },
    { id: 80, title: "Kirchheimbolanden" },
  ],
  users: [],
  projects: [],
  ...overrides,
});

const user = (userId, roleType, levels = {}) => ({
  userId,
  userDetailId: userId + 1000,
  username: `user${userId}`,
  roleType,
  municipality: null,
  landkreis: null,
  ...levels,
});

const project = (id, levels = {}) => ({
  id,
  title: `Projekt ${id}`,
  ownerUserId: null,
  municipality: null,
  landkreis: null,
  ...levels,
});

describe("planDistrictMigration - placeholders", () => {
  test("only listed titles that match a Landkreis are placeholders", () => {
    const { placeholders, report } = planDistrictMigration(makeSnapshot());

    expect(placeholders).toEqual([{ municipalityId: 73, title: "Donnersbergkreis", landkreisId: 4 }]);
    expect(report.sameNameNotPlaceholder).toEqual([{ municipalityId: 75, title: "Stadt Flensburg" }]);
  });

  test("a listed title without a matching municipality or Landkreis is reported", () => {
    const { placeholders, report } = planDistrictMigration(
      makeSnapshot({ placeholderTitles: ["Donnersbergkreis", "Kreis Nordfriesland"] })
    );

    expect(placeholders.map((p) => p.municipalityId)).toEqual([73]);
    expect(report.placeholderTitlesNotFound).toEqual(["Kreis Nordfriesland"]);
  });

  test("titles match ignoring case and surrounding spaces", () => {
    const { placeholders } = planDistrictMigration(
      makeSnapshot({ municipalities: [{ id: 73, title: " donnersbergkreis " }] })
    );

    expect(placeholders).toEqual([{ municipalityId: 73, title: " donnersbergkreis ", landkreisId: 4 }]);
  });
});

describe("planDistrictMigration - users", () => {
  test("a landkreis-only user becomes landkreis_user and keeps the Landkreis", () => {
    const { userUpdates } = planDistrictMigration(
      makeSnapshot({ users: [user(1, "authenticated", { landkreis: 4 })] })
    );

    expect(userUpdates).toEqual([
      expect.objectContaining({ userId: 1, fromRole: "authenticated", toRole: "landkreis_user", landkreisId: 4, clearMunicipality: false }),
    ]);
  });

  test("a user of a placeholder gets its Landkreis, loses the municipality and becomes landkreis_user", () => {
    const { userUpdates } = planDistrictMigration(
      makeSnapshot({ users: [user(2, "authenticated", { municipality: 73 })] })
    );

    expect(userUpdates).toEqual([
      expect.objectContaining({ userId: 2, toRole: "landkreis_user", landkreisId: 4, clearMunicipality: true }),
    ]);
  });

  test("a leader of a placeholder becomes landkreis_leader", () => {
    const { userUpdates } = planDistrictMigration(
      makeSnapshot({ users: [user(3, "leader", { municipality: 73 })] })
    );

    expect(userUpdates[0]).toEqual(expect.objectContaining({ toRole: "landkreis_leader", landkreisId: 4 }));
  });

  test("a second leader for the same Landkreis becomes landkreis_user and is reported", () => {
    const { userUpdates, report } = planDistrictMigration(
      makeSnapshot({ users: [user(3, "leader", { municipality: 73 }), user(5, "leader", { municipality: 73 })] })
    );

    expect(userUpdates.map((u) => [u.userId, u.toRole])).toEqual([
      [3, "landkreis_leader"],
      [5, "landkreis_user"],
    ]);
    expect(report.leaderConflicts).toEqual([expect.objectContaining({ userId: 5, landkreisId: 4 })]);
  });

  test("an existing landkreis_leader blocks promoting another one", () => {
    const { userUpdates, report } = planDistrictMigration(
      makeSnapshot({ users: [user(9, "landkreis_leader", { landkreis: 4 }), user(3, "leader", { municipality: 73 })] })
    );

    expect(userUpdates).toEqual([expect.objectContaining({ userId: 3, toRole: "landkreis_user" })]);
    expect(report.leaderConflicts).toEqual([expect.objectContaining({ userId: 3 })]);
  });

  test("users of real municipalities, admins, guests and district roles are left alone", () => {
    const { userUpdates } = planDistrictMigration(
      makeSnapshot({
        users: [
          user(10, "authenticated", { municipality: 80 }),
          user(11, "leader", { municipality: 75 }),
          user(12, "admin", { landkreis: 4 }),
          user(13, "landkreis_user", { landkreis: 4 }),
          user(14, "guest"),
        ],
      })
    );

    expect(userUpdates).toEqual([]);
  });

  test("a guest whose location lies in a placeholder is reported, not changed", () => {
    const { userUpdates, report } = planDistrictMigration(
      makeSnapshot({ users: [user(14, "guest", { locationMunicipality: 73 })] })
    );

    expect(userUpdates).toEqual([]);
    expect(report.guestsInPlaceholders).toEqual([expect.objectContaining({ userId: 14 })]);
  });
});

describe("planDistrictMigration - projects", () => {
  test("a project of a placeholder becomes a district project of its Landkreis", () => {
    const { projectUpdates } = planDistrictMigration(
      makeSnapshot({ projects: [project(100, { municipality: 73 })] })
    );

    expect(projectUpdates).toEqual([
      expect.objectContaining({ projectId: 100, landkreisId: 4, clearMunicipality: true, reason: "placeholder" }),
    ]);
  });

  test("a project without municipality gets the Landkreis its owner has after the migration", () => {
    const { projectUpdates } = planDistrictMigration(
      makeSnapshot({
        users: [user(2, "authenticated", { municipality: 73 })],
        projects: [project(101, { ownerUserId: 2 })],
      })
    );

    expect(projectUpdates).toEqual([
      expect.objectContaining({ projectId: 101, landkreisId: 4, clearMunicipality: false, reason: "owner" }),
    ]);
  });

  test("a project without municipality whose owner has no Landkreis is reported", () => {
    const { projectUpdates, report } = planDistrictMigration(
      makeSnapshot({
        users: [user(10, "authenticated", { municipality: 80 })],
        projects: [project(102, { ownerUserId: 10 }), project(103)],
      })
    );

    expect(projectUpdates).toEqual([]);
    expect(report.projectsWithoutArea.map((p) => p.projectId)).toEqual([102, 103]);
  });

  test("projects of real municipalities and projects that already have a Landkreis are left alone", () => {
    const { projectUpdates } = planDistrictMigration(
      makeSnapshot({ projects: [project(104, { municipality: 80 }), project(105, { landkreis: 4 })] })
    );

    expect(projectUpdates).toEqual([]);
  });
});

test("fundings are never part of the plan", () => {
  const plan = planDistrictMigration(makeSnapshot({ projects: [project(100, { municipality: 73 })] }));

  expect(plan).not.toHaveProperty("fundingUpdates");
});

test("running the plan on its own result changes nothing", () => {
  const snapshot = makeSnapshot({
    users: [user(1, "landkreis_user", { landkreis: 4 })],
    projects: [project(100, { landkreis: 4 }), project(101, { landkreis: 4, ownerUserId: 1 })],
  });

  const plan = planDistrictMigration(snapshot);

  expect(plan.userUpdates).toEqual([]);
  expect(plan.projectUpdates).toEqual([]);
});
