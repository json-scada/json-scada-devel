// Package gate limits how often the values of suppressed points leave a
// protocol driver. It is pure logic with an explicit clock; phase 2 of the
// plan moves it to src/go-common/jsscan for the drivers.
//
// A change passes at once if none was sent in the last interval. Otherwise
// the newest value is held and sent when the interval ends, so the final
// state always arrives, at most one interval late.
package gate

import "time"

// Entry is a suppressed point, as read from pointSuppressions.
type Entry struct {
	Interval time.Duration
	Until    time.Time // the gate drops the entry by itself after this
}

// Count is the traffic of a suppressed point since the last call of Stats.
type Count struct {
	Changes   int // value changes received
	Discarded int // values not sent
}

type item[T any] struct {
	Entry
	lastSent time.Time
	held     T
	holding  bool
	last     float64
	hasLast  bool
	count    Count
}

// Gate is not safe for concurrent use.
type Gate[T any] struct {
	items map[int]*item[T]
}

// New returns a gate that lets everything pass.
func New[T any]() *Gate[T] { return &Gate[T]{} }

// Set replaces the suppressed points. Held values of the points that are no
// longer in the list are returned, to be sent at once.
func (g *Gate[T]) Set(entries map[int]Entry) []T {
	var out []T
	next := make(map[int]*item[T], len(entries))
	for id, e := range entries {
		it := g.items[id]
		if it == nil {
			it = &item[T]{}
		}
		it.Entry = e
		next[id] = it
	}
	for id, it := range g.items {
		if next[id] == nil && it.holding {
			out = append(out, it.held)
		}
	}
	g.items = next
	return out
}

// Offer reports whether the value must be sent now. When false the gate
// keeps it and returns it later from Due.
func (g *Gate[T]) Offer(now time.Time, id int, value float64, v T) bool {
	if len(g.items) == 0 {
		return true
	}
	it := g.items[id]
	if it == nil || !now.Before(it.Until) {
		return true
	}
	if !it.hasLast || it.last != value {
		if it.hasLast {
			it.count.Changes++
		}
		it.last, it.hasLast = value, true
	}
	if !it.holding && now.Sub(it.lastSent) >= it.Interval {
		it.lastSent = now
		return true
	}
	if it.holding {
		it.count.Discarded++
	}
	it.held, it.holding = v, true
	return false
}

// Due returns the held values whose interval ended, and those of expired
// entries, which it forgets.
func (g *Gate[T]) Due(now time.Time) []T {
	var out []T
	for id, it := range g.items {
		expired := !now.Before(it.Until)
		if it.holding && (expired || now.Sub(it.lastSent) >= it.Interval) {
			out = append(out, it.held)
			it.holding = false
			it.lastSent = now
		}
		if expired {
			delete(g.items, id)
		}
	}
	return out
}

// Stats returns the traffic of every suppressed point and starts counting
// again.
func (g *Gate[T]) Stats() map[int]Count {
	out := make(map[int]Count, len(g.items))
	for id, it := range g.items {
		out[id] = it.count
		it.count = Count{}
	}
	return out
}

// Len is the number of suppressed points.
func (g *Gate[T]) Len() int { return len(g.items) }
