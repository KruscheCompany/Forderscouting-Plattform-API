/**
 * Pure planner for the district-role migration (see migrate-district-users.js).
 * Takes plain rows, returns the changes and what an admin has to look at.
 *
 * Before the Landkreis roles existed, district staff were onboarded either as
 * `authenticated` users with only a Landkreis, or as users of a "placeholder"
 * municipality named after their district. The placeholders are given by
 * title: a municipality that only shares its name with a Landkreis can be a
 * real place (a kreisfreie Stadt such as Flensburg), so no name rule decides.
 *
 * Fundings are not touched: a placeholder stays linked to its Landkreis, so a
 * funding that lists it stays visible to that district's users. Replacing it
 * with a Landkreis link would hide such a funding whenever it also lists other
 * municipalities, as the municipality level then decides.
 */

const DISTRICT_ROLE = { authenticated: "landkreis_user", leader: "landkreis_leader" }

const normalize = (title) => String(title || "").trim().toLowerCase()

function findPlaceholders({ placeholderTitles, landkreise, municipalities }) {
  const landkreisByTitle = new Map(landkreise.map((l) => [normalize(l.title), l.id]))
  const listed = new Set(placeholderTitles.map(normalize))

  const placeholders = municipalities
    .filter((m) => listed.has(normalize(m.title)) && landkreisByTitle.has(normalize(m.title)))
    .map((m) => ({ municipalityId: m.id, title: m.title, landkreisId: landkreisByTitle.get(normalize(m.title)) }))

  const found = new Set(placeholders.map((p) => normalize(p.title)))
  const placeholderTitlesNotFound = placeholderTitles.filter((title) => !found.has(normalize(title)))

  const sameNameNotPlaceholder = municipalities
    .filter((m) => landkreisByTitle.has(normalize(m.title)) && !listed.has(normalize(m.title)))
    .map((m) => ({ municipalityId: m.id, title: m.title }))

  return { placeholders, placeholderTitlesNotFound, sameNameNotPlaceholder }
}

function planUsers(users, landkreisOfPlaceholder) {
  const leaders = new Map()
  users
    .filter((u) => u.roleType === "landkreis_leader" && u.landkreis)
    .forEach((u) => leaders.set(u.landkreis, u.userId))

  const userUpdates = []
  const leaderConflicts = []
  const guestsInPlaceholders = []

  ;[...users]
    .sort((a, b) => a.userId - b.userId)
    .forEach((u) => {
      if (u.roleType === "guest") {
        if (landkreisOfPlaceholder.has(u.locationMunicipality)) guestsInPlaceholders.push(u)
        return
      }
      if (!DISTRICT_ROLE[u.roleType]) return

      const fromPlaceholder = landkreisOfPlaceholder.get(u.municipality)
      const landkreisOnly = !u.municipality && u.landkreis
      if (!fromPlaceholder && !landkreisOnly) return

      const landkreisId = fromPlaceholder || u.landkreis
      let toRole = DISTRICT_ROLE[u.roleType]
      if (toRole === "landkreis_leader") {
        if (leaders.has(landkreisId)) {
          leaderConflicts.push({ ...u, landkreisId, leaderUserId: leaders.get(landkreisId) })
          toRole = "landkreis_user"
        } else {
          leaders.set(landkreisId, u.userId)
        }
      }
      userUpdates.push({
        userId: u.userId,
        userDetailId: u.userDetailId,
        username: u.username,
        fromRole: u.roleType,
        toRole,
        landkreisId,
        clearMunicipality: Boolean(fromPlaceholder),
      })
    })

  return { userUpdates, leaderConflicts, guestsInPlaceholders }
}

function planProjects(projects, landkreisOfPlaceholder, landkreisOfUser) {
  const projectUpdates = []
  const projectsWithoutArea = []

  projects.forEach((p) => {
    if (p.landkreis) return
    const placeholderLandkreis = landkreisOfPlaceholder.get(p.municipality)
    if (placeholderLandkreis) {
      projectUpdates.push({ projectId: p.id, title: p.title, landkreisId: placeholderLandkreis, clearMunicipality: true, reason: "placeholder" })
      return
    }
    if (p.municipality) return
    const ownerLandkreis = landkreisOfUser.get(p.ownerUserId)
    if (ownerLandkreis) {
      projectUpdates.push({ projectId: p.id, title: p.title, landkreisId: ownerLandkreis, clearMunicipality: false, reason: "owner" })
    } else {
      projectsWithoutArea.push({ projectId: p.id, title: p.title, ownerUserId: p.ownerUserId })
    }
  })

  return { projectUpdates, projectsWithoutArea }
}

function planDistrictMigration(snapshot) {
  const {
    placeholderTitles = [],
    landkreise = [],
    municipalities = [],
    users = [],
    projects = [],
  } = snapshot

  const { placeholders, placeholderTitlesNotFound, sameNameNotPlaceholder } =
    findPlaceholders({ placeholderTitles, landkreise, municipalities })
  const landkreisOfPlaceholder = new Map(placeholders.map((p) => [p.municipalityId, p.landkreisId]))

  const { userUpdates, leaderConflicts, guestsInPlaceholders } = planUsers(users, landkreisOfPlaceholder)

  const landkreisOfUser = new Map(
    users.filter((u) => u.landkreis && !u.municipality).map((u) => [u.userId, u.landkreis])
  )
  userUpdates.forEach((u) => landkreisOfUser.set(u.userId, u.landkreisId))

  const { projectUpdates, projectsWithoutArea } = planProjects(projects, landkreisOfPlaceholder, landkreisOfUser)

  return {
    placeholders,
    userUpdates,
    projectUpdates,
    report: {
      placeholderTitlesNotFound,
      sameNameNotPlaceholder,
      leaderConflicts,
      guestsInPlaceholders,
      projectsWithoutArea,
    },
  }
}

module.exports = { planDistrictMigration, DISTRICT_ROLE }
