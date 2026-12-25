/*
 * Shared {json:scada} driver support library, in Go.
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

package jsscan

import (
	"context"
	"time"

	"github.com/riclolsen/json-scada/src/go-common/jslog"
	"github.com/riclolsen/json-scada/src/go-common/jsmongo"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
)

const (
	// CollectionName is the collection of the suppressed points.
	CollectionName = "pointSuppressions"
	// RevisionField of protocolDriverInstances is increased after every
	// change of pointSuppressions that concerns the instance.
	RevisionField = "scanRevision"
	// StatsRevisionField of the connection stats is the revision the driver
	// applied. Its presence tells the service that the driver has a gate.
	StatsRevisionField = "scanRevision"
	// StatsPointsField of the connection stats lists the traffic of the
	// suppressed points. Absent when there are none.
	StatsPointsField = "suppressedPoints"

	readTimeout = 5 * time.Second
)

// Loader reads the suppressed points of a driver instance, but only when
// their revision in the instance document changed or the node became active.
// So a driver with nothing to suppress makes no additional read.
type Loader struct {
	// Connections are the protocolConnectionNumber of the instance.
	Connections []int
	// Apply receives the documents of the suppressed points, not ended yet.
	Apply func(now time.Time, docs []bson.M)

	loaded   bool
	revision float64
}

// Tick is the OnInstance callback of jsredundancy.Controller. After a failed
// read the entries in use stay until they end, and the next Tick tries again.
func (l *Loader) Tick(db *mongo.Database, inst bson.M, active bool) {
	if !active {
		l.loaded = false
		return
	}
	rev := jsmongo.GetDouble(inst, RevisionField, 0)
	if l.loaded && rev == l.revision {
		return
	}
	if !l.loaded && rev == 0 {
		// nothing was ever suppressed
		l.loaded, l.revision = true, 0
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), readTimeout)
	defer cancel()
	now := time.Now()
	cur, err := db.Collection(CollectionName).Find(ctx, bson.M{
		"protocolSourceConnectionNumber": bson.M{"$in": l.Connections},
		"until":                          bson.M{"$gt": now},
	})
	var docs []bson.M
	if err == nil {
		err = cur.All(ctx, &docs)
	}
	if err != nil {
		jslog.Log(jslog.LevelBasic, "Suppressed points - Error reading, keeping the last ones: %v", err)
		return
	}
	l.loaded, l.revision = true, rev
	l.Apply(now, docs)
	jslog.Log(jslog.LevelBasic, "Suppressed points - Revision %v: %d", rev, len(docs))
}

// Revision is the revision in use, for the connection stats. Only to be
// called from the goroutine that calls Tick.
func (l *Loader) Revision() float64 { return l.revision }

// EntryOf reads the fields every driver needs of a pointSuppressions
// document. False when the entry does not throttle.
func EntryOf(doc bson.M) (Entry, bool) {
	e := Entry{
		ID:       doc["_id"],
		Interval: time.Duration(jsmongo.GetDouble(doc, "intervalSeconds", 0) * float64(time.Second)),
		Until:    jsmongo.GetTime(doc, "until"),
	}
	ok := jsmongo.GetString(doc, "scanMode", "") == "throttled" && e.Interval > 0 && !e.Until.IsZero()
	return e, ok
}

// StatsOf adds the state of the gate to the stats of a connection. of tells
// which connection a point belongs to.
func StatsOf[K comparable, T any](st bson.M, g *Gate[K, T], l *Loader, connection int, of func(K) int) {
	st[StatsRevisionField] = l.Revision()
	if g.Len() == 0 {
		return
	}
	var list bson.A
	g.Stats(func(k K, id any, c Count) {
		if of(k) == connection {
			list = append(list, bson.M{"pointKey": id, "changes": float64(c.Changes),
				"discarded": float64(c.Discarded), "since": c.Since})
		}
	})
	if len(list) > 0 {
		st[StatsPointsField] = list
	}
}
