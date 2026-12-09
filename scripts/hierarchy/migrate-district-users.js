#!/usr/bin/env node
/**
 * Moves district staff onto the Landkreis roles (PAV-218).
 *
 * Before the roles existed, district staff were onboarded either as
 * `authenticated`/`leader` users with only a Landkreis, or as users of a
 * placeholder municipality named after their district (PLACEHOLDER_TITLES).
 * This script:
 *
 *   1. gives those users the role landkreis_user, or landkreis_leader for a
 *      former leader (one per Landkreis; further ones become landkreis_user
 *      and are reported), with their Landkreis and no municipality;
 *   2. turns projects of a placeholder into district projects of its Landkreis,
 *      and gives projects without any area the Landkreis of their owner.
 *
 * Placeholder municipalities and fundings are kept as they are. See
 * district-plan.js for the rules. Needs the PAV-218 schema (projects_landkreis_links) and roles, i.e.
 * BE >= 6.35.0 deployed on that environment.
 *
 * Usage:
 *   node scripts/hierarchy/migrate-district-users.js --env=<local|dev|stage|prod> [--apply] [--yes]
 *
 *   (no flag)  dry run: print the plan and the report, write nothing.
 *   --apply    write the plan in one transaction.
 *   --yes      skip the extra "type prod" confirmation for prod.
 */

const { resolveEnvironment, createConnection, confirmProdWrite, query } = require('../lib/db-env')
const { planDistrictMigration } = require('./district-plan')

// Municipalities that stand for a whole district. "Stadt Flensburg" also
// shares its name with a Landkreis but is a real city, so it is not listed.
const PLACEHOLDER_TITLES = [
  'Kreis Nordfriesland',
  'Kreis Ostholstein',
  'Landkreis Bernkastel-Wittlich',
  'Landkreis Kusel',
  'Landkreis Kaiserslautern',
  'Landkreis Bad Kreuznach',
  'Donnersbergkreis',
]

function parseArgs(argv) {
  const args = { env: null, apply: false, yes: false }
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--env=')) args.env = arg.slice('--env='.length)
    else if (arg === '--apply') args.apply = true
    else if (arg === '--yes') args.yes = true
  }
  return args
}

async function checkPreconditions(connection) {
  const missing = []
  const hasProjectLandkreis = (await query(connection, "SHOW TABLES LIKE 'projects_landkreis_links'")).length > 0
  if (!hasProjectLandkreis) missing.push('table projects_landkreis_links (deploy BE >= 6.35.0 first)')
  const roles = await query(connection, 'SELECT id, type FROM up_roles')
  const roleId = Object.fromEntries(roles.map((r) => [r.type, r.id]))
  ;['landkreis_user', 'landkreis_leader'].forEach((type) => {
    if (!roleId[type]) missing.push(`role ${type} (the deploy's yarn cs import creates it)`)
  })
  return { missing, roleId, hasProjectLandkreis }
}

async function loadSnapshot(connection, hasProjectLandkreis) {
  const projectLandkreis = hasProjectLandkreis
    ? '(SELECT landkreis_id FROM projects_landkreis_links x WHERE x.project_id = p.id LIMIT 1)'
    : 'NULL'

  const [landkreise, municipalities, users, projects] = await Promise.all([
    query(connection, 'SELECT id, title FROM landkreise'),
    query(connection, 'SELECT id, title FROM municipalities'),
    query(connection, `
      SELECT u.id AS user_id, u.username, ud.id AS user_detail_id, r.type AS role_type,
        (SELECT municipality_id FROM user_details_municipality_links x WHERE x.user_detail_id = ud.id LIMIT 1) AS municipality,
        (SELECT landkreis_id FROM user_details_landkreis_links x WHERE x.user_detail_id = ud.id LIMIT 1) AS landkreis,
        (SELECT lm.municipality_id FROM user_details_assigned_location_links al
          JOIN locations_municipality_links lm ON lm.location_id = al.location_id
          WHERE al.user_detail_id = ud.id LIMIT 1) AS location_municipality
      FROM up_users u
      JOIN up_users_role_links rl ON rl.user_id = u.id
      JOIN up_roles r ON r.id = rl.role_id
      LEFT JOIN user_details_user_links ul ON ul.user_id = u.id
      LEFT JOIN user_details ud ON ud.id = ul.user_detail_id`),
    query(connection, `
      SELECT p.id, p.title,
        (SELECT user_id FROM projects_owner_links x WHERE x.project_id = p.id LIMIT 1) AS owner,
        (SELECT municipality_id FROM projects_municipality_links x WHERE x.project_id = p.id LIMIT 1) AS municipality,
        ${projectLandkreis} AS landkreis
      FROM projects p`),
  ])

  return {
    snapshot: {
      placeholderTitles: PLACEHOLDER_TITLES,
      landkreise,
      municipalities,
      users: users.map((u) => ({
        userId: u.user_id,
        userDetailId: u.user_detail_id,
        username: u.username,
        roleType: u.role_type,
        municipality: u.municipality,
        landkreis: u.landkreis,
        locationMunicipality: u.location_municipality,
      })),
      projects: projects.map((p) => ({ id: p.id, title: p.title, ownerUserId: p.owner, municipality: p.municipality, landkreis: p.landkreis })),
    },
    titles: {
      landkreis: new Map(landkreise.map((l) => [l.id, l.title])),
      municipality: new Map(municipalities.map((m) => [m.id, m.title])),
      user: new Map(users.map((u) => [u.user_id, u.username])),
    },
  }
}

function printPlan(plan, titles, apply) {
  const lk = (id) => `${titles.landkreis.get(id) || '?'} (#${id})`
  const mun = (id) => `${titles.municipality.get(id) || '?'} (#${id})`
  const section = (title, rows, line) => {
    console.log(`\n${title} (${rows.length}):`)
    rows.forEach((row) => console.log(`  - ${line(row)}`))
  }

  console.log(apply ? '\nApplying:' : '\nDry run - would change:')
  section('Placeholder municipalities (kept, their users and projects move to the Landkreis)',
    plan.placeholders, (p) => `${mun(p.municipalityId)} -> ${lk(p.landkreisId)}`)
  section('Users', plan.userUpdates, (u) =>
    `${u.username} (#${u.userId}): ${u.fromRole} -> ${u.toRole}, Landkreis ${lk(u.landkreisId)}${u.clearMunicipality ? ', municipality removed' : ''}`)
  section('Projects', plan.projectUpdates, (p) =>
    `"${p.title}" (#${p.projectId}) -> district project of ${lk(p.landkreisId)}${p.reason === 'owner' ? ' (had no area, Landkreis of its owner)' : ' (was on the placeholder)'}`)

  const { report } = plan
  console.log('\nFor review:')
  section('Listed placeholder titles not found', report.placeholderTitlesNotFound, (t) => t)
  section('Municipalities named like a Landkreis but not treated as placeholder', report.sameNameNotPlaceholder, (m) => mun(m.municipalityId))
  section('Leaders that became landkreis_user (Landkreis already has a leader)', report.leaderConflicts, (u) =>
    `${u.username} (#${u.userId}) for ${lk(u.landkreisId)}, leader is ${titles.user.get(u.leaderUserId) || '?'} (#${u.leaderUserId})`)
  section('Guests in a placeholder (unchanged, there are no district guests)', report.guestsInPlaceholders, (u) => `${u.username} (#${u.userId})`)
  section('Projects without municipality or Landkreis and no district owner (unchanged)', report.projectsWithoutArea, (p) =>
    `"${p.title}" (#${p.projectId}), owner ${titles.user.get(p.ownerUserId) || 'none'}`)
}

const nextOrder = async (connection, table, column, where, value) =>
  (await query(connection, `SELECT COALESCE(MAX(${column}), 0) + 1 AS n FROM ${table} WHERE ${where} = ?`, [value]))[0].n

async function applyPlan(connection, plan, roleId, users) {
  const currentLandkreis = new Map(users.map((u) => [u.userId, u.landkreis]))

  for (const u of plan.userUpdates) {
    await query(connection, 'UPDATE up_users_role_links SET role_id = ? WHERE user_id = ?', [roleId[u.toRole], u.userId])
    if (u.clearMunicipality) {
      await query(connection, 'DELETE FROM user_details_municipality_links WHERE user_detail_id = ?', [u.userDetailId])
    }
    if (currentLandkreis.get(u.userId) !== u.landkreisId) {
      await query(connection, 'DELETE FROM user_details_landkreis_links WHERE user_detail_id = ?', [u.userDetailId])
      const order = await nextOrder(connection, 'user_details_landkreis_links', 'user_detail_order', 'landkreis_id', u.landkreisId)
      await query(connection,
        'INSERT INTO user_details_landkreis_links (user_detail_id, landkreis_id, user_detail_order) VALUES (?, ?, ?)',
        [u.userDetailId, u.landkreisId, order])
    }
  }

  for (const p of plan.projectUpdates) {
    if (p.clearMunicipality) {
      await query(connection, 'DELETE FROM projects_municipality_links WHERE project_id = ?', [p.projectId])
    }
    const order = await nextOrder(connection, 'projects_landkreis_links', 'project_order', 'landkreis_id', p.landkreisId)
    await query(connection,
      'INSERT INTO projects_landkreis_links (project_id, landkreis_id, project_order) VALUES (?, ?, ?)',
      [p.projectId, p.landkreisId, order])
  }
}

async function main() {
  const args = parseArgs(process.argv)
  const env = resolveEnvironment(args.env)
  const connection = createConnection(env)

  try {
    console.log(`Environment: ${env.label}`)
    const { missing, roleId, hasProjectLandkreis } = await checkPreconditions(connection)
    if (missing.length > 0 && args.apply) {
      console.error(`Cannot apply yet, missing:\n${missing.map((m) => `  - ${m}`).join('\n')}`)
      process.exitCode = 1
      return
    }

    const { snapshot, titles } = await loadSnapshot(connection, hasProjectLandkreis)
    const plan = planDistrictMigration(snapshot)
    printPlan(plan, titles, args.apply)

    if (!args.apply) {
      if (missing.length > 0) {
        console.log(`\nThis environment does not have PAV-218 yet; --apply will need:\n${missing.map((m) => `  - ${m}`).join('\n')}`)
      }
      console.log('\nNothing written. Re-run with --apply to write the changes above.')
      return
    }
    if (env.label === 'prod') await confirmProdWrite(args.yes)

    await query(connection, 'START TRANSACTION')
    try {
      await applyPlan(connection, plan, roleId, snapshot.users)
      await query(connection, 'COMMIT')
      console.log('\nDone. Users who are logged in get the new role with their next request.')
    } catch (error) {
      await query(connection, 'ROLLBACK')
      throw error
    }
  } finally {
    connection.end()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
