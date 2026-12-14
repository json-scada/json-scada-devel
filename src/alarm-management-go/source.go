package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

type Payload struct {
	Raw         *float64  `bson:"valueAtSource"`
	Ingest      time.Time `bson:"timeTag"`
	Source      time.Time `bson:"timeTagAtSource"`
	Trusted     bool      `bson:"timeTagAtSourceOk"`
	Invalid     bool      `bson:"invalidAtSource"`
	Overflow    bool      `bson:"overflowAtSource"`
	Transient   bool      `bson:"transientAtSource"`
	NotTopical  bool      `bson:"notTopicalAtSource"`
	Blocked     bool      `bson:"blockedAtSource"`
	Substituted bool      `bson:"substitutedAtSource"`
	Historical  bool      `bson:"isHistorical"`
	ASDU        string    `bson:"asduAtSource"`
}
type Event struct {
	Token     bson.Raw  `bson:"_id"`
	Operation string    `bson:"operationType"`
	Wall      time.Time `bson:"wallTime"`
	Key       struct {
		ID int64 `bson:"_id"`
	} `bson:"documentKey"`
	Update struct {
		Fields  bson.M   `bson:"updatedFields"`
		Removed []string `bson:"removedFields"`
	} `bson:"updateDescription"`
}

func (p Payload) convert(b Binding) (Sample, error) {
	if p.Raw == nil || p.Ingest.IsZero() || strings.HasPrefix(p.ASDU, "M_DP_") || strings.HasPrefix(p.ASDU, "M_BO_") {
		return Sample{}, errors.New("unsupported source payload")
	}
	v := *p.Raw
	if b.Kind == "digital" {
		if v != 0 && v != 1 {
			return Sample{}, errors.New("non-binary input")
		}
		if b.Scale < 0 {
			v = 1 - v
		}
	} else {
		v = v*b.Scale + b.Offset
	}
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return Sample{}, errors.New("non-finite value")
	}
	return Sample{v, p.Invalid || p.Overflow || p.Transient || p.NotTopical || p.Blocked || p.Substituted, b.Momentary}, nil
}

var conditions = map[int]string{-3: "lololoLimit", -2: "loloLimit", -1: "loLimit", 1: "hiLimit", 2: "hihiLimit", 3: "hihihiLimit"}

func verifyBindings(ctx context.Context, db *mongo.Database, bindings []Binding) error {
	for _, b := range bindings {
		match := bson.M{"_id": b.Key, "origin": "supervised", "type": b.Kind, "pointGeneration": b.Generation, "kconv1": b.Scale, "kconv2": b.Offset, "alarmDisabled": false}
		if b.Kind == "analog" {
			match["hysteresis"] = b.Hysteresis
		}
		var point struct {
			Group string `bson:"group1"`
			Tag   string
			Event bool `bson:"isEvent"`
		}
		if err := db.Collection("realtimeData").FindOne(ctx, match).Decode(&point); err != nil {
			return fmt.Errorf("point %d binding: %w", b.Key, err)
		}
		if point.Event && (b.Kind != "digital" || b.OnMS != 0 || b.OffMS != 0) {
			return errors.New("momentary requires immediate digital rule")
		}
		for _, r := range b.Rules {
			id, err := bson.ObjectIDFromHex(r.ID)
			if err != nil {
				return err
			}
			field := conditions[r.Level]
			if b.Kind == "digital" {
				field = "alarmState"
			}
			filter := bson.M{
				"definitionId": id, "pointKey": b.Key, "group1": point.Group,
				"condition": field, "version": r.Revision, "state": "approved",
				"philosophyVersion": r.Policy, "content.priority": r.Priority,
				"source.tag": point.Tag, "source.generation": b.Generation,
				"source.type": b.Kind, "source.disabled": false, "source.isEvent": point.Event,
				"source.threshold": r.Limit, "content.expiresAt": nil,
			}
			if b.Kind == "analog" {
				filter["source.hysteresis"] = b.Hysteresis
			}
			if err := db.Collection("alarmDefinitionRevisions").FindOne(ctx, filter).Err(); err != nil {
				return fmt.Errorf("unverified revision %s: %w", r.ID, err)
			}
			if err := db.Collection("alarmPhilosophies").FindOne(ctx, bson.M{"group1": point.Group, "state": "approved", "version": r.Policy}).Err(); err != nil {
				return err
			}
		}
		if point.Event != b.Momentary {
			return errors.New("event binding mismatch")
		}
	}
	return nil
}

func watch(ctx context.Context, db *mongo.Database, keys []int64, c Checkpoint) (*mongo.ChangeStream, error) {
	// Include identity changes and unsupported writes, so coverage fails closed.
	match := bson.M{"$or": bson.A{
		bson.M{"documentKey._id": bson.M{"$in": keys}},
		bson.M{"operationType": bson.M{"$in": bson.A{"drop", "rename", "invalidate"}}},
	}}
	opts := options.ChangeStream().SetBatchSize(128).SetMaxAwaitTime(250 * time.Millisecond)
	if len(c.Token) > 0 {
		opts.SetResumeAfter(c.Token)
	} else {
		opts.SetStartAtOperationTime(&c.Start)
	}
	return db.Collection("realtimeData").Watch(ctx, mongo.Pipeline{{{Key: "$match", Value: match}}}, opts)
}

func (ev Event) payload() (Payload, bool, error) {
	if ev.Operation != "update" {
		return Payload{}, false, errors.New("source replaced, deleted or invalidated")
	}
	fields := ev.Update.Fields
	for _, k := range append(keysOf(fields), ev.Update.Removed...) {
		switch strings.SplitN(k, ".", 2)[0] {
		case "pointGeneration", "type", "origin", "kconv1", "kconv2", "tag", "group1", "isEvent", "alarmDisabled", "alarmState", "hysteresis", "hiLimit", "hihiLimit", "hihihiLimit", "loLimit", "loloLimit", "lololoLimit":
			return Payload{}, false, fmt.Errorf("binding changed: %s", k)
		case "sourceDataUpdate":
			if k != "sourceDataUpdate" || fields[k] == nil {
				return Payload{}, false, errors.New("partial or removed source update")
			}
		}
	}
	raw, ok := fields["sourceDataUpdate"]
	if !ok {
		return Payload{}, false, nil
	}
	data, err := bson.Marshal(raw)
	if err != nil {
		return Payload{}, false, err
	}
	var p Payload
	err = bson.Unmarshal(data, &p)
	return p, true, err
}
func keysOf(m bson.M) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	return keys
}
