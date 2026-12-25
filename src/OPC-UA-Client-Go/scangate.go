/*
 * OPC-UA Client Protocol driver for {json:scada}, in Go.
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

// Scan control of suppressed points: the values of the points listed in
// pointSuppressions (written by the alarm-analytics service or by an
// operator) reach the writer at most once per interval. See go-common/jsscan.

package main

import (
	"hash/fnv"
	"math"
	"time"

	"github.com/riclolsen/json-scada/src/go-common/jsmongo"
	"github.com/riclolsen/json-scada/src/go-common/jsscan"

	"go.mongodb.org/mongo-driver/v2/bson"
)

// scanPoint is a point as the protocol names it.
type scanPoint struct {
	conn int
	addr string
}

var (
	scanGate   jsscan.Gate[scanPoint, OPCValue]
	scanLoader = jsscan.Loader{Apply: applySuppressions}
)

func applySuppressions(now time.Time, docs []bson.M) {
	entries := make(map[scanPoint]jsscan.Entry, len(docs))
	for _, d := range docs {
		if e, ok := jsscan.EntryOf(d); ok {
			entries[scanPoint{
				conn: int(jsmongo.GetDouble(d, "protocolSourceConnectionNumber", 0)),
				addr: jsmongo.GetString(d, "protocolSourceObjectAddress", ""),
			}] = e
		}
	}
	scanGate.Set(now, entries)
}

// scanPass reports whether an acquired value goes on now. A held one comes
// back through the gate's own goroutine.
func scanPass(ov OPCValue) bool {
	if scanGate.Len() == 0 {
		return true
	}
	return scanGate.Offer(time.Now(), scanPoint{ov.ConnNumber, ov.Address}, scanValue(ov), ov)
}

// scanValue stands for the value when counting changes: texts and structures
// have no number of their own.
func scanValue(ov OPCValue) float64 {
	if ov.InvalidOnly {
		return math.NaN() // no measurement
	}
	if ov.ValueString == "" && ov.ValueJSON == "" {
		return ov.Value
	}
	h := fnv.New32a()
	h.Write([]byte(ov.ValueString))
	h.Write([]byte(ov.ValueJSON))
	return float64(h.Sum32())
}

// addScanStats adds the applied revision and the traffic of the suppressed
// points to the stats of a connection.
func addScanStats(st bson.M, connNumber int) {
	jsscan.StatsOf(st, &scanGate, &scanLoader, connNumber, func(p scanPoint) int { return p.conn })
}
