package chatter

import "github.com/riclolsen/json-scada/src/go-common/jsscan"

// Traffic turns the growing counters of the driver gates into the changes
// since the last look.
type Traffic struct{ seen map[int]jsscan.Count }

// Changes returns the new changes of every point the gates report. Counters
// that started again, after a driver restart, count from zero.
func (t *Traffic) Changes(now map[int]jsscan.Count) map[int]int {
	out := make(map[int]int, len(now))
	next := make(map[int]jsscan.Count, len(now))
	for id, c := range now {
		n := c.Changes
		if old, ok := t.seen[id]; ok && old.Since.Equal(c.Since) {
			n = max(0, n-old.Changes)
		}
		out[id], next[id] = int(n), c
	}
	t.seen = next
	return out
}
