package chatter

import (
	"testing"
	"time"

	"alarm-analytics/internal/scada"
)

var t0 = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func sec(s int) time.Time { return t0.Add(time.Duration(s) * time.Second) }

func TestAggregate(t *testing.T) {
	row := func(s int, v float64) scada.HistRow {
		return scada.HistRow{Point: 1, Time: sec(s), Value: v, Analog: true}
	}
	bad := row(2, 99)
	bad.Invalid = true
	gi := row(3, 98)
	gi.Integrity = true
	got := Aggregate([]scada.HistRow{row(4, 3), row(1, 1), bad, gi, row(5, 3), row(6, 2)})
	if len(got) != 1 {
		t.Fatalf("%+v", got)
	}
	want := Batch{Point: 1, First: 1, Last: 2, FirstStep: 2, LastStep: -1, Changes: 2, Turns: 1, LastTime: sec(6)}
	if got[0] != want {
		t.Fatalf("got %+v, want %+v", got[0], want)
	}
}

// The changes found must not depend on how the rows fall into the queries.
func TestDetectorAcrossQueries(t *testing.T) {
	for _, every := range []int{1, 3, 5, 10, 30} {
		d := NewDetector(Rule{Window: time.Hour, Digital: 5, Analog: 5, Turns: 0.5})
		var rows []scada.HistRow
		var last []Detection
		for s := 1; s <= 30; s++ {
			rows = append(rows, scada.HistRow{Point: 1, Time: sec(s), Value: float64(s % 2)})
			if s%every == 0 {
				last = d.Add(sec(s), Aggregate(rows))
				rows = nil
			}
		}
		if len(last) != 1 || last[0].Changes != 29 {
			t.Errorf("a query every %d s: %+v, want 29 changes", every, last)
		}
	}
}

func TestDetectorLeavesRampsAlone(t *testing.T) {
	d := NewDetector(DefaultRule())
	var rows []scada.HistRow
	for i := range 200 {
		rows = append(rows, scada.HistRow{Point: 1, Analog: true, Time: t0.Add(time.Duration(i) * 100 * time.Millisecond), Value: float64(i)})
	}
	if f := d.Add(sec(20), Aggregate(rows)); len(f) != 0 {
		t.Fatalf("a ramp is not chatter: %+v", f)
	}
}

func controller(p scada.Point, mode Mode) *Controller {
	c := DefaultConfig()
	c.Mode = mode
	p.ID = 1
	return NewController(c, map[int]*scada.Point{1: &p})
}

func TestControllerLevels(t *testing.T) {
	c := controller(scada.Point{Digital: true, Priority: 1}, Enforce)
	found := []Detection{{Point: 1, Changes: 20}}
	var kinds []ActionKind
	var released int
	for s := 0; s <= 1200; s += 10 {
		gate := map[int]int{}
		f := found
		if s > 0 {
			f = nil // the throttled point no longer reaches hist
		}
		if s <= 300 {
			gate[1] = 10
		}
		for _, a := range c.Tick(sec(s), f, gate) {
			kinds = append(kinds, a.Kind)
			if a.Kind == ActionRelease {
				released = s
			}
		}
	}
	if len(kinds) != 3 || kinds[0] != ActionThrottle || kinds[1] != ActionShelve || kinds[2] != ActionRelease {
		t.Fatalf("actions %v", kinds)
	}
	if released != 900 {
		t.Fatalf("released after %d s, want 10 minutes after the last changes at 300 s", released)
	}
}

func TestControllerLeavesProtectedPoints(t *testing.T) {
	for name, p := range map[string]scada.Point{
		"priority 0":       {Digital: true},
		"protection event": {Digital: true, Priority: 1, IsEvent: true},
		"has a command":    {Digital: true, Priority: 1, HasCommand: true},
		"input":            {Priority: 1, Input: true},
	} {
		c := controller(p, Enforce)
		a := c.Tick(t0, []Detection{{Point: 1, Changes: 100}}, nil)
		if len(a) != 1 || a[0].Kind != ActionReport || len(c.Open()) != 0 {
			t.Errorf("%s: %+v", name, a)
		}
	}
}

func TestObserveAppliesNothing(t *testing.T) {
	c := controller(scada.Point{Digital: true, Priority: 1}, Observe)
	a := c.Tick(t0, []Detection{{Point: 1, Changes: 100}}, nil)
	if len(a) != 1 || !a[0].Observed || len(c.Open()) != 0 {
		t.Fatalf("%+v, open %v", a, c.Open())
	}
	c = controller(scada.Point{Digital: true, Priority: 1}, Off)
	if a := c.Tick(t0, []Detection{{Point: 1, Changes: 100}}, nil); len(a) != 0 {
		t.Fatalf("off: %+v", a)
	}
}

func TestIntervalKeepsThePointValid(t *testing.T) {
	c := controller(scada.Point{Digital: true, Priority: 1, InvalidAfter: 15}, Enforce)
	c.Tick(t0, []Detection{{Point: 1, Changes: 100}}, nil)
	if i := c.Open()[1].Interval; i != 5*time.Second {
		t.Fatalf("interval %v, want a third of the invalid timeout", i)
	}
}

func TestShelvingBudget(t *testing.T) {
	points := map[int]*scada.Point{}
	var found []Detection
	gate := map[int]int{}
	for id := 1; id <= 50; id++ {
		points[id] = &scada.Point{ID: id, Digital: true, Priority: 1, Connection: 7}
		found = append(found, Detection{Point: id, Changes: 20})
		gate[id] = 10
	}
	cfg := DefaultConfig()
	cfg.Mode = Enforce
	c := NewController(cfg, points)
	c.Tick(t0, found, nil)
	for s := 10; s <= 600; s += 10 {
		c.Tick(sec(s), nil, gate)
	}
	shelved := 0
	for _, s := range c.Open() {
		if s.Level == Shelved {
			shelved++
		}
	}
	if shelved != cfg.BudgetPoints || len(c.Open()) != 50 {
		t.Fatalf("%d of %d shelved, want %d", shelved, len(c.Open()), cfg.BudgetPoints)
	}
}
