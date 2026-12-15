package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
)

func TestDiagnosticReadiness(t *testing.T) {
	now := time.UnixMilli(100000)
	c := Checkpoint{Epoch: 3, Leader: "123456789012345678901234", EngineVersion: engineVersion, Running: true, SavedAt: now.Add(-staleAfter), DeliveryFailures: 2}
	c.Engine.Now = now.UnixMilli() - 500
	c.Engine.Points = map[int64]State{41: {Due: now.UnixMilli()}, 42: {Due: now.UnixMilli() + 1000}}
	check := func(reason string) bson.M {
		t.Helper()
		report := evaluate(c, Decision{}, nil, nil, nil, now)
		if report["ready"] != (reason == "OK") || report["reason"] != reason {
			t.Fatalf("want %s, got %v", reason, report)
		}
		return report
	}
	report := check("OK")
	if report["pendingDeadlines"] != 2 || report["timerLagMs"] != int64(0) || report["deliveryFailures"] != int64(2) || report["inputLagMs"] != int64(500) {
		t.Fatal(report)
	}
	c.Engine.Points[41] = State{Due: now.UnixMilli() - 400}
	c.Engine.Points[42] = State{Due: now.UnixMilli() - 100}
	if check("OVERDUE_TIMER")["timerLagMs"] != int64(400) {
		t.Fatal("lost oldest timer")
	}
	c.Engine.Now = now.Add(-31 * time.Second).UnixMilli()
	check("STALE_WATERMARK")
	c.SavedAt = c.SavedAt.Add(-time.Millisecond)
	check("STALE_CHECKPOINT")
	c.SavedAt = now.Add(time.Second)
	check("STALE_CHECKPOINT")
	c.Running = false
	check("STOPPED")
	c.Leader = ""
	check("UNKNOWN_LEADER")
	c.Gap = "sensitive details"
	raw, _ := json.Marshal(check("EVIDENCE_GAP"))
	if bytes.Contains(raw, []byte("sensitive")) {
		t.Fatal("leaked gap")
	}
}

func TestDiagnosticJournalAndDrift(t *testing.T) {
	now := time.UnixMilli(100000)
	c := Checkpoint{Epoch: 1, Leader: "123456789012345678901234", EngineVersion: engineVersion, Running: true, SavedAt: now}
	raise := Decision{ID: 1, Point: 41, At: 99000, Kind: "raise", Occurrence: "private-id"}
	ret := Decision{ID: 2, Point: 41, At: 99500, Kind: "return", Occurrence: raise.Occurrence}
	c.Engine.Now = now.UnixMilli()
	c.Engine.Serial = 2
	c.Delivered = 1
	yes, no := true, false
	row := projection{ID: raise.Occurrence, Active: &yes, Acknowledged: &no, Raised: raise}
	check := func(reason string, first Decision, tail []Decision, rows ...projection) bson.M {
		t.Helper()
		r := evaluate(c, first, tail, references(c, tail), rows, now)
		if r["reason"] != reason {
			t.Fatalf("want %s, got %v", reason, r)
		}
		raw, _ := json.Marshal(r)
		if bytes.Contains(raw, []byte("private-id")) {
			t.Fatal("leaked occurrence")
		}
		return r
	}
	pending := check("PENDING_DELIVERY", ret, []Decision{raise}, row)
	if pending["queueAgeMs"] != int64(500) || pending["projectionDrift"] != 0 || pending["lastCommittedSequence"] != int64(2) {
		t.Fatal(pending)
	}
	if check("JOURNAL_GAP", Decision{}, []Decision{raise}, row)["queueAgeMs"] != nil {
		t.Fatal("fabricated age")
	}
	c.Delivered = 2
	tail := []Decision{ret, raise}
	check("JOURNAL_GAP", Decision{}, tail[:1])
	check("PROJECTION_DRIFT", Decision{}, tail, row)
	row.Active = &no
	row.Returned = ret
	check("OK", Decision{}, tail, row)
	row.Raised.Rule.Revision++
	check("PROJECTION_DRIFT", Decision{}, tail, row)
	check("PROJECTION_DRIFT", Decision{}, tail)
	c.Engine.Points = map[int64]State{42: {Active: "outside-window"}}
	if check("PROJECTION_DRIFT", Decision{}, tail)["projectionChecked"] != 2 {
		t.Fatal("missed active obligation")
	}
}

func TestDiagnosticErrorsAreRedacted(t *testing.T) {
	for _, uri := range []string{"", "invalid://private-secret"} {
		var out bytes.Buffer
		code := diagnostics([]string{"evidence"}, uri, &out)
		if code != 1 || !json.Valid(out.Bytes()) || strings.Contains(out.String(), "private-secret") || !strings.Contains(out.String(), `"ready":false`) {
			t.Fatal(code, out.String())
		}
	}
}
