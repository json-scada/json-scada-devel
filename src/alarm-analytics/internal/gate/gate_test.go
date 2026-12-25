package gate

import (
	"math/rand/v2"
	"slices"
	"testing"
	"time"
)

var t0 = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func at(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }

func TestPassesWithoutEntries(t *testing.T) {
	g := New[int]()
	if !g.Offer(t0, 1, 1, 1) || g.Len() != 0 {
		t.Fatal("an empty gate must let everything pass")
	}
	g.Set(map[int]Entry{1: {time.Minute, at(600)}})
	if !g.Offer(t0, 2, 1, 1) {
		t.Fatal("another point was held")
	}
}

func TestThrottle(t *testing.T) {
	g := New[int]()
	g.Set(map[int]Entry{1: {10 * time.Second, at(600)}})
	if !g.Offer(at(0), 1, 1, 1) {
		t.Fatal("the first change must pass at once")
	}
	for i := 2; i <= 5; i++ {
		if g.Offer(at(float64(i)), 1, float64(i%2), i) {
			t.Fatalf("change %d passed inside the interval", i)
		}
	}
	if d := g.Due(at(9)); len(d) != 0 {
		t.Fatalf("sent early: %v", d)
	}
	if d := g.Due(at(10)); !slices.Equal(d, []int{5}) {
		t.Fatalf("got %v, want the newest value", d)
	}
	if c := g.Stats()[1]; c.Changes != 4 || c.Discarded != 3 {
		t.Fatalf("stats %+v", c)
	}
}

func TestReleaseSendsTheHeldValue(t *testing.T) {
	g := New[int]()
	g.Set(map[int]Entry{1: {time.Minute, at(600)}, 2: {time.Minute, at(600)}})
	for _, id := range []int{2, 1} {
		g.Offer(at(0), id, 0, 0)
		g.Offer(at(1), id, 1, id)
	}
	if d := g.Set(nil); !slices.Equal(d, []int{2, 1}) {
		t.Fatalf("got %v, want the held values, oldest first", d)
	}
}

// A value held when the entry ends must not be sent after a newer one.
func TestExpiredEntryKeepsTheOrder(t *testing.T) {
	g := New[int]()
	g.Set(map[int]Entry{1: {time.Minute, at(30)}})
	g.Offer(at(0), 1, 0, 1)
	g.Offer(at(10), 1, 1, 2)
	if !g.Offer(at(31), 1, 0, 3) {
		t.Fatal("an ended entry must not hold values")
	}
	if d := g.Due(at(32)); len(d) != 0 {
		t.Fatalf("sent %v after a newer value", d)
	}
}

// Whatever happens, the last value sent is the last one offered.
func TestFinalValueAlwaysArrives(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	for run := range 2000 {
		g := New[int]()
		now, sent, last := 0.0, 0, 0
		keep := func(v []int) {
			for _, x := range v {
				if x < sent {
					t.Fatalf("run %d: %d sent after %d", run, x, sent)
				}
				sent = x
			}
		}
		for i := 1; i <= 200; i++ {
			now += rng.Float64() * 5
			switch rng.IntN(10) {
			case 0:
				keep(g.Set(map[int]Entry{1: {time.Duration(rng.IntN(60)) * time.Second, at(now + rng.Float64()*100)}}))
			case 1:
				keep(g.Set(nil))
			case 2, 3, 4:
				keep(g.Due(at(now)))
			default:
				last = i
				if g.Offer(at(now), 1, float64(i%2), i) {
					keep([]int{i})
				}
			}
		}
		keep(g.Due(at(now + 1000)))
		if sent != last {
			t.Fatalf("run %d: the last value sent is %d, not %d", run, sent, last)
		}
	}
}
