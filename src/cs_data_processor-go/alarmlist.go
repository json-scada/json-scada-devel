package main

// Alarm list (alarmsData collection): one document per alarm occurrence.
//
// Port of ../cs_data_processor/alarmlist.js: change both together and keep
// alarmlist_test.go and alarmlist.test.js with the same expected values.
// Contract in docs/schema.md (alarmsData).
//
// An alarm is "active" while its condition lasts (analog out of the range
// that raised it, digital in its alarm state) and "unacknowledged" (ack 0)
// until an operator acknowledges it; server_realtime_auth acknowledges. A
// new condition of a point (range or state change) makes its earlier active
// alarms inactive, then the new alarm (if any) is inserted, in this order,
// through one ordered writer so the alarms of a point never swap.

import (
	"context"
	"errors"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/writeconcern"
)

// alarmMaxBatch is the most alarm changes written in one ordered bulk write.
const alarmMaxBatch = 500

// Limit consecutive work on a hot point so telemetry gets frequent turns.
const alarmPointBatch = 64

// alarmOp is the alarm list change of one processed point update.
type alarmOp struct {
	pointKey   bson.RawValue // the point _id
	deactivate bool          // end the earlier active alarms of the point
	doc        bson.D        // the new alarm, nil when none
	now        time.Time
}

// alarmFields are the values of a new alarm.
type alarmFields struct {
	value             float64
	valueString       string
	alarmText         string
	alarmRange        float64
	active            bool
	timeTag           time.Time
	timeTagAtSource   any
	timeTagAtSourceOk any
}

// digitalAlarmActive reports whether a digital alarm is active: the value is
// in the alarm state (alarmState 0 or 1); other alarm states alarm on any
// change and are never active.
func digitalAlarmActive(alarmState float64, alarmStateOk bool, value float64) bool {
	if alarmStateOk && (alarmState == 0 || alarmState == 1) {
		return value == alarmState
	}
	return false
}

// digitalAlarmText is the alarm text of a digital point: its event text,
// else the value text.
func digitalAlarmText(fd rawDoc, value float64, valueString string) string {
	key := "eventTextFalse"
	if value != 0 {
		key = "eventTextTrue"
	}
	if v := fd.lookup(key); v.Type == bson.TypeString {
		if s, _ := v.StringValueOK(); strings.TrimSpace(s) != "" {
			return s
		}
	}
	return valueString
}

// alarmDocument is the alarmsData document of a new alarm, with the field
// order of the Node.js version.
func alarmDocument(fd rawDoc, a alarmFields) bson.D {
	var normal any
	if !a.active {
		normal = a.timeTag
	}
	d := bson.D{
		{Key: "tag", Value: rawOrNil(fd.lookup("tag"))},
		{Key: "pointKey", Value: rawOrNil(fd.idValue())},
		{Key: "group1", Value: rawOrNil(fd.lookup("group1"))},
		{Key: "group2", Value: rawOrNil(fd.lookup("group2"))},
		{Key: "description", Value: rawOrNil(fd.lookup("description"))},
		{Key: "type", Value: rawOrNil(fd.lookup("type"))},
		{Key: "priority", Value: rawOrNil(fd.lookup("priority"))},
		{Key: "value", Value: a.value},
		{Key: "valueString", Value: a.valueString},
		{Key: "alarmText", Value: a.alarmText},
		{Key: "timeTag", Value: a.timeTag},
		{Key: "timeTagAtSource", Value: a.timeTagAtSource},
		{Key: "timeTagAtSourceOk", Value: a.timeTagAtSourceOk},
		{Key: "active", Value: a.active},
		{Key: "ack", Value: int32(0)},
		{Key: "timeTagAck", Value: nil},
		{Key: "ackUser", Value: nil},
		{Key: "timeTagNormal", Value: normal},
	}
	if fd.str("type") == "analog" {
		d = append(d, bson.E{Key: "alarmRange", Value: a.alarmRange})
	}
	return d
}

// The first clear for each point ends all pre-existing active alarms.
// Protect every ID inserted after it, even on replay of a committed prefix.
// Later clears target only the IDs produced since the previous clear.
type alarmBatchPoint struct {
	first   *mongo.UpdateManyModel
	ids     []bson.ObjectID
	cleared int
}

func alarmModels(changes []alarmOp) []mongo.WriteModel {
	models := make([]mongo.WriteModel, 0, 2*len(changes))
	points := make(map[string]*alarmBatchPoint)
	for _, op := range changes {
		key := idKey(op.pointKey)
		point := points[key]
		if op.deactivate {
			update := bson.D{{Key: "$set", Value: bson.D{
				{Key: "active", Value: false},
				{Key: "timeTagNormal", Value: op.now},
			}}}
			if point == nil {
				// Insert-only changes before this clear belong to its targets.
				point = &alarmBatchPoint{}
				points[key] = point
				point.first = mongo.NewUpdateManyModel().SetFilter(bson.D{
					{Key: "pointKey", Value: op.pointKey}, {Key: "active", Value: true},
				}).SetUpdate(update)
				models = append(models, point.first)
			} else {
				for _, id := range point.ids[point.cleared:] {
					models = append(models, mongo.NewUpdateOneModel().SetFilter(bson.D{
						{Key: "_id", Value: id}, {Key: "active", Value: true},
					}).SetUpdate(update))
				}
				point.cleared = len(point.ids)
			}
		}
		if op.doc != nil {
			id := bson.NewObjectID()
			if point != nil {
				point.ids = append(point.ids, id)
			}
			models = append(models, mongo.NewUpdateOneModel().
				SetFilter(bson.D{{Key: "_id", Value: id}}).
				SetUpdate(bson.D{{Key: "$setOnInsert", Value: op.doc}}).
				SetUpsert(true))
		}
	}
	for _, point := range points {
		if len(point.ids) == 0 {
			continue
		}
		exclude := bson.D{{Key: "$nin", Value: point.ids}}
		if len(point.ids) == 1 {
			exclude = bson.D{{Key: "$ne", Value: point.ids[0]}}
		}
		point.first.Filter = append(point.first.Filter.(bson.D), bson.E{Key: "_id", Value: exclude})
	}
	return models
}

func (p *Processor) emitAlarm(op alarmOp) {
	if !op.deactivate && op.doc == nil {
		return
	}
	select {
	case p.alarmCh <- op:
	case <-p.alarmDone:
	}
}

func (p *Processor) alarmWriter(ctx context.Context) {
	opts := options.Collection()
	if !p.cfg.mongoClientOptions().WriteConcern.Acknowledged() {
		opts.SetWriteConcern(writeconcern.W1())
	}
	p.writeAlarms(ctx, func(batch []mongo.WriteModel) error {
		if !Mongo.WaitReady(ctx) {
			return ctx.Err()
		}
		_, _, _, _, db, ok := Mongo.Handles()
		if !ok || db == nil {
			return errors.New("database disconnected")
		}
		_, err := db.Collection(AlarmsDataCollectionName, opts).
			BulkWrite(ctx, batch, options.BulkWrite().SetOrdered(true))
		return err
	})
}

// Drain only changes already queued. Never wait to fill a batch.
func (p *Processor) writeAlarms(ctx context.Context, write func([]mongo.WriteModel) error) {
	for ctx.Err() == nil {
		var first alarmOp
		select {
		case <-ctx.Done():
			return
		case first = <-p.alarmCh:
		}
		n := min(alarmMaxBatch, 1+len(p.alarmCh))
		changes := make([]alarmOp, 1, n)
		changes[0] = first
		if n > 1 {
			counts := map[string]int{idKey(first.pointKey): 1}
			for len(changes) < n {
				op := <-p.alarmCh
				changes = append(changes, op)
				key := idKey(op.pointKey)
				counts[key]++
				if counts[key] == alarmPointBatch {
					break
				}
			}
		}
		batch := alarmModels(changes)
		for delay := 100 * time.Millisecond; ctx.Err() == nil; delay = min(2*delay, 5*time.Second) {
			err := write(batch)
			if err == nil || ctx.Err() != nil {
				break
			}
			M.Inc(CntErrors, 1)
			Log(LogLevelMin, "Alarm list - retrying %d changes in %v: %v", len(changes), delay, err)
			sleepCtx(ctx, delay)
		}
	}
}
