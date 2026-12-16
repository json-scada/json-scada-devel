package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"go.mongodb.org/mongo-driver/v2/mongo/readpref"
	"go.mongodb.org/mongo-driver/v2/mongo/writeconcern"
)

// This engine measures behavior asynchronously. Keep low-volume pilots at
// one journal commit and at most one projection commit per second.
const shadowInterval = time.Second

type Config struct {
	SourceDB, SourceSet, StoreSet string
	Bindings                      []Binding
}
type hello struct {
	SetName   string `bson:"setName"`
	Secondary bool
	Me        string
	Last      struct {
		Majority struct{ TS bson.Timestamp } `bson:"majorityOpTime"`
	} `bson:"lastWrite"`
}

func inspect(ctx context.Context, client *mongo.Client) (hello, error) {
	var h hello
	err := client.Database("admin").RunCommand(ctx, bson.D{{Key: "hello", Value: 1}}, options.RunCmd().SetReadPreference(readpref.Secondary())).Decode(&h)
	if err != nil {
		return h, err
	}
	if !h.Secondary || h.Last.Majority.TS.T == 0 {
		return h, errors.New("a dedicated secondary with a majority watermark is required")
	}
	return h, nil
}

func run(ctx context.Context, cfg Config) error {
	if cfg.SourceDB == "" || cfg.SourceSet == "" || cfg.StoreSet == "" || cfg.StoreSet == cfg.SourceSet || len(cfg.Bindings) == 0 || len(cfg.Bindings) > 64 {
		return errors.New("require distinct replica sets and 1..64 shadow bindings")
	}
	bindings := map[int64]Binding{}
	ids := map[string]bool{}
	var keys []int64
	for _, b := range cfg.Bindings {
		if err := b.validate(); err != nil {
			return err
		}
		if _, ok := bindings[b.Key]; ok {
			return errors.New("duplicate point")
		}
		for _, r := range b.Rules {
			if ids[r.ID] {
				return errors.New("duplicate condition")
			}
			ids[r.ID] = true
		}
		bindings[b.Key] = b
		keys = append(keys, b.Key)
	}
	source, err := mongo.Connect(options.Client().ApplyURI(os.Getenv("SHADOW_SOURCE_URI")).
		SetReplicaSet(cfg.SourceSet).SetDirect(true).SetReadPreference(readpref.Secondary()).
		SetMaxPoolSize(2).
		SetServerSelectionTimeout(5 * time.Second))
	if err != nil {
		return err
	}
	defer source.Disconnect(context.Background())
	h, err := inspect(ctx, source)
	if err != nil {
		return err
	}
	var rc struct {
		Config struct {
			Members []struct {
				Host     string
				Priority float64
				Votes    int
			}
		}
	}
	err = source.Database("admin").RunCommand(ctx, bson.D{{Key: "replSetGetConfig", Value: 1}}, options.RunCmd().SetReadPreference(readpref.Secondary())).Decode(&rc)
	if err != nil {
		return err
	}
	eligible := false
	for _, m := range rc.Config.Members {
		if m.Host == h.Me && m.Priority == 0 && m.Votes == 0 {
			eligible = true
		}
	}
	if !eligible || h.SetName != cfg.SourceSet {
		return errors.New("source must be a non-voting priority-zero replica member")
	}
	db := source.Database(cfg.SourceDB)
	if err = verifyBindings(ctx, db, cfg.Bindings); err != nil {
		return err
	}
	sink, err := mongo.Connect(options.Client().ApplyURI(os.Getenv("SHADOW_STORE_URI")).
		SetReplicaSet(cfg.StoreSet).SetWriteConcern(writeconcern.Majority()).
		SetMaxPoolSize(3).
		SetServerSelectionTimeout(5 * time.Second))
	if err != nil {
		return err
	}
	defer sink.Disconnect(context.Background())
	var dest hello
	if err = sink.Database("admin").RunCommand(ctx, bson.D{{Key: "hello", Value: 1}}).Decode(&dest); err != nil {
		return err
	}
	if dest.SetName != cfg.StoreSet {
		return errors.New("wrong shadow store")
	}
	s := store{sink.Database("alarmShadow")}
	data, _ := json.Marshal(cfg)
	// startAtOperationTime is inclusive. Exclude the startup boundary itself.
	start := h.Last.Majority.TS
	start.I++
	c, err := s.acquire(ctx, fmt.Sprintf("%x", sha256.Sum256(data)), start)
	if err != nil {
		return err
	}
	// Only the current epoch may mark itself stopped. A crash or an
	// unreachable store instead ages out the last successful commit.
	projecting := false
	defer func() {
		stopCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		update := bson.M{"$set": bson.M{"running": false}}
		if projecting && ctx.Err() == nil {
			update["$inc"] = bson.M{"deliveryfailures": 1}
		}
		_, stopErr := s.db.Collection("checkpoint").UpdateOne(stopCtx, bson.M{"_id": partition, "epoch": c.Epoch}, update)
		if stopErr != nil {
			log.Print("could not record shadow shutdown")
		}
	}()
	project := func() error {
		projecting = true
		err := s.project(ctx, &c)
		projecting = err != nil
		return err
	}
	projecting = true
	if err = s.validateRestore(ctx, c); err != nil {
		return err
	}
	if err = project(); err != nil {
		return err
	}
	gap := func(cause error) error {
		// Discard any uncommitted in-memory batch. Flag only the durable cursor.
		_, markErr := s.db.Collection("checkpoint").UpdateOne(ctx, bson.M{"_id": partition, "epoch": c.Epoch}, bson.M{"$set": bson.M{"gap": cause.Error()}})
		return errors.Join(cause, markErr)
	}
	stream, err := watch(ctx, db, keys, c)
	if err != nil {
		if historyLost(err) {
			return gap(err)
		}
		return err
	}
	defer stream.Close(context.Background())
	log.Print("shadow ready")
	c.Running = true
	var lastStatus, lastSave time.Time
	var lastBound time.Time
	for ctx.Err() == nil {
		var inputs []Evidence
		var decisions []Decision
		// A quiet deadline may advance only to a majority boundary observed
		// before draining the cursor. Never fire a host-time timer over backlog.
		var bound int64
		if time.Since(lastBound) >= time.Second {
			h, err = inspect(ctx, source)
			if err != nil {
				return err
			}
			bound = int64(h.Last.Majority.TS.T) * 1000
			lastBound = time.Now()
		}
		batchStart := time.Now()
		for {
			if !stream.TryNext(ctx) {
				if err = stream.Err(); err != nil {
					if historyLost(err) {
						return gap(err)
					}
					return err
				}
				if stream.ID() == 0 {
					return gap(errors.New("input cursor invalidated"))
				}
				matured := c.Engine.advance(bindings, bound)
				if len(matured) > 0 {
					fault("timer")
				}
				decisions = append(decisions, matured...)
				break
			}
			fault("capture")
			var ev Event
			if err = stream.Decode(&ev); err != nil {
				return gap(err)
			}
			p, has, decodeErr := ev.payload()
			if decodeErr != nil {
				return gap(decodeErr)
			}
			if ev.Wall.IsZero() {
				return gap(errors.New("missing operation time"))
			}
			at := ev.Wall.UnixMilli()
			if at < c.Engine.Now-1000 {
				return gap(errors.New("source clock moved backwards by more than one second"))
			}
			matured := c.Engine.advance(bindings, at)
			if len(matured) > 0 {
				fault("timer")
			}
			decisions = append(decisions, matured...)
			if has {
				b := bindings[ev.Key.ID]
				sample, convErr := p.convert(b)
				if convErr != nil {
					return gap(convErr)
				}
				if !p.Historical {
					decisions = append(decisions, c.Engine.input(b, sample)...)
				} else {
					state := c.Engine.Points[b.Key]
					state.Sequence++
					c.Engine.Points[b.Key] = state
				}
				c.Inputs++
				inputs = append(inputs, Evidence{ev.Token, b.Key, c.Engine.Points[b.Key].Sequence, at, p, sample})
			}
			if stream.RemainingBatchLength() == 0 {
				break
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if len(inputs) > 0 || len(decisions) > 0 || time.Since(lastSave) > 10*time.Second {
			c.Token = append(bson.Raw(nil), stream.ResumeToken()...)
			if len(inputs) > 0 || len(decisions) > 0 {
				fault("commit")
			}
			if err = s.save(ctx, &c, inputs, decisions); err != nil {
				return err
			}
			if len(inputs) > 0 || len(decisions) > 0 {
				fault("publish")
			}
			if c.Delivered < c.Engine.Serial && time.Since(lastStatus) >= time.Second {
				log.Print(c.status(time.Now()))
			}
			if err = project(); err != nil {
				return err
			}
			lastSave = time.Now()
			// Let the secondary accumulate small bursts. Never sleep through a
			// full batch during recovery, and never block the source writer.
			if len(inputs) < 64 && (len(inputs) > 0 || len(decisions) > 0) {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(shadowInterval - time.Since(batchStart)):
				}
			}
		}
		if time.Since(lastStatus) >= time.Second {
			log.Print(c.status(time.Now()))
			lastStatus = time.Now()
		}
	}
	return ctx.Err()
}
func historyLost(err error) bool {
	var e mongo.ServerError
	return errors.As(err, &e) && (e.HasErrorCode(286) || e.HasErrorCode(260) || e.HasErrorLabel("NonResumableChangeStreamError"))
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--diagnostics" {
		os.Exit(diagnostics(os.Args[2:], os.Getenv("SHADOW_STORE_URI"), os.Stdout))
	}
	if len(os.Args) != 2 || os.Getenv("SHADOW_SOURCE_URI") == "" || os.Getenv("SHADOW_STORE_URI") == "" {
		log.Fatal("usage: set SHADOW_SOURCE_URI and SHADOW_STORE_URI and supply one shadow manifest file")
	}
	f, err := os.Open(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	var cfg Config
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	if err = dec.Decode(&cfg); err != nil {
		log.Fatal(err)
	}
	if dec.Decode(new(any)) != io.EOF {
		log.Fatal("trailing manifest data")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err = run(ctx, cfg); err != nil && !errors.Is(err, context.Canceled) {
		log.Fatal(err)
	}
}
