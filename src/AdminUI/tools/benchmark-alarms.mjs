// From src/AdminUI after npm run build. All requests are intercepted locally.
// npm install --prefix /tmp/viewer-tools playwright-core
// NODE_PATH=/tmp/viewer-tools/node_modules node tools/benchmark-alarms.mjs [baseline-dist] [dist]
import { benchmark, origin, scrollGrid, stations } from './benchmark-grid.mjs'
import assert from 'node:assert/strict'

// Keep interaction tests separate from timing samples.
const regression = process.env.ALARM_REGRESSION === '1'

function alarms(count, offset, historical) {
  return Array.from({ length: count }, (_, index) => {
    const id = historical ? count - index : index - offset
    const point = (id + 1000) % 1000
    const time = Date.UTC(2026, 1, 1) - id * 1543
    const active = historical ? id % 4 === 0 : id < 1000
    const ack = (active || historical) && id % 2 ? 1 : 0
    return {
      _id: 'alarm' + id, pointKey: 10000 + point, tag: 'TAG' + point,
      group1: stations[point % stations.length], description: 'Measurement ' + id,
      type: 'analog', priority: point % 5, value: id, valueString: id + ' kV',
      alarmText: 'High', alarmRange: 1, active, ack, ackUser: ack ? 'test' : null,
      timeTag: new Date(time), timeTagAtSource: new Date(time - 12),
      timeTagAck: ack ? new Date(time + 250) : null,
      timeTagNormal: active ? null : new Date(time + 500),
    }
  })
}

await benchmark('alarms', () => {
  let reads = 0
  let reconcile = false
  let hiddenAck = false
  let performanceRequests = 0
  let issueRequests = 0
  let managedRequests = 0
  let writes = 0
  async function respond(route, path, req) {
    if (/managedAlarms|ManagedAlarmPanel/i.test(path)) {
      managedRequests++
      await route.fulfill({ status: 404, body: '' })
      return true
    }
    if (/alarmPerformance/i.test(path)) {
      performanceRequests++
      await route.fulfill({ status: 404, body: '' })
      return true
    }
    if (/alarmIssues/i.test(path)) {
      issueRequests++
      await route.fulfill({ status: 503, json: { unavailable: true } })
      return true
    }
    if (path === '/Invoke/auth/listAlarms') {
      const { mode, limit } = req.postDataJSON()
      const historical = mode === 'historical'
      if (!historical && ++reads > 3 && !reconcile) {
        // Isolate scrolling and mode switching from the next periodic refresh.
        await route.abort()
      } else {
        const rows = alarms(limit || 5000, reads >= 3 ? 1 : 0, historical)
        if (hiddenAck && !historical)
          for (const row of rows) if (row.pointKey === 10001) row.ack = 1
        await route.fulfill({ json: { alarms: rows, limited: regression } })
      }
      return true
    }
    if (path === '/Invoke/') {
      const { ServiceId, Body } = req.postDataJSON()
      if (ServiceId === 671) {
        writes++
        await route.fulfill({ json: { ServiceId: 674, Body: {
          ResponseHeader: { RequestHandle: Body.RequestHeader.RequestHandle, ServiceResult: 0x00a50000 },
          Results: [],
        } } })
        return true
      }
      const groups = ServiceId === 100000001
      const beep = regression && Body.NodesToRead?.[0]?.NodeId.Id === -1
      const results = groups ? stations.map((Body) => ({ Value: { Body } })) : []
      if (beep) results.push({
        NodeId: { IdType: 1, Id: '_System.Status.AlarmBeep' },
        Value: { Type: 11, Body: 1, Quality: 0 },
        _Properties: { _id: -1, beepType: 2, beepGroup1List: ['Station 0'] },
      })
      await route.fulfill({ json: {
        ServiceId: groups ? 100000002 : 632,
        Body: {
          ResponseHeader: { RequestHandle: Body.RequestHeader.RequestHandle, ServiceResult: 0 },
          Results: results,
        },
      } })
      return true
    }
  }

  async function exercise({ page, grid, frame, taskMs }) {
    const count = (n) => page.waitForFunction((value) =>
      document.querySelector('.viewer-bar b')?.textContent === String(value), n)
    const modes = page.locator('.viewer-bar .v-btn-toggle button')
    async function expectAck(trigger, point, action, alarmId) {
      const pending = page.waitForRequest(req =>
        req.url() === origin + '/Invoke/' && req.postDataJSON().ServiceId === 671)
      await trigger()
      const request = await pending
      const [node] = request.postDataJSON().Body.NodesToWrite
      assert.equal(node.NodeId.Id, point)
      assert.equal(node.Value.Body, action | 0x1000) // SilenceBeep
      assert.equal(node._Properties?.alarm_id, alarmId)
      await request.response()
    }
    const status = () => page.locator('.viewer-bar .fan').evaluate((el) => el.previousElementSibling.textContent)
    async function refresh() {
      const prev = await status()
      const start = await taskMs()
      const response = await page.waitForResponse(origin + '/Invoke/auth/listAlarms')
      await response.finished()
      // Wait for the clock to advance, including on a no-change poll.
      await page.waitForFunction((old) =>
        document.querySelector('.viewer-bar .fan').previousElementSibling.textContent !== old, prev)
      await frame()
      return await taskMs() - start
    }
    const repeatMs = await refresh()
    const updateMs = await refresh()
    const measurement = n => grid.getByText('Measurement ' + n, { exact: true })
    await measurement(-1).waitFor()
    if (regression) {
      // The third poll moved the former first row down one position.
      await expectAck(() => measurement(0).click(), 10000, 0x100, 'alarm0')
      const priority = (n, text) => grid.locator('tbody tr').filter({ has: page.getByText('Measurement ' + n, { exact: true }) })
        .locator('.qualif').filter({ hasText: text }).waitFor()
      // The server still has ack=0. The next identical response must
      // override a local optimistic ACK, even with unchanged raw fields.
      await priority(0, /^0$/)
      reconcile = true
      await priority(0, /^0L$/)
      await modes.nth(1).click()
      await count(1000)
      // Only older occurrences of point 10001 change. The newest row
      // remains acknowledged and the aggregate must lose its demand.
      await priority(1, /^1L$/)
      hiddenAck = true
      await priority(1, /^1$/)
      reconcile = false
      await expectAck(() => measurement(2).click(), 10002, 0x100)
      const f8 = () => page.keyboard.press('F8')
      await expectAck(f8, 0, 0x400)
      await modes.nth(0).click()
      await expectAck(f8, 0, 0x400)
      await page.evaluate(() => {
        window.sounds = []
        HTMLMediaElement.prototype.play = async function () { window.sounds.push(this.src) }
      })
      await page.locator('.viewer-bar button:has(.mdi-volume-off)').click()
      await page.waitForFunction(() => window.sounds.length >= 2)
      assert.deepEqual(await page.evaluate(() => window.sounds.slice(0, 2)),
        [origin + '/sounds/noncritical.wav', origin + '/sounds/critical.wav'])
      await modes.nth(2).click()
      await page.locator('.viewer-query button.v-btn').click()
      await count(2500)
      await page.locator('.viewer-query .text-warning').waitFor()
      await f8()
      await frame()
      assert.equal(writes, 4)
      assert.equal(issueRequests, 0)
      assert.equal(managedRequests, 0)
      assert.equal(performanceRequests, 0)
      return { writes, issueRequests, managedRequests, performanceRequests }
    }
    const scrollMs = await scrollGrid(grid, frame, taskMs)
    const before = await taskMs()
    await modes.nth(1).click()
    await count(1000)
    await frame()
    const aggregateMs = await taskMs() - before
    await modes.nth(2).click()
    await frame()
    const start = await taskMs()
    await page.locator('.viewer-query button.v-btn').click()
    await count(2500)
    await frame()
    const historyMs = await taskMs() - start
    return { repeatMs, updateMs, scrollMs, aggregateMs, historyMs }
  }
  return { respond, exercise }
})
