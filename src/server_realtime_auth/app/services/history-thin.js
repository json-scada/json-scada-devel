'use strict'
/*
 * Samples of one tag from the MongoDB historian (the hist time series
 * collection), thinned when the interval holds more than the caller can take.
 */

// samples kept of each time slice: first, last, lowest and highest
const PER_SLICE = 4

const SAMPLE = {
  timeTag: '$timeTag',
  timeTagAtSource: '$timeTagAtSource',
  value: '$value',
  valueString: '$valueString',
  invalid: '$invalid',
}

// All the samples of the tag from start to end, oldest first, when there are
// at most maxSamples of them. Otherwise the interval is cut in equal time
// slices and only the first, last, lowest and highest sample of each slice
// are returned, so the result covers the whole interval and keeps the peaks.
// The result never has more than maxSamples (at least PER_SLICE) entries.
async function thinnedSamples(histColl, tag, start, end, maxSamples) {
  const match = { tag, timeTag: { $gte: start, $lte: end } }
  const raw = await histColl
    .find(match)
    .sort({ timeTag: 1 })
    .limit(maxSamples + 1)
    .toArray()
  if (raw.length <= maxSamples) return raw

  const slices = Math.max(1, Math.floor(maxSamples / PER_SLICE))
  const width = (end.getTime() - start.getTime() + 1) / slices
  const groups = await histColl
    .aggregate([
      { $match: match },
      {
        $group: {
          _id: {
            $floor: { $divide: [{ $subtract: ['$timeTag', start] }, width] },
          },
          first: { $top: { sortBy: { timeTag: 1 }, output: SAMPLE } },
          last: { $bottom: { sortBy: { timeTag: 1 }, output: SAMPLE } },
          lowest: { $top: { sortBy: { value: 1 }, output: SAMPLE } },
          highest: { $bottom: { sortBy: { value: 1 }, output: SAMPLE } },
        },
      },
    ])
    .toArray()

  // one sample can be first and lowest at once: keep it once
  const byTime = new Map()
  for (const g of groups)
    for (const s of [g.first, g.lowest, g.highest, g.last])
      byTime.set(s.timeTag.getTime(), s)
  return [...byTime.keys()].sort((a, b) => a - b).map((t) => byTime.get(t))
}

module.exports = { thinnedSamples }
