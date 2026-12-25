package correlator

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"alarm-analytics/internal/scada"
)

type kind int

const (
	kindOther    kind = iota
	kindLimit         // analog outside its limits
	kindStarted       // protection saw the fault: also relays far from it
	kindBreaker       // breaker position
	kindOperated      // protection gave the trip
)

// kindOf reads what an alarm says from the point, never from its tag.
func kindOf(p *scada.Point) kind {
	if !p.Digital {
		return kindLimit
	}
	on := strings.ToUpper(p.StateOn)
	switch {
	case p.IsEvent && containsAny(on, "START", "PICKUP", "PARTID", "ARRAN"):
		return kindStarted
	case containsAny(on, "OPERAT", "OPERAD", "TRIP", "ATUAD"):
		return kindOperated
	case p.HasCommand && position[on]:
		return kindBreaker
	}
	return kindOther
}

// position holds the texts of a closed breaker. Other points with a command,
// such as a recloser that can be blocked, say nothing about a fault.
var position = map[string]bool{"ON": true, "CLOSED": true, "LIGADO": true, "FECHADO": true, "FECHADA": true}

func containsAny(s string, parts ...string) bool {
	for _, x := range parts {
		if strings.Contains(s, x) {
			return true
		}
	}
	return false
}

var kindScore = map[kind]float64{kindOther: 0.1, kindLimit: 0.3, kindStarted: 0.9, kindBreaker: 1.5, kindOperated: 2.5}
var kindName = map[kind]string{kindOther: "state change", kindLimit: "limit alarm", kindStarted: "protection started",
	kindBreaker: "breaker change", kindOperated: "protection operated"}

// causes proposes up to three causes, one per bay, best first.
func (c *Correlator) causes(g *group) []Cause {
	members := make([]*member, 0, len(g.order))
	kinds := make([]kind, 0, len(g.order))
	strongest := kindOther
	for _, id := range c.relevant(g) {
		m := g.members[id]
		k := kindOf(m.point)
		members, kinds = append(members, m), append(kinds, k)
		strongest = max(strongest, k)
	}
	// The first operation or breaker change. Relays that only started say that
	// a fault exists, not where, and can come earlier.
	strongest = min(strongest, kindBreaker)
	var firstExact, firstAny time.Time
	for i, m := range members {
		if kinds[i] < strongest {
			continue
		}
		if m.exact && (firstExact.IsZero() || m.first.Before(firstExact)) {
			firstExact = m.first
		}
		if firstAny.IsZero() || m.first.Before(firstAny) {
			firstAny = m.first
		}
	}

	type bay struct {
		Cause
		early, trusted bool
		operated       int
		above          int
	}
	bays := map[string]*bay{}
	for i, m := range members {
		k := kinds[i]
		b := bay{trusted: c.topo.Trusted(m.point), early: m.exact && m.first.Equal(firstExact)}
		b.Point = m.point.ID
		b.Score = kindScore[k] + 0.05*float64(max(3-m.point.Priority, 0))
		b.Reasons = append(b.Reasons, kindName[k])
		if m.exact && !firstExact.IsZero() {
			lag := max(m.first.Sub(firstExact), 0)
			b.Score += 1.5 * math.Exp(-lag.Seconds()/0.1)
			if b.early {
				b.Reasons = append(b.Reasons, "first")
			} else {
				b.Reasons = append(b.Reasons, fmt.Sprintf("%d ms after the first", lag.Milliseconds()))
			}
		} else if !m.exact {
			b.Score += 0.6 * math.Exp(-max(m.first.Sub(firstAny), 0).Seconds()/3)
		}
		if b.trusted && k >= kindBreaker {
			for _, o := range members {
				if o != m && c.topo.Above(m.point, o.point) {
					b.above++
				}
			}
			b.Score += 1.5 * float64(b.above) / float64(len(members))
		}
		if b.above > 0 {
			b.Reasons = append(b.Reasons, fmt.Sprintf("above %d of %d", b.above, len(members)-1))
		}
		key := m.point.Group1 + "|" + m.point.Group2
		old := bays[key]
		if old != nil {
			b.operated = old.operated
		}
		if k == kindOperated {
			b.operated++
		}
		if old == nil || b.Score > old.Score {
			bays[key] = &b
		} else {
			old.operated = b.operated
		}
	}
	list := make([]*bay, 0, len(bays))
	mostAbove := 0
	for _, b := range bays {
		// more than one function operated in the bay
		b.Score += 0.25 * float64(min(max(b.operated-1, 0), 3))
		mostAbove = max(mostAbove, b.above)
		list = append(list, b)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Score != list[j].Score {
			return list[i].Score > list[j].Score
		}
		return list[i].Point < list[j].Point
	})
	if len(list) > 3 {
		list = list[:3]
	}
	var out []Cause
	for i, b := range list {
		b.Confidence = "low"
		if i == 0 && !firstExact.IsZero() && strongest >= kindBreaker {
			b.Confidence = "medium"
			clear := len(list) == 1 || b.Score-list[1].Score >= 0.5
			if clear && b.early && b.trusted && b.operated > 0 && b.above > 0 && b.above == mostAbove {
				b.Confidence = "high"
			}
		}
		out = append(out, b.Cause)
	}
	return out
}
