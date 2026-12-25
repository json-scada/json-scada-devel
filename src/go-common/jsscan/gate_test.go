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
	"math"
	"math/rand/v2"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
)

var t0 = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func at(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }

func entry(interval, until float64) Entry {
	return Entry{Interval: time.Duration(interval * float64(time.Second)), Until: at(until)}
}

func flush(g *Gate[int, int], s float64) []int {
	var out []int
	g.Flush(at(s), func(v int) { out = append(out, v) })
	return out
}

func count(g *Gate[int, int], point int) (c Count) {
	g.Stats(func(k int, _ any, x Count) {
		if k == point {
			c = x
		}
	})
	return c
}

func TestPassesWithoutEntries(t *testing.T) {
	g := &Gate[int, int]{}
	if !g.Pass(1, 1, 1) || !g.Offer(t0, 1, 1, 1) || g.Len() != 0 {
		t.Fatal("an empty gate must let everything pass")
	}
	g.Set(at(0), map[int]Entry{1: entry(60, 600)})
	if !g.Offer(t0, 2, 1, 1) {
		t.Fatal("another point was held")
	}
	if n := testing.AllocsPerRun(100, func() { g.Offer(t0, 2, 1, 1) }); n != 0 {
		t.Fatalf("%v allocations for a point that is not suppressed", n)
	}
}

func TestThrottle(t *testing.T) {
	g := &Gate[int, int]{}
	g.Set(at(0), map[int]Entry{1: entry(10, 600)})
	if !g.Offer(at(0), 1, 1, 1) {
		t.Fatal("the first change must pass at once")
	}
	for i := 2; i <= 5; i++ {
		if g.Offer(at(float64(i)), 1, float64(i%2), i) {
			t.Fatalf("change %d passed inside the interval", i)
		}
	}
	if d := flush(g, 9); len(d) != 0 {
		t.Fatalf("sent early: %v", d)
	}
	if d := flush(g, 10); !slices.Equal(d, []int{5}) {
		t.Fatalf("got %v, want the newest value", d)
	}
	if c := count(g, 1); c.Changes != 4 || c.Discarded != 3 || !c.Since.Equal(at(0)) {
		t.Fatalf("stats %+v", c)
	}
	// an isolated change passes at once again
	if !g.Offer(at(30), 1, 0, 6) {
		t.Fatal("an isolated change was held")
	}
	// renewing the entry keeps the counts, and an invalid sample is no change
	g.Set(at(31), map[int]Entry{1: entry(10, 900)})
	g.Offer(at(32), 1, math.NaN(), 7)
	g.Offer(at(33), 1, 0, 8)
	if c := count(g, 1); c.Changes != 5 || !c.Since.Equal(at(0)) {
		t.Fatalf("stats %+v", c)
	}
}

func TestReleaseSendsTheHeldValue(t *testing.T) {
	g := &Gate[int, int]{}
	g.Set(at(0), map[int]Entry{1: entry(60, 600), 2: entry(60, 600)})
	for _, id := range []int{2, 1} {
		g.Offer(at(0), id, 0, 0)
		g.Offer(at(1), id, 1, id)
	}
	g.Set(at(2), nil)
	if d := flush(g, 2); !slices.Equal(d, []int{2, 1}) {
		t.Fatalf("got %v, want the held values, oldest first", d)
	}
	if g.Len() != 0 {
		t.Fatal("ended entries were kept")
	}
}

func TestExpiresWithoutTheService(t *testing.T) {
	g := &Gate[int, int]{}
	g.Set(at(0), map[int]Entry{1: entry(60, 30)})
	g.Offer(at(0), 1, 0, 1)
	g.Offer(at(10), 1, 1, 2)
	if d := flush(g, 31); !slices.Equal(d, []int{2}) || g.Len() != 0 {
		t.Fatalf("got %v, %d entries", d, g.Len())
	}
}

// A value held when the entry ends must not be sent after a newer one.
func TestExpiredEntryKeepsTheOrder(t *testing.T) {
	g := &Gate[int, int]{}
	g.Set(at(0), map[int]Entry{1: entry(60, 30)})
	g.Offer(at(0), 1, 0, 1)
	g.Offer(at(10), 1, 1, 2)
	if !g.Offer(at(31), 1, 0, 3) {
		t.Fatal("an ended entry must not hold values")
	}
	if d := flush(g, 32); len(d) != 0 {
		t.Fatalf("sent %v after a newer value", d)
	}
}

func TestDropOnLinkLoss(t *testing.T) {
	g := &Gate[int, int]{}
	g.Set(at(0), map[int]Entry{1: entry(60, 600), 2: entry(60, 600)})
	for id := 1; id <= 2; id++ {
		g.Offer(at(0), id, 0, 0)
		g.Offer(at(1), id, 1, id)
	}
	g.Drop(func(k int) bool { return k == 1 })
	if !g.Offer(at(5), 1, 1, 9) {
		t.Fatal("the first value after the link returned was held")
	}
	if d := flush(g, 61); !slices.Equal(d, []int{2}) {
		t.Fatalf("got %v, want only the value of the other link", d)
	}
}

// Whatever happens, the last value sent is the last one offered.
func TestFinalValueAlwaysArrives(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	for run := range 2000 {
		g := &Gate[int, int]{}
		now, sent, last := 0.0, 0, 0
		keep := func(v int) {
			if v < sent {
				t.Fatalf("run %d: %d sent after %d", run, v, sent)
			}
			sent = v
		}
		for i := 1; i <= 200; i++ {
			now += rng.Float64() * 5
			switch rng.IntN(10) {
			case 0:
				g.Set(at(now), map[int]Entry{1: entry(float64(rng.IntN(60)), now+rng.Float64()*100)})
			case 1:
				g.Set(at(now), nil)
			case 2, 3, 4:
				g.Flush(at(now), keep)
			default:
				last = i
				if g.Offer(at(now), 1, float64(i%2), i) {
					keep(i)
				}
			}
		}
		g.Flush(at(now+1000), keep)
		if sent != last {
			t.Fatalf("run %d: the last value sent is %d, not %d", run, sent, last)
		}
	}
}

// The same with real goroutines, for the race detector.
func TestConcurrent(t *testing.T) {
	const points, values = 8, 20000
	g := &Gate[int, [2]int]{}
	var sent [points]atomic.Int64
	send := func(v [2]int) {
		if old := sent[v[0]].Swap(int64(v[1])); old > int64(v[1]) {
			t.Errorf("point %d: %d sent after %d", v[0], v[1], old)
		}
	}
	stop := make(chan struct{})
	var others, feeds sync.WaitGroup
	loop := func(f func(i int)) {
		others.Add(1)
		go func() {
			defer others.Done()
			for i := 0; ; i++ {
				select {
				case <-stop:
					return
				default:
					f(i)
				}
			}
		}()
	}
	loop(func(int) { g.Flush(time.Now(), send) })
	loop(func(i int) {
		e := map[int]Entry{}
		for p := range points {
			if (i+p)%3 != 0 {
				e[p] = Entry{Interval: 50 * time.Microsecond, Until: time.Now().Add(time.Millisecond)}
			}
		}
		g.Set(time.Now(), e)
		g.Stats(func(int, any, Count) {})
	})
	for p := range points {
		feeds.Add(1)
		go func() {
			defer feeds.Done()
			for i := 1; i <= values; i++ {
				if v := [2]int{p, i}; g.Pass(p, float64(i), v) {
					send(v)
				}
			}
		}()
	}
	feeds.Wait()
	close(stop)
	others.Wait()
	g.Flush(time.Now().Add(time.Hour), send)
	for p := range points {
		if n := sent[p].Load(); n != values {
			t.Errorf("point %d ended at %d, not %d", p, n, values)
		}
	}
}

func TestEntryOf(t *testing.T) {
	until := bson.NewDateTimeFromTime(at(60))
	e, ok := EntryOf(bson.M{"_id": 7.0, "scanMode": "throttled", "intervalSeconds": 10.0, "until": until})
	if !ok || e.ID != 7.0 || e.Interval != 10*time.Second || !e.Until.Equal(at(60)) {
		t.Fatalf("%+v %v", e, ok)
	}
	for _, doc := range []bson.M{
		{"scanMode": "throttled", "intervalSeconds": 10.0},
		{"scanMode": "throttled", "intervalSeconds": 0.0, "until": until},
		{"scanMode": "normal", "intervalSeconds": 10.0, "until": until},
	} {
		if _, ok := EntryOf(doc); ok {
			t.Errorf("%v must not throttle", doc)
		}
	}
}

func TestStatsOf(t *testing.T) {
	g, l := &Gate[int, int]{}, &Loader{}
	st := bson.M{}
	StatsOf(st, g, l, 1, func(k int) int { return k / 10 })
	if _, ok := st[StatsPointsField]; ok || st[StatsRevisionField] != 0.0 {
		t.Fatalf("%v", st)
	}
	e := entry(10, 600)
	e.ID = 5.0
	g.Set(at(0), map[int]Entry{11: e, 21: e})
	StatsOf(st, g, l, 1, func(k int) int { return k / 10 })
	if a, _ := st[StatsPointsField].(bson.A); len(a) != 1 {
		t.Fatalf("%v", st)
	}
}

func BenchmarkPassNothingSuppressed(b *testing.B) {
	g := &Gate[[3]int, [64]byte]{}
	for b.Loop() {
		g.Pass([3]int{61, 1, 1234}, 1, [64]byte{})
	}
}

func BenchmarkPassOthersSuppressed(b *testing.B) {
	g := &Gate[[3]int, [64]byte]{}
	e := map[[3]int]Entry{}
	for i := range 100 {
		e[[3]int{61, 1, i}] = Entry{Interval: time.Second, Until: time.Now().Add(time.Hour)}
	}
	g.Set(time.Now(), e)
	for b.Loop() {
		g.Pass([3]int{61, 1, 1234}, 1, [64]byte{})
	}
}
