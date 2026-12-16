package main

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/writeconcern"
)

const partition = "shadow"

type Checkpoint struct {
	Manifest                          string
	Start                             bson.Timestamp
	Token                             bson.Raw
	Epoch, Version, Delivered, Inputs int64
	Engine                            Engine
	Gap                               string
	Leader, EngineVersion             string
	Running                           bool
	SavedAt                           time.Time
	DeliveryFailures                  int64
}
type Evidence struct {
	Token               bson.Raw `bson:"_id"`
	Point, Sequence, At int64
	Raw                 Payload
	Sample              Sample
}
type store struct{ db *mongo.Database }

func (s store) acquire(ctx context.Context, manifest string, start bson.Timestamp) (Checkpoint, error) {
	var c Checkpoint
	// One explicit launch takes ownership. A superseded process never reacquires.
	err := s.db.Collection("checkpoint").FindOneAndUpdate(ctx, bson.M{"_id": partition, "manifest": manifest},
		bson.M{"$inc": bson.M{"epoch": 1},
			"$set":         bson.M{"leader": bson.NewObjectID().Hex(), "engineversion": engineVersion, "running": false},
			"$setOnInsert": bson.M{"start": start, "version": int64(0)}},
		options.FindOneAndUpdate().SetUpsert(true).SetReturnDocument(options.After)).Decode(&c)
	if err != nil {
		return c, fmt.Errorf("acquire frozen partition (use a new store for a changed manifest): %w", err)
	}
	if c.Gap != "" {
		return c, fmt.Errorf("unresolved evidence gap: %s", c.Gap)
	}
	if c.Engine.Points == nil {
		c.Engine.Points = map[int64]State{}
	}
	return c, nil
}

var errFenced = errors.New("shadow epoch or version superseded")

func (s store) transaction(ctx context.Context, c *Checkpoint, fn func(context.Context) error) error {
	session, err := s.db.Client().StartSession()
	if err != nil {
		return err
	}
	defer session.EndSession(ctx)
	next := *c
	next.Version++
	next.SavedAt = time.Now().UTC()
	_, err = session.WithTransaction(ctx, func(tx context.Context) (any, error) {
		result, err := s.db.Collection("checkpoint").ReplaceOne(tx, bson.M{"_id": partition, "epoch": c.Epoch, "version": c.Version}, next)
		if err != nil {
			return nil, err
		}
		if result.MatchedCount != 1 {
			return nil, errFenced
		}
		return nil, fn(tx)
	}, options.Transaction().SetWriteConcern(writeconcern.Majority()))
	if err == nil {
		*c = next
	}
	return err
}
func (s store) save(ctx context.Context, c *Checkpoint, inputs []Evidence, decisions []Decision) error {
	return s.transaction(ctx, c, func(tx context.Context) error {
		if len(inputs) > 0 {
			if _, err := s.db.Collection("inputs").InsertMany(tx, inputs); err != nil {
				return err
			}
		}
		if len(decisions) > 0 {
			if _, err := s.db.Collection("decisions").InsertMany(tx, decisions); err != nil {
				return err
			}
		}
		if len(inputs) > 0 || len(decisions) > 0 {
			fault("journal")
		}
		return nil
	})
}

var errJournal = errors.New("journal inconsistent with checkpoint")

// The checkpoint is authoritative even when the outbox appears empty.
func journalBoundary(ctx context.Context, journal *mongo.Collection, c Checkpoint) (bool, error) {
	if c.Delivered < 0 || c.Delivered > c.Engine.Serial {
		return false, nil
	}
	var last Decision
	err := journal.FindOne(ctx, bson.M{}, options.FindOne().SetSort(bson.M{"_id": -1}).SetProjection(bson.M{"_id": 1})).Decode(&last)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return c.Engine.Serial == 0, nil
	}
	return last.ID > 0 && last.ID == c.Engine.Serial, err
}

const projectionBatch = 256

// After acquiring the epoch, validate the entire pending range before the
// first projection commit. Stream only IDs so a late hole costs no partial replay.
func (s store) validateRestore(ctx context.Context, c Checkpoint) error {
	journal := s.db.Collection("decisions")
	ok, err := journalBoundary(ctx, journal, c)
	if err != nil {
		return err
	}
	if !ok {
		return errJournal
	}
	seen := max(int64(0), c.Delivered-journalWindow)
	cur, err := journal.Find(ctx, bson.M{"_id": bson.M{"$gt": seen, "$lte": c.Engine.Serial}},
		options.Find().SetProjection(bson.M{"_id": 1}).SetSort(bson.M{"_id": 1}).SetBatchSize(projectionBatch))
	if err != nil {
		return err
	}
	defer cur.Close(ctx)
	for cur.Next(ctx) {
		var d Decision
		if err := cur.Decode(&d); err != nil {
			return err
		}
		if d.ID != seen+1 {
			return errJournal
		}
		seen = d.ID
	}
	if err := cur.Err(); err != nil {
		return err
	}
	if seen != c.Engine.Serial {
		return errJournal
	}
	return nil
}

// The immutable journal above Delivered is the durable outbox. Only a
// private comparison projection exists. There is no live output interface.
func (s store) project(ctx context.Context, c *Checkpoint) error {
	if c.Delivered < 0 || c.Delivered > c.Engine.Serial {
		return errJournal
	}
	for c.Delivered < c.Engine.Serial {
		end := c.Delivered + min(int64(projectionBatch), c.Engine.Serial-c.Delivered)
		cur, err := s.db.Collection("decisions").Find(ctx, bson.M{"_id": bson.M{"$gt": c.Delivered, "$lte": end}}, options.Find().SetSort(bson.M{"_id": 1}).SetLimit(projectionBatch))
		if err != nil {
			return err
		}
		var rows []Decision
		if err = cur.All(ctx, &rows); err != nil {
			return err
		}
		if int64(len(rows)) != end-c.Delivered {
			return errJournal
		}
		var ops []mongo.WriteModel
		for i, d := range rows {
			if d.ID != c.Delivered+int64(i)+1 {
				return errJournal
			}
			switch d.Kind {
			case "raise", "escalate", "momentary":
				doc := bson.M{"raised": d, "active": d.Kind != "momentary", "acknowledged": false}
				ops = append(ops, mongo.NewUpdateOneModel().SetFilter(bson.M{"_id": d.Occurrence}).SetUpdate(bson.M{"$setOnInsert": doc}).SetUpsert(true))
			case "return":
				ops = append(ops, mongo.NewUpdateOneModel().SetFilter(bson.M{"_id": d.Occurrence}).SetUpdate(bson.M{"$set": bson.M{"active": false, "returned": d}}))
			}
		}
		next := *c
		next.Delivered = end
		err = s.transaction(ctx, &next, func(tx context.Context) error {
			if len(ops) == 0 {
				return nil
			}
			r, err := s.db.Collection("occurrences").BulkWrite(tx, ops, options.BulkWrite().SetOrdered(true))
			if err == nil && r.MatchedCount+r.UpsertedCount != int64(len(ops)) {
				return errors.New("missing occurrence")
			}
			return err
		})
		if err != nil {
			return err
		}
		*c = next
	}
	return nil
}

func (c Checkpoint) status(now time.Time) bson.M {
	pending := 0
	var timerLag int64
	for _, s := range c.Engine.Points {
		if s.Due != 0 {
			pending++
			timerLag = max(timerLag, now.UnixMilli()-s.Due)
		}
	}
	var lag any
	if c.Engine.Now > 0 {
		lag = max(0, now.UnixMilli()-c.Engine.Now)
	}
	return bson.M{
		"mode": partition, "version": c.EngineVersion, "leader": c.Leader, "epoch": c.Epoch,
		"inputs": c.Inputs, "decisions": c.Engine.Serial, "lastCommittedSequence": c.Engine.Serial,
		"pendingDeadlines": pending, "timerLagMs": timerLag, "deliveryFailures": c.DeliveryFailures,
		"projectionLag": c.Engine.Serial - c.Delivered, "delivered": c.Delivered,
		"watermarkMs": c.Engine.Now, "inputLagMs": lag, "gap": c.Gap != "",
	}
}
