'use strict'

const fs = require('node:fs')

// Alarm reporting store. A separate replica set named by an explicit URI is
// the recommended deployment. Without one, the store is the alarm_reporting
// database on the JSON-SCADA MongoDB server named in json-scada.json.
const DATABASE = 'alarm_reporting'

function sharedConfig() {
  const file = process.env.JS_CONFIG_FILE || '../../conf/json-scada.json'
  const config = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (
    typeof config.mongoConnectionString !== 'string' ||
    !config.mongoConnectionString
  )
    throw new Error('MISSING_CONFIG')
  const options = {}
  if (typeof config.tlsCaPemFile === 'string' && config.tlsCaPemFile.trim()) {
    Object.assign(options, {
      tls: true,
      tlsCAFile: config.tlsCaPemFile,
      tlsCertificateKeyFile: config.tlsClientPemFile,
      tlsCertificateKeyFilePassword: config.tlsClientKeyPassword || '',
      tlsAllowInvalidHostnames: config.tlsAllowInvalidHostnames || false,
      tlsInsecure: config.tlsInsecure || false,
    })
  }
  return {
    uri: config.mongoConnectionString,
    options,
    source: config.mongoDatabaseName || 'json_scada',
  }
}

// A database on the JSON-SCADA server, read from and written to the primary.
function sharedStore(dbName) {
  const { uri, options, source } = sharedConfig()
  return {
    uri,
    options: { ...options, dbName, readPreference: 'primary' },
    shared: true,
    source,
  }
}

// Returns the connection for an explicit URI, or alarm_reporting on the
// shared JSON-SCADA server.
function reportingStore(uri) {
  return uri ? { uri, options: {}, shared: false } : sharedStore(DATABASE)
}

module.exports = { DATABASE, reportingStore, sharedStore }
