package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/readpref"
)

const engineVersion = "shadow-1"
const journalWindow = 64
const staleAfter = 30 * time.Second

// Run once against the evidence store. Do not open a source connection,
// acquire an epoch, write a heartbeat or start an HTTP listener.
func diagnostics(args []string, uri string, out io.Writer) int {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	report := bson.M{"mode": partition, "version": engineVersion, "ready": false}
	code := 1
	if len(args) != 1 || args[0] == "" || uri == "" {
		report["reason"] = "USAGE"
	} else {
		client, err := mongo.Connect(options.Client().ApplyURI(uri).SetReplicaSet(args[0]).SetReadPreference(readpref.Primary()).SetMaxPoolSize(1))
		if err == nil {
			defer client.Disconnect(ctx)
			var result bson.M
			result, err = readDiagnostics(ctx, client)
			if err == nil {
				report = result
				code = 2
				if report["ready"] == true {
					code = 0
				}
			}
		}
		if err != nil {
			report["reason"] = "UNAVAILABLE"
			if errors.Is(err, mongo.ErrNoDocuments) {
				report["reason"] = "NO_CHECKPOINT"
				code = 2
			}
		}
	}
	if json.NewEncoder(out).Encode(report) != nil {
		return 1
	}
	return code
}

type projection struct {
	ID                   string `bson:"_id"`
	Active, Acknowledged *bool
	Raised, Returned     Decision
}

func readDiagnostics(ctx context.Context, client *mongo.Client) (bson.M, error) {
	session, err := client.StartSession(options.Session().SetSnapshot(true))
	if err != nil {
		return nil, err
	}
	defer session.EndSession(ctx)
	ctx = mongo.NewSessionContext(ctx, session)
	db := client.Database("alarmShadow")
	var c Checkpoint
	if err = db.Collection("checkpoint").FindOne(ctx, bson.M{"_id": partition}).Decode(&c); err != nil {
		return nil, err
	}
	if len(c.Engine.Points) > 64 {
		return nil, errors.New("oversized partition")
	}
	journal := db.Collection("decisions")
	ok, err := journalBoundary(ctx, journal, c)
	if err != nil {
		return nil, err
	}
	var first Decision
	if c.Delivered < c.Engine.Serial {
		err = journal.FindOne(ctx, bson.M{"_id": c.Delivered + 1}).Decode(&first)
		if err != nil && !errors.Is(err, mongo.ErrNoDocuments) {
			return nil, err
		}
	}
	// Check a bounded suffix of delivered decisions plus every active
	// occurrence at a drained boundary. All lookups use the built-in _id index.
	var tail []Decision
	if c.Delivered > 0 {
		cur, err := journal.Find(ctx, bson.M{"_id": bson.M{"$lte": c.Delivered}}, options.Find().SetSort(bson.D{{Key: "_id", Value: -1}}).SetLimit(journalWindow))
		if err != nil {
			return nil, err
		}
		if err = cur.All(ctx, &tail); err != nil {
			return nil, err
		}
	}
	refs := references(c, tail)
	var rows []projection
	if len(refs) > 0 {
		ids := make([]string, 0, len(refs))
		for id := range refs {
			ids = append(ids, id)
		}
		cur, err := db.Collection("occurrences").Find(ctx, bson.M{"_id": bson.M{"$in": ids}})
		if err != nil {
			return nil, err
		}
		if err = cur.All(ctx, &rows); err != nil {
			return nil, err
		}
	}
	report := evaluate(c, first, tail, refs, rows, time.Now())
	if !ok && c.Gap == "" {
		report["ready"], report["reason"] = false, "JOURNAL_GAP"
	}
	return report, nil
}

type expected struct {
	point            int64
	active           bool
	raised, returned Decision
}

func references(c Checkpoint, tail []Decision) map[string]expected {
	refs := map[string]expected{}
	for _, d := range tail {
		r := refs[d.Occurrence]
		switch d.Kind {
		case "raise", "escalate", "momentary":
			r.raised = d
			r.active = d.Kind != "momentary" && r.returned.ID == 0
		case "return":
			r.returned = d
		default:
			continue
		}
		r.point = d.Point
		refs[d.Occurrence] = r
	}
	if c.Delivered == c.Engine.Serial {
		for key, s := range c.Engine.Points {
			if s.Active != "" {
				r := refs[s.Active]
				r.point = key
				r.active = true
				refs[s.Active] = r
			}
		}
	}
	return refs
}

func evaluate(c Checkpoint, first Decision, tail []Decision, refs map[string]expected, rows []projection, now time.Time) bson.M {
	report := c.status(now)
	report["checkedAt"] = now.UTC()
	report["diagnosticsVersion"] = engineVersion
	_, badLeader := bson.ObjectIDFromHex(c.Leader)
	if badLeader != nil {
		report["leader"] = nil
	}
	if c.EngineVersion != engineVersion {
		report["version"] = nil
	}
	report["checkpointVersion"] = c.Version
	report["queueAgeMs"] = int64(0)
	report["checkpointAgeMs"] = nil
	age := now.Sub(c.SavedAt)
	if !c.SavedAt.IsZero() {
		report["checkpointAgeMs"] = age.Milliseconds()
	}
	gap := c.Delivered < 0 || c.Delivered > c.Engine.Serial || int64(len(tail)) != min(c.Delivered, journalWindow)
	for i, d := range tail {
		if d.ID != c.Delivered-int64(i) {
			gap = true
		}
	}
	if c.Delivered < c.Engine.Serial {
		if first.ID != c.Delivered+1 || first.At <= 0 {
			gap = true
			report["queueAgeMs"] = nil
		} else {
			report["queueAgeMs"] = max(0, now.UnixMilli()-first.At)
		}
	}
	drift := len(refs)
	for _, row := range rows {
		r, ok := refs[row.ID]
		if ok && row.Active != nil && *row.Active == r.active && row.Acknowledged != nil && !*row.Acknowledged &&
			row.Raised.Occurrence == row.ID && row.Raised.Point == r.point && row.Raised.ID > 0 && row.Raised.ID <= c.Delivered &&
			(r.raised.ID == 0 || row.Raised == r.raised) && row.Returned == r.returned {
			drift--
		}
	}
	report["projectionChecked"] = len(refs)
	report["projectionDrift"] = drift
	reason := "OK"
	switch {
	case c.Gap != "":
		reason = "EVIDENCE_GAP"
	case gap:
		reason = "JOURNAL_GAP"
	case badLeader != nil || c.EngineVersion != engineVersion || c.Epoch < 1:
		reason = "UNKNOWN_LEADER"
	case !c.Running:
		reason = "STOPPED"
	case age < 0 || age > staleAfter || c.SavedAt.IsZero():
		reason = "STALE_CHECKPOINT"
	case drift != 0:
		reason = "PROJECTION_DRIFT"
	case c.Engine.Serial != c.Delivered:
		reason = "PENDING_DELIVERY"
	case c.Engine.Now <= 0 || now.UnixMilli()-c.Engine.Now > staleAfter.Milliseconds():
		reason = "STALE_WATERMARK"
	case report["timerLagMs"].(int64) > 0:
		reason = "OVERDUE_TIMER"
	}
	report["reason"] = reason
	report["ready"] = reason == "OK"
	return report
}
