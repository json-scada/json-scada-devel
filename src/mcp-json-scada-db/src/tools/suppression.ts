/*
 * {json:scada} - Copyright (c) 2020-2026 - Ricardo L. Olsen
 * This file is part of the JSON-SCADA distribution (https://github.com/riclolsen/json-scada).
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3.
 *
 * This program is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
 * General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

// Points whose traffic or alarms are suppressed, by the alarm-analytics
// service or by an operator (docs/schema.md, pointSuppressions). Read from
// MongoDB; suppressing and releasing is in operator.ts.

import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { ConnectionManager } from '../jsonscada/connection-manager.js'
import { errorResult, jsonResult, notConnectedResult } from './util.js'

const DAY_MS = 24 * 60 * 60 * 1000

export function registerSuppressionTools(server: McpServer, mgr: ConnectionManager) {
  server.registerTool(
    'get_suppressed_points',
    {
      title: 'Get Suppressed Points',
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Points whose traffic (level 1) or traffic and alarms (level 2, shelved) are suppressed now, because ' +
        'they chatter or because an operator shelved them, with their current value. A shelved point raises no ' +
        'alarm even when inAlarmState is true. includeLog adds the recent actions of the suppression log: ' +
        'observed = the policy only observes and nothing was applied, action report = a protected point that ' +
        'chatters and keeps its full load.',
      inputSchema: z.object({
        group1: z.string().max(200).optional().describe('Only this station'),
        includeLog: z.boolean().default(false),
        logDays: z.number().min(0.01).max(90).default(1),
        limit: z.number().int().min(1).max(500).default(100),
      }),
    },
    async ({ group1, includeLog, logDays, limit }) => {
      if (!mgr.status.HintMongoIsConnected) return notConnectedResult()
      try {
        const filter = group1 ? { group1 } : {}
        const entries = mgr.getCollection('pointSuppressions')
        const [total, docs] = await Promise.all([
          entries.countDocuments(filter),
          entries.find(filter).sort({ since: -1 }).limit(limit).toArray(),
        ])
        const points = await mgr.getRealtimeDataCollection()
          .find({ _id: { $in: docs.map((d) => d['_id']) } } as any, {
            projection: { type: 1, value: 1, valueString: 1, invalid: 1, alarmState: 1, alarmDisabled: 1, timeTag: 1 },
          }).toArray() as any[]
        const byKey = new Map(points.map((p) => [Number(p._id), p]))
        const log = includeLog
          ? await mgr.getCollection('suppressionLog')
              .find({ ...filter, timeTag: { $gte: new Date(Date.now() - logDays * DAY_MS) } }, { projection: { _id: 0 } })
              .sort({ timeTag: -1 }).limit(limit).toArray()
          : undefined
        return jsonResult({
          total,
          points: docs.map((d: any) => {
            const p = byKey.get(Number(d._id))
            return {
              pointKey: Number(d._id), tag: d.tag, description: d.description, group1: d.group1, level: Number(d.level),
              by: d.by, reason: d.reason, policy: d.policy, since: d.since, until: d.until, needsReview: !!d.needsReview,
              value: p?.value, valueString: p?.valueString, invalid: p?.invalid, valueTime: p?.timeTag,
              alarmDisabled: p?.alarmDisabled,
              inAlarmState: p?.type === 'digital' && Number(p.value) === Number(p.alarmState),
            }
          }),
          ...(log ? { log } : {}),
        })
      } catch (e) {
        return errorResult('Error reading the suppressed points', e)
      }
    }
  )
}
