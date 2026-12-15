'use strict'

// The on-demand issue and register migrations retain their original scope.
// The offline upgrader additionally provisions audit and reporting indexes.
const issues = {
  alarmIssues: [
    { key: { ref: 1 }, unique: true },
    { key: { group1: 1, status: 1, dueAt: 1 } },
    { key: { owner: 1, status: 1 } },
    { key: { group1: 1, updatedAt: 1, _id: 1 } },
  ],
  alarmIssueReports: [
    { key: { actor: 1, submissionKey: 1 }, unique: true },
    { key: { issueId: 1 } },
  ],
  alarmIssueEvidence: [
    { key: { issueId: 1, observedAt: 1, _id: 1 } },
    { key: { occurrenceId: 1 } },
  ],
  alarmIssueHistory: [{ key: { issueId: 1, version: 1 }, unique: true }],
  alarmIssueNotifications: [
    { key: { recipient: 1, historyId: 1 }, unique: true },
    { key: { recipient: 1, state: 1, at: 1, _id: 1 } },
    { key: { group1: 1, state: 1 } },
  ],
}
const register = {
  alarmPhilosophies: [{ key: { group1: 1, version: 1 }, unique: true }],
  alarmDefinitions: [
    { key: { group1: 1, pointKey: 1, condition: 1 }, unique: true },
  ],
  alarmDefinitionRevisions: [
    { key: { definitionId: 1, version: 1 }, unique: true },
    { key: { group1: 1, 'content.issueRef': 1 } },
  ],
  alarmAssessments: [{ key: { group1: 1, definitionId: 1, at: -1 } }],
}
const engineering = {
  ...issues,
  ...register,
  alarmIssueEvidence: [
    ...issues.alarmIssueEvidence,
    { key: { group1: 1, source: 1, 'performance._id': 1 } },
  ],
  alarmDefinitionRevisions: [
    ...register.alarmDefinitionRevisions,
    { key: { group1: 1, issueId: 1 } },
  ],
}
const reporting = {
  reportCalculations: [
    { key: { group1: 1, end: -1, 'watermark.offset': -1, _id: 1 } },
    { key: { end: -1, 'watermark.offset': -1, _id: 1 } },
  ],
  reportFacts: [
    {
      key: {
        version: 1,
        'fact.group1': 1,
        'fact.position': 1,
        'fact.kind': 1,
        'fact.at': 1,
        offset: 1,
      },
    },
    {
      key: {
        version: 1,
        'fact.group1': 1,
        'fact.position': 1,
        'fact.at': 1,
        offset: 1,
      },
    },
  ],
}
module.exports = { issues, register, engineering, reporting }
