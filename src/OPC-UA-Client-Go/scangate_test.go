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

package main

import (
	"testing"
	"time"

	"github.com/riclolsen/json-scada/src/go-common/jsscan"

	"go.mongodb.org/mongo-driver/v2/bson"
)

func TestScanGate(t *testing.T) {
	drain := func() (out []OPCValue) {
		for {
			v, ok := dequeueValue()
			if !ok {
				return out
			}
			out = append(out, v)
		}
	}
	drain()
	defer func() { applySuppressions(time.Now(), nil); scanGate.Flush(time.Now(), queueValue); drain() }()
	now := time.Now()
	applySuppressions(now, []bson.M{{"_id": 7.0, "protocolSourceConnectionNumber": 1.0,
		"protocolSourceObjectAddress": "ns=2;s=Door", "scanMode": "throttled", "intervalSeconds": 10.0, "until": now.Add(time.Hour)}})
	v := func(conn int, addr, text string) OPCValue {
		return OPCValue{ConnNumber: conn, Address: addr, ValueString: text, Quality: true}
	}
	enqueueValue(v(1, "ns=2;s=Door", "a"))
	enqueueValue(v(1, "ns=2;s=Door", "b"))
	enqueueValue(v(1, "ns=2;s=Other", "c"))
	enqueueValue(v(2, "ns=2;s=Door", "d"))
	enqueueValue(OPCValue{ConnNumber: 1, Address: "ns=2;s=Door", InvalidOnly: true})
	if q := drain(); len(q) != 3 || q[0].ValueString != "a" || q[1].ValueString != "c" || q[2].ValueString != "d" {
		t.Fatalf("queued %+v", q)
	}
	st := bson.M{}
	addScanStats(st, 1)
	list, _ := st[jsscan.StatsPointsField].(bson.A)
	if len(list) != 1 || list[0].(bson.M)["changes"] != 1.0 || list[0].(bson.M)["discarded"] != 1.0 {
		t.Fatalf("stats %v", st)
	}
	scanGate.Flush(now.Add(11*time.Second), queueValue)
	if q := drain(); len(q) != 1 || !q[0].InvalidOnly {
		t.Fatalf("queued %+v, want the bad status, the last thing received", q)
	}
}
