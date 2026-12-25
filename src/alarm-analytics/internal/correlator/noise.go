package correlator

import (
	"math"
	"sort"
	"time"

	"alarm-analytics/internal/scada"
)

const (
	slotLength = 10 * time.Second
	slotCount  = 30 // 5 minutes
	repeated   = 2 * time.Minute
)

// noise estimates the usual alarm rate of each station. It takes the median of
// short slots, so that a trip, which fills a few slots, does not count as
// usual.
type noise struct {
	start    int64 // slot of the first alarm
	stations map[string]map[int64]int
	last     map[int]time.Time // by point: one that repeats counts once
}

func (n *noise) add(p *scada.Point, at time.Time) {
	station := p.Group1
	s := at.UnixNano() / int64(slotLength)
	if n.stations == nil {
		n.stations, n.start = map[string]map[int64]int{}, s
		n.last = map[int]time.Time{}
	}
	last, again := n.last[p.ID]
	n.last[p.ID] = at
	if again && at.Sub(last) < repeated {
		return
	}
	m := n.stations[station]
	if m == nil {
		m = map[int64]int{}
		n.stations[station] = m
	}
	m[s]++
	if len(m) > 3*slotCount {
		for k := range m {
			if k < s-2*slotCount {
				delete(m, k)
			}
		}
	}
}

// rate returns alarms per second, from the complete slots before now.
func (n *noise) rate(station string, now time.Time) float64 {
	s := now.UnixNano() / int64(slotLength)
	first := max(n.start, s-slotCount)
	if s-first < 3 {
		return 0
	}
	m := n.stations[station]
	counts := make([]int, 0, slotCount)
	for k := first; k < s; k++ {
		counts = append(counts, m[k])
	}
	sort.Ints(counts)
	return float64(counts[len(counts)/2]) / slotLength.Seconds()
}

// window shortens a decay time so that no more than cfg.Noise unrelated alarms
// are expected in it. The rate is the one before the group began, which the
// event itself does not change.
func (c *Correlator) window(d time.Duration, station string, begin time.Time) time.Duration {
	if c.cfg.Noise <= 0 {
		return d
	}
	if r := c.noise.rate(station, begin); r > 0 {
		return min(d, max(time.Second, time.Duration(c.cfg.Noise/r*float64(time.Second))))
	}
	return d
}

// expected is the number of points that unrelated alarms may have added to a
// group, with a margin of three standard deviations.
func (c *Correlator) expected(g *group, now time.Time) int {
	if c.cfg.Noise <= 0 {
		return 0
	}
	stations := map[string]bool{}
	for _, m := range g.members {
		stations[m.point.Group1] = true
	}
	r := 0.0
	for s := range stations {
		r += c.noise.rate(s, g.begin)
	}
	n := r * now.Sub(g.begin).Seconds()
	return int(n + 3*math.Sqrt(n))
}
