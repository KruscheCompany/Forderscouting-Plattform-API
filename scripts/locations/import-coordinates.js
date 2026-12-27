/**
 * Fills in the coordinates of locations that have none, from the official
 * place names GN250 (© GeoBasis-DE / BKG, free of charge).
 *
 *   1. Download and unzip
 *      https://daten.gdz.bkg.bund.de/produkte/sonstige/gn250/aktuell/gn250.utm32s.csv.zip
 *   2. node scripts/locations/import-coordinates.js --env=<local|dev|stage|prod> --file=<path>/GN250.csv [--apply] [--yes]
 *
 * Dry run unless --apply is given. Coordinates that are already set are never
 * changed. Needs the schema of 6.39.0, so deploy first.
 */

const fs = require('fs')
const { resolveEnvironment, confirmProdWrite, createConnection, query } = require('../lib/db-env')
const { parsePlaces, planCoordinates } = require('./coordinates-plan')

const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
const has = (name) => process.argv.includes(`--${name}`)

async function main() {
  const file = flag('file')
  if (!flag('env') || !file) {
    console.error('Usage: node scripts/locations/import-coordinates.js --env=<local|dev|stage|prod> --file=GN250.csv [--apply] [--yes]')
    process.exit(1)
  }
  const env = resolveEnvironment(flag('env'))
  const places = parsePlaces(fs.readFileSync(file, 'utf8'))
  const connection = createConnection(env)

  try {
    const locations = await query(
      connection,
      `SELECT l.id, l.title, l.latitude, m.title AS municipality
         FROM locations l
         LEFT JOIN locations_municipality_links link ON link.location_id = l.id
         LEFT JOIN municipalities m ON m.id = link.municipality_id
        ORDER BY m.title, l.title`
    )
    const { updates, ambiguous, notFound, alreadySet } = planCoordinates(locations, places)
    const name = ({ id, title, municipality }) => `  #${id} ${title} (${municipality || 'no municipality'})`

    console.log(`${env.label}: ${locations.length} locations, ${alreadySet} already have coordinates`)
    console.log(`\nTo fill in: ${updates.length}`)
    updates.forEach((row) => console.log(`${name(row)} -> ${row.latitude}, ${row.longitude} [${row.source}]`))
    console.log(`\nSeveral places match, set by hand: ${ambiguous.length}`)
    ambiguous.forEach((row) => console.log(name(row)))
    console.log(`\nNot found, set by hand: ${notFound.length}`)
    notFound.forEach((row) => console.log(name(row)))

    if (!has('apply')) {
      console.log('\nDry run, nothing written. Add --apply to write.')
      return
    }
    if (env.label === 'prod') await confirmProdWrite(has('yes'))
    for (const { id, latitude, longitude } of updates) {
      await query(
        connection,
        'UPDATE locations SET latitude = ?, longitude = ? WHERE id = ? AND latitude IS NULL AND longitude IS NULL',
        [latitude, longitude, id]
      )
    }
    console.log(`\nWritten: ${updates.length}`)
  } finally {
    connection.end()
  }
}

main().catch((error) => {
  console.error(`❌ ${error.message}`)
  process.exit(1)
})
