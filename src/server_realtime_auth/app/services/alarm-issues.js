// Issue workflow policy. No access to telemetry, alarms or process commands.
'use strict'

class IssueError extends Error {}
function check(condition, code = 'INVALID_INPUT') {
  if (!condition) throw new IssueError(code)
}
function text(value, max = 2000) {
  check(typeof value === 'string' && value.trim() && value.length <= max)
  return value.trim()
}
function date(value) {
  const d = new Date(text(value, 40))
  check(Number.isFinite(d.getTime()) && /(?:Z|[+-]\d\d:\d\d)$/.test(value))
  return d
}
function period(input) {
  const begin = date(input.begin),
    end = date(input.end)
  check(end > begin && end - begin <= 366 * 86400000)
  return { begin, end }
}
function canRead(rights) {
  return (
    rights.triageAlarmIssues ||
    rights.investigateAlarmIssues ||
    rights.reviewAlarmIssues ||
    rights.auditAlarmIssues
  )
}

function allowed(issue, actor) {
  const { rights, id } = actor
  const owner = rights.investigateAlarmIssues && id === issue.owner
  const reviewer =
    rights.reviewAlarmIssues && id === issue.reviewer && id !== issue.owner
  const triage = rights.triageAlarmIssues
  const actions = []
  if (issue.status === 'linked') return actions
  if (issue.status === 'closed') return triage ? ['reopen'] : []
  if (triage || owner || reviewer) actions.push('comment')
  if (triage) {
    actions.push('assign')
    if (['new', 'investigating'].includes(issue.status) && !issue.hasDuplicates)
      actions.push('link')
  }
  switch (issue.status) {
    case 'assigned':
      if (owner) actions.push('start')
      break
    case 'investigating':
      if (owner) actions.push('submit')
      break
    case 'review':
      if (reviewer && id !== issue.submittedBy)
        actions.push('approve', 'return')
      break
    case 'inProgress':
      if (owner) actions.push('complete')
      break
    case 'verifying':
      if (reviewer && id !== issue.completedBy) actions.push('close', 'return')
      break
  }
  return actions
}

// Only allowlisted fields enter the issue or its immutable history.
function change(issue, actor, action, input) {
  check(allowed(issue, actor).includes(action), 'ACTION_NOT_ALLOWED')
  const reason = text(input.reason)
  const fields = {}
  switch (action) {
    case 'assign':
    case 'reopen':
      fields.owner = text(input.owner, 24)
      fields.reviewer = text(input.reviewer, 24)
      check(fields.owner !== fields.reviewer)
      if (issue.status === 'review')
        check(fields.reviewer !== issue.submittedBy)
      if (issue.status === 'verifying')
        check(fields.reviewer !== issue.completedBy)
      fields.dueAt = date(input.dueAt)
      fields.urgency = text(input.urgency, 32)
      if (action === 'reopen') {
        fields.newEvidence = text(input.newEvidence)
        fields.status = 'investigating'
        // Prior sign-off remains in history, never as current evidence.
        fields.continuity = null
        fields.delivery = null
        fields.impairments = null
        fields.disposition = null
        fields.resolution = null
        fields.passed = null
        fields.coverageComplete = null
      } else if (issue.status === 'new') fields.status = 'assigned'
      break
    case 'link':
      fields.parentId = text(input.parentId, 24)
      fields.status = 'linked'
      break
    case 'start':
      fields.status = 'investigating'
      fields.baseline = text(input.baseline)
      break
    case 'submit':
      fields.nextAction = null
      fields.submittedBy = actor.id
      fields.status = 'review'
      fields.finding = text(input.finding)
      fields.criteria = text(input.criteria)
      fields.route = text(input.route, 100)
      check(
        ['maintenance', 'procedure', 'training', 'change'].includes(
          fields.route
        )
      )
      break
    case 'approve':
      fields.status = 'inProgress'
      fields.workRef = text(input.workRef, 200)
      break
    case 'return':
      fields.status = 'investigating'
      fields.nextAction = text(input.nextAction)
      break
    case 'complete':
      fields.completedBy = actor.id
      fields.status = 'verifying'
      fields.result = text(input.result)
      fields.test = text(input.test)
      fields.comparison = period(input)
      fields.reviewAt = date(input.reviewAt)
      check(fields.reviewAt >= fields.comparison.end)
      break
    case 'close':
      check(input.resolution, 'INCOMPLETE_EVIDENCE')
      fields.resolution = text(input.resolution)
      if (input.disposition === 'administrative') {
        fields.disposition = 'administrative'
        fields.passed = false
        fields.coverageComplete = false
        fields.status = 'closed'
        break
      }
      check(input.disposition === undefined || input.disposition === 'verified')
      fields.disposition = 'verified'
      for (const field of ['continuity', 'delivery', 'impairments']) {
        check(
          typeof input[field] === 'string' && input[field].trim(),
          'INCOMPLETE_EVIDENCE'
        )
        fields[field] = text(input[field], 500)
      }
      check(
        input.coverageComplete === true &&
          input.passed === true &&
          issue.comparison.end <= new Date(),
        'INCOMPLETE_EVIDENCE'
      )
      fields.coverageComplete = true
      fields.passed = true
      fields.status = 'closed'
      break
  }
  return { fields, reason }
}

module.exports = { IssueError, check, text, period, allowed, change, canRead }
