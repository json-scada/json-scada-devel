package main

import (
	"reflect"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
)

func analog() Binding {
	return Binding{Key: 1, Generation: 1, Kind: "analog", Scale: 2, Offset: 1, Hysteresis: 1,
		Rules: []Rule{{"lo", 1, 1, 1, -1, -10}, {"hi", 1, 1, 1, 1, 10}, {"hihi", 1, 1, 0, 2, 20}}}
}

func TestRangeAndEscalation(t *testing.T) {
	b := analog()
	if err := b.validate(); err != nil {
		t.Fatal(err)
	}
	e := Engine{Now: 1, Points: map[int64]State{}}
	var raised []string
	for _, tt := range []struct {
		v     float64
		level int
		kind  string
	}{
		{11, 0, ""}, {12, 1, "raise"}, {9, 1, ""}, {21, 1, ""}, {22, 2, "escalate"}, {19, 2, ""}, {18, 1, "raise"}, {-12, -1, "raise"}, {-9, -1, ""}, {0, 0, "return"}, {12, 1, "raise"},
	} {
		prior := e.Points[1]
		rows := e.input(b, Sample{Value: tt.v})
		if e.Points[1].Level != tt.level {
			t.Fatalf("at %v: %+v", tt, e.Points)
		}
		if tt.kind == "" {
			if len(rows) != 0 {
				t.Fatal(rows)
			}
			continue
		}
		if prior.Active != "" && (rows[0].Kind != "return" || rows[0].Occurrence != prior.Active) {
			t.Fatal(rows)
		}
		last := rows[len(rows)-1]
		if last.Kind != tt.kind {
			t.Fatal(rows)
		}
		if last.Kind != "return" {
			for _, id := range raised {
				if id == last.Occurrence {
					t.Fatal("reused obligation")
				}
			}
			raised = append(raised, last.Occurrence)
		}
	}
}

func TestDeadlinesAndRestart(t *testing.T) {
	b := analog()
	b.OnMS = 100
	b.OffMS = 50
	bindings := map[int64]Binding{1: b}
	e := Engine{Now: 1000, Points: map[int64]State{}}
	e.input(b, Sample{Value: 12})
	e.advance(bindings, 1099)
	e.input(b, Sample{Value: 13})
	if e.Points[1].Due != 1100 {
		t.Fatal("qualifier moved")
	}
	raw, err := bson.Marshal(e)
	if err != nil {
		t.Fatal(err)
	}
	var restored Engine
	if err = bson.Unmarshal(raw, &restored); err != nil {
		t.Fatal(err)
	}
	a, c := e.advance(bindings, 1100), restored.advance(bindings, 1100)
	if !reflect.DeepEqual(a, c) || len(a) != 1 || a[0].Qualifier != 1 || a[0].At != 1100 {
		t.Fatal(a, c)
	}
	e.input(b, Sample{})
	if rows := e.input(b, Sample{Invalid: true}); len(rows) != 1 || rows[0].Kind != "invalid" {
		t.Fatal(rows)
	}
	if rows := e.advance(bindings, 1300); len(rows) != 0 || e.Points[1].Active == "" {
		t.Fatal("invalid cleared active")
	}
	e.input(b, Sample{})
	if len(e.advance(bindings, 1349)) != 0 || len(e.advance(bindings, 1350)) != 1 {
		t.Fatal("return delay")
	}
	e.input(b, Sample{Value: 15})
	e.input(b, Sample{})
	if len(e.advance(bindings, 2000)) != 0 {
		t.Fatal("stale timer")
	}
}
func TestMomentaryAndQuality(t *testing.T) {
	b := Binding{Key: 1, Generation: 1, Kind: "digital", Scale: -1, Momentary: true, Rules: []Rule{{"contact", 3, 2, 0, 1, 1}}}
	e := Engine{Now: 1, Points: map[int64]State{}}
	value := 0.0
	p := Payload{Raw: &value, Ingest: time.Unix(1, 0)}
	s, err := p.convert(b)
	if err != nil || s.Value != 1 || s.Invalid {
		t.Fatal(s, err)
	}
	a, c := e.input(b, s), e.input(b, s)
	if a[0].Kind != "momentary" || a[0].Occurrence == c[0].Occurrence || e.Points[1].Active != "" {
		t.Fatal(a, c)
	}
	p.NotTopical = true
	s, _ = p.convert(b)
	if v := e.input(b, s); len(v) != 1 || v[0].Kind != "invalid" {
		t.Fatal(v)
	}
	p.NotTopical = false
	value = 3
	if _, err = p.convert(b); err == nil {
		t.Fatal("nonbinary")
	}
	v, err := p.convert(analog())
	if err != nil || v.Value != 7 {
		t.Fatal(v, err)
	}
}

func TestNoPartialOrReusedBinding(t *testing.T) {
	for _, k := range []string{"sourceDataUpdate.valueAtSource", "pointGeneration", "kconv1", "tag", "alarmState"} {
		ev := Event{Operation: "update"}
		ev.Update.Fields = bson.M{k: 1}
		if _, _, err := ev.payload(); err == nil {
			t.Fatal(k)
		}
	}
}

func TestEqualDeadlinesAndUnknownContinuity(t *testing.T) {
	a := analog()
	a.OnMS = 100
	b := a
	b.Key = 2
	b.Generation = 2
	bindings := map[int64]Binding{1: a, 2: b}
	e := Engine{Now: 100, Points: map[int64]State{}}
	for _, point := range []Binding{b, a} {
		e.input(point, Sample{Value: 12})
		e.input(point, Sample{Invalid: true})
	}
	if rows := e.advance(bindings, 250); len(rows) != 0 {
		t.Fatal("invalid input allowed a pending raise", rows)
	}
	for _, point := range []Binding{b, a} {
		e.input(point, Sample{Value: 12})
	}
	rows := e.advance(bindings, 500)
	if len(rows) != 2 || rows[0].Point != 1 || rows[1].Point != 2 || rows[0].At != 350 || rows[1].At != 350 {
		t.Fatal(rows)
	}
	if rows[0].Occurrence == rows[1].Occurrence {
		t.Fatal("point generations collided")
	}
	if len(e.advance(bindings, 300)) != 0 || e.Now != 500 {
		t.Fatal("clock moved backwards")
	}
}

func TestRejectAmbiguousBindings(t *testing.T) {
	for _, change := range []func(*Binding){
		func(b *Binding) { b.Generation = 0 },
		func(b *Binding) { b.Rules[1].Revision = 0 },
		func(b *Binding) { b.Rules[1].Level = 2 },
		func(b *Binding) { b.Rules[1].Limit = 21 },
		func(b *Binding) { b.Hysteresis = -1 },
		func(b *Binding) { b.OnMS = -1 },
		func(b *Binding) { b.Kind = "queue" },
	} {
		b := analog()
		change(&b)
		if b.validate() == nil {
			t.Fatal(b)
		}
	}
}

func TestReplayAtEveryInputBoundary(t *testing.T) {
	b := analog()
	b.OnMS = 50
	b.OffMS = 25
	bindings := map[int64]Binding{b.Key: b}
	trace := []struct {
		at int64
		v  Sample
	}{
		{1, Sample{Value: 12}},
		{51, Sample{Value: 23}},
		{101, Sample{Value: 0}},
		{120, Sample{Invalid: true}},
		{140, Sample{Value: 0}},
		{166, Sample{Value: -12}},
		{230, Sample{Value: 0}},
	}
	replay := func(restart int) (Engine, []Decision) {
		e := Engine{Points: map[int64]State{}}
		var decisions []Decision
		for i, item := range trace {
			if i == restart {
				encoded, err := bson.Marshal(e)
				if err != nil {
					t.Fatal(err)
				}
				e = Engine{}
				if err = bson.Unmarshal(encoded, &e); err != nil {
					t.Fatal(err)
				}
			}
			decisions = append(decisions, e.advance(bindings, item.at)...)
			decisions = append(decisions, e.input(b, item.v)...)
		}
		decisions = append(decisions, e.advance(bindings, 300)...)
		return e, decisions
	}
	want, ledger := replay(-1)
	if len(ledger) != 8 {
		t.Fatal(ledger)
	}
	for i := range trace {
		got, rows := replay(i)
		if !reflect.DeepEqual(got, want) || !reflect.DeepEqual(rows, ledger) {
			t.Fatalf("restart at %d changed logical output", i)
		}
	}
}
