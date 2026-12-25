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

// Package jsscan limits how often the values of suppressed points leave a
// protocol driver, so that a chattering point costs less on the whole path
// after it. It is opt-in: a driver offers its values to a Gate before its own
// queue and gives the Loader the instance document it already reads.
//
// The points to suppress are in the pointSuppressions collection, written by
// the alarm-analytics service or by an operator. A change passes at once if
// none was sent in the last interval. Otherwise the newest value is held and
// sent when the interval ends, so the final state always arrives, at most one
// interval late, with its own source time.
//
// It fails open: every entry has an end time that the gate applies by itself,
// and a driver that cannot read the entries scans everything.
package jsscan

import (
	"cmp"
	"context"
	"maps"
	"math"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// Entry is a suppressed point.
type Entry struct {
	ID       any // key of the point, reported back in the statistics
	Interval time.Duration
	Until    time.Time // the gate ends the entry by itself at this time
}

// Count is the traffic of a suppressed point since its entry began. The
// numbers only grow, so a reader that misses an update loses nothing; Since
// tells it when they started again (driver restart, new entry).
type Count struct {
	Changes   int64 // value changes received
	Discarded int64 // values not sent
	Since     time.Time
}

type item[T any] struct {
	mu sync.Mutex
	Entry
	lastSent time.Time
	held     T
	holding  bool
	seq      int64 // order in which the values were held
	last     float64
	hasLast  bool
	count    Count
}

// Gate holds the values of the suppressed points. K identifies a point in the
// protocol. Offer may be called from several goroutines, as long as the
// values of one point come from one of them.
type Gate[K comparable, T any] struct {
	// items is replaced, never changed, so Offer takes no lock for the points
	// that are not suppressed.
	items atomic.Pointer[map[K]*item[T]]
	mu    sync.Mutex // serializes the replacements
	flush sync.Mutex // one Flush at a time
	seq   atomic.Int64
}

func (g *Gate[K, T]) load() map[K]*item[T] {
	if m := g.items.Load(); m != nil {
		return *m
	}
	return nil
}

// Len is the number of suppressed points.
func (g *Gate[K, T]) Len() int { return len(g.load()) }

// Set replaces the suppressed points. The ones that are no longer in the list
// end now: their held value goes out with the next Flush.
func (g *Gate[K, T]) Set(now time.Time, entries map[K]Entry) {
	g.mu.Lock()
	defer g.mu.Unlock()
	old := g.load()
	next := make(map[K]*item[T], len(entries))
	for k, e := range entries {
		it := old[k]
		if it == nil {
			it = &item[T]{count: Count{Since: now}}
		}
		it.mu.Lock()
		it.Entry = e
		it.mu.Unlock()
		next[k] = it
	}
	for k, it := range old {
		if next[k] == nil {
			it.mu.Lock()
			it.Until = now
			it.mu.Unlock()
			next[k] = it // until Flush sends what it holds
		}
	}
	g.items.Store(&next)
}

// Pass is Offer at the current time. When nothing is suppressed it is one
// check of an empty list.
func (g *Gate[K, T]) Pass(k K, value float64, v T) bool {
	if g.Len() == 0 {
		return true
	}
	return g.Offer(time.Now(), k, value, v)
}

// Offer reports whether the caller must send the value now. When false the
// gate keeps it, and hands it to Flush later unless a newer one comes. value
// is only used to count changes; NaN stands for no measurement and is not
// counted.
func (g *Gate[K, T]) Offer(now time.Time, k K, value float64, v T) bool {
	it := g.load()[k]
	if it == nil {
		return true
	}
	it.mu.Lock()
	defer it.mu.Unlock()
	if !now.Before(it.Until) {
		// the entry ended: a value still held is older than this one and
		// must not be sent after it
		it.drop()
		return true
	}
	if !math.IsNaN(value) && (!it.hasLast || it.last != value) {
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
	it.held, it.holding, it.seq = v, true, g.seq.Add(1)
	return false
}

// drop forgets the held value (mu held).
func (it *item[T]) drop() {
	var none T
	it.held, it.holding = none, false
}

// Flush sends the held values whose interval ended and those of ended
// entries, oldest first, and forgets the ended entries. A value is sent while
// its point is locked, so a newer one cannot overtake it: send may block, but
// must not call the gate.
func (g *Gate[K, T]) Flush(now time.Time, send func(T)) {
	if g.Len() == 0 {
		return
	}
	g.flush.Lock()
	defer g.flush.Unlock()
	type due struct {
		it  *item[T]
		seq int64
	}
	var list []due
	ended := false
	for _, it := range g.load() {
		it.mu.Lock()
		over := !now.Before(it.Until)
		ended = ended || over
		if it.holding && (over || now.Sub(it.lastSent) >= it.Interval) {
			list = append(list, due{it, it.seq})
		}
		it.mu.Unlock()
	}
	slices.SortFunc(list, func(a, b due) int { return cmp.Compare(a.seq, b.seq) })
	for _, d := range list {
		d.it.mu.Lock()
		// an Offer after the end of the entry may have dropped it meanwhile
		if d.it.holding {
			send(d.it.held)
			d.it.drop()
			d.it.lastSent = now
		}
		d.it.mu.Unlock()
	}
	if !ended {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	next := maps.Clone(g.load())
	for k, it := range next {
		it.mu.Lock()
		if !now.Before(it.Until) && !it.holding {
			delete(next, k)
		}
		it.mu.Unlock()
	}
	g.items.Store(&next)
}

// FlushPeriod is how often Run looks for values to send.
const FlushPeriod = 200 * time.Millisecond

// Run calls Flush until the context ends. A value reaches send up to one
// interval after it was received: when something after the driver selects by the
// time of reception (the source data queue does), send must renew that time.
func (g *Gate[K, T]) Run(ctx context.Context, send func(T)) {
	t := time.NewTicker(FlushPeriod)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			g.Flush(now, send)
		}
	}
}

// Drop forgets the held values of the points that match, and lets their next
// value pass at once. For a lost link: a value held from before it must not
// make the point valid again.
func (g *Gate[K, T]) Drop(match func(K) bool) {
	for k, it := range g.load() {
		if match(k) {
			it.mu.Lock()
			it.drop()
			it.lastSent = time.Time{}
			it.mu.Unlock()
		}
	}
}

// Stats calls f with the traffic of every suppressed point.
func (g *Gate[K, T]) Stats(f func(k K, id any, c Count)) {
	for k, it := range g.load() {
		it.mu.Lock()
		id, c := it.ID, it.count
		it.mu.Unlock()
		f(k, id, c)
	}
}
