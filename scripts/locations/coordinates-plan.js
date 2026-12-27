/**
 * Pure planner for import-coordinates.js: finds the centre of each location in
 * the official place names (GN250) and says why a location gets none.
 *
 * A name alone is not enough ("Neukirchen" exists dozens of times), so a match
 * also needs the administration: the place's Verwaltungsgemeinschaft or
 * Gemeinde has to appear in the title of the location's municipality.
 */

const PLACE_TYPES = ["AX_Ortslage", "AX_Gemeinde"]

const normalize = (text) => String(text || "").toLowerCase().replace(/[\s\-/]+/g, " ").trim()
// "List auf Sylt" -> "list", "Kampen (Sylt)" -> "kampen"
const shortName = (text) => normalize(String(text || "").replace(/\s*\(.*\)\s*$/, "").replace(/\s+auf\s+\S+$/, ""))

const containsWords = (text, words) => Boolean(words) && ` ${normalize(text)} `.includes(` ${words} `)

// UTM zone 32N (ETRS89) to latitude and longitude, accurate to well under a metre.
function utm32ToLatLng(east, north) {
  const a = 6378137
  const f = 1 / 298.257222101
  const k0 = 0.9996
  const e2 = f * (2 - f)
  const ep2 = e2 / (1 - e2)
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2))
  const mu = north / k0 / (a * (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256))
  const phi =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu)
  const sin = Math.sin(phi)
  const c = ep2 * Math.cos(phi) ** 2
  const t = Math.tan(phi) ** 2
  const n = a / Math.sqrt(1 - e2 * sin ** 2)
  const r = (a * (1 - e2)) / (1 - e2 * sin ** 2) ** 1.5
  const d = (east - 500000) / (n * k0)
  const lat =
    phi -
    ((n * Math.tan(phi)) / r) *
      (d ** 2 / 2 -
        ((5 + 3 * t + 10 * c - 4 * c ** 2 - 9 * ep2) * d ** 4) / 24 +
        ((61 + 90 * t + 298 * c + 45 * t ** 2 - 252 * ep2 - 3 * c ** 2) * d ** 6) / 720)
  const lng =
    (d -
      ((1 + 2 * t + c) * d ** 3) / 6 +
      ((5 - 2 * c + 28 * t - 3 * c ** 2 + 8 * ep2 + 24 * t ** 2) * d ** 5) / 120) /
    Math.cos(phi)
  const round = (radians, offset = 0) => Number(((radians * 180) / Math.PI + offset).toFixed(5))
  return { latitude: round(lat), longitude: round(lng, 9) }
}

/** @param {string} csv the content of GN250.csv */
function parsePlaces(csv) {
  const [header, ...lines] = csv.replace(/^\uFEFF/, "").split(/\r?\n/)
  const column = Object.fromEntries(header.split(";").map((name, index) => [name, index]))
  return lines
    .map((line) => line.split(";"))
    .filter((cells) => PLACE_TYPES.includes(cells[column.OBA]))
    .map((cells) => ({
      type: cells[column.OBA],
      name: cells[column.NAME],
      gemeinde: cells[column.GEMEINDE],
      administration: cells[column.VERWGEM],
      east: Number(cells[column.RECHTS]),
      north: Number(cells[column.HOCH]),
    }))
}

function bestMatches(location, places) {
  const inArea = places.filter(
    (place) =>
      containsWords(location.municipality, normalize(place.administration)) ||
      containsWords(location.municipality, shortName(place.gemeinde))
  )
  const byName = [
    (place) => normalize(place.name) === normalize(location.title),
    (place) => shortName(place.name) === normalize(location.title),
  ]
  for (const sameName of byName) {
    const named = inArea.filter(sameName)
    // The village's own centre beats the municipality of the same name.
    for (const type of PLACE_TYPES) {
      const found = named.filter((place) => place.type === type)
      if (found.length > 0) return found
    }
  }
  return []
}

/**
 * @param {{ id, title, municipality, latitude }[]} locations
 * @returns {{ updates: object[], ambiguous: object[], notFound: object[], alreadySet: number }}
 */
function planCoordinates(locations, places) {
  const plan = { updates: [], ambiguous: [], notFound: [], alreadySet: 0 }
  for (const location of locations) {
    if (location.latitude !== null && location.latitude !== undefined) {
      plan.alreadySet += 1
      continue
    }
    const matches = bestMatches(location, places)
    if (matches.length === 1) {
      plan.updates.push({ ...location, ...utm32ToLatLng(matches[0].east, matches[0].north), source: matches[0].name })
    } else {
      plan[matches.length > 1 ? "ambiguous" : "notFound"].push(location)
    }
  }
  return plan
}

module.exports = { utm32ToLatLng, parsePlaces, planCoordinates }
