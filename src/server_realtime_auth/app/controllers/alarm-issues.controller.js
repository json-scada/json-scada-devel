'use strict'

const { mongoose } = require('../models')
const {
  execute,
  operations,
  writes,
  migrate,
} = require('../services/alarm-issue-repository')
const register = require('../services/alarm-register')
const performance = require('../services/alarm-performance')
const registerEnabled = process.env.JS_ALARM_REGISTER === 'true'
const ready = new Map()
async function ensureIndexes(service, db) {
  if (!ready.has(service.migrate)) {
    ready.set(
      service.migrate,
      service.migrate(db).catch((err) => {
        ready.delete(service.migrate)
        throw err
      })
    )
  }
  await ready.get(service.migrate)
}
const { IssueError, check } = require('../services/alarm-issues')
const Log = require('../../simple-logger')

const reporting = process.env.JS_ALARM_ISSUE_REPORTING === 'true'
const management = process.env.JS_ALARM_ISSUE_MANAGEMENT === 'true'
const readOnly = process.env.JS_ALARM_ISSUE_READ_ONLY === 'true'
const pending = new Set()
let conflicts = 0
let unavailableEvidence = 0

// Used by the SPA to discard stale drafts after a login or station change.
// This is only a consistency check. Authentication and authorization still
// run independently of any client-provided value.
function sessionKey(req) {
  return require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([req.token.id, req.token.jti, req.rights.group1List])
    )
    .digest('hex')
}

function capabilities() {
  return {
    issueReporting: reporting && !readOnly,
    issueManagement: management,
    issueReadOnly: readOnly,
    alarmRegister: registerEnabled,
    alarmPerformance: performance.enabled,
    registerEditing: registerEnabled && !readOnly,
    runtimeMode: 'legacy',
  }
}

function handler(op, domain) {
  const isRegister = domain === 'register'
  const isPerformance = domain === 'performance'
  const service =
    isPerformance ? performance
    : isRegister ? register
    : { execute, writes, migrate }
  const write = service.writes.has(op)
  return async (req, res) => {
    const entry = { start: Date.now(), op }
    try {
      check(
        isPerformance ? performance.enabled
        : isRegister ? registerEnabled
        : ['report', 'receipt'].includes(op) ? reporting
        : management,
        'DISABLED'
      )
      if (op === 'audit') {
        check(registerEnabled && management, 'DISABLED')
        res.set('Cache-Control', 'no-store')
      }
      if (op === 'handoff') check(reporting && management, 'DISABLED')
      if (req.headers['x-issue-session'])
        check(req.headers['x-issue-session'] === sessionKey(req), 'FORBIDDEN')
      check(!readOnly || !write, 'READ_ONLY')
      check(
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      )
      check(pending.size < 4, 'BUSY')
      pending.add(entry)
      const conn = mongoose.connection
      check(conn.readyState === 1, 'UNAVAILABLE')
      const run = (session) =>
        service.execute(conn.db, req.token, op, req.body, session)
      let result
      if (op === 'audit' || (isRegister && op === 'activationPreview'))
        result = await conn.getClient().withSession({ snapshot: true }, run)
      else if (!write) result = await run()
      else {
        await ensureIndexes(service, conn.db)
        if (op === 'handoff') await ensureIndexes({ migrate }, conn.db)
        // A separate snapshot after a concurrent unique-key collision returns
        // the original receipt or rejects a different payload for the same key.
        const transact = () =>
          conn.getClient().withSession((session) =>
            session.withTransaction(() => run(session), {
              readPreference: 'primary',
              readConcern: { level: 'snapshot' },
              writeConcern: { w: 'majority' },
              timeoutMS: 5000,
            })
          )
        try {
          result = await transact()
        } catch (err) {
          if (err.code !== 11000) throw err
          if (!['report', 'handoff'].includes(op))
            throw new IssueError('CONFLICT')
          result = await transact()
        }
      }
      if (op === 'health') {
        // Only global auditors can see whole-process counters.
        if (result.global) {
          result.conflicts = conflicts
          result.unavailableEvidence = unavailableEvidence
          result.oldestPendingReportMs = Math.max(
            0,
            ...Array.from(pending)
              .filter((x) => x.op === 'report')
              .map((x) => Date.now() - x.start)
          )
        }
      }
      if (readOnly && isRegister) result.allowed = []
      if (readOnly && op === 'get') result.allowed = []
      if (readOnly && op === 'list')
        for (const item of result.items) item.allowed = []
      res.send({ error: false, result })
    } catch (err) {
      const code =
        err instanceof IssueError ? err.message
        : err.code === 20 ? 'TRANSACTIONS_REQUIRED'
        : 'UNAVAILABLE'
      if (code === 'CONFLICT') conflicts++
      if (code === 'INCOMPLETE_EVIDENCE') unavailableEvidence++
      if (code === 'UNAVAILABLE')
        Log.log('Alarm issues ' + op + ' failed: ' + err.name)
      const status = {
        FORBIDDEN: 403,
        NOT_FOUND: 404,
        DISABLED: 404,
        READ_ONLY: 403,
        CONFLICT: 409,
        KEY_REUSED: 409,
        AUDIT_LIMIT: 413,
        BUSY: 503,
        UNAVAILABLE: 503,
        TRANSACTIONS_REQUIRED: 503,
      }
      res.status(status[code] || 400).send({ error: code, code })
    } finally {
      pending.delete(entry)
    }
  }
}

module.exports = {
  performanceOperations: performance.operations,
  registerOperations: register.operations,
  operations,
  handler,
  capabilities,
  sessionKey,
}
