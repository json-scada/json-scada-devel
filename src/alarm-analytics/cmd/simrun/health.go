package main

import (
	"cmp"
	"errors"
	"flag"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"alarm-analytics/internal/health"
	"alarm-analytics/internal/sim"
)

// Targets of section 11.4 of the plan.
const (
	wantFaults   = 0.90
	wantFalse    = 1.0 / 1000 // per signal and month
	findIn       = 3 * 24 * time.Hour
	clearNoise   = 6
	clearSpikes  = 10
	clearClock   = 5
	secondsMonth = 30 * 86400
)

// healthScore counts by fault.
type healthScore struct {
	signals, wrong int
	hours          float64 // judged signal hours
	clear, found   map[string]int
	small, seen    map[string]int
	delay          map[string][]time.Duration
	falses         map[string]int // by behaviour and kind
}

func newHealthScore() *healthScore {
	return &healthScore{clear: map[string]int{}, found: map[string]int{}, small: map[string]int{}, seen: map[string]int{},
		delay: map[string][]time.Duration{}, falses: map[string]int{}}
}

// add scores a signal. changes are its findings, by time.
func (s *healthScore) add(a sim.SignalAnswer, faulty bool, changes []health.Change, start time.Time, days int) {
	s.signals++
	s.hours += float64(24 * max(0, days-health.Default().MinDays))
	fault := sim.SignalClean
	if faulty {
		fault = a.Fault
	}
	hit := time.Duration(-1)
	for _, c := range changes {
		if c.Ended {
			continue
		}
		if string(c.Kind) == fault && !c.At.Before(a.Start) {
			if hit < 0 {
				hit = c.At.Sub(a.Start)
			}
			continue
		}
		s.wrong++
		s.falses[cmp.Or(a.Trap, "plain")+", off "+fmt.Sprint(a.Off)+", fault "+fault+": "+string(c.Kind)]++
	}
	limit, ok := map[string]float64{sim.SignalNoise: clearNoise, sim.SignalSpikes: clearSpikes, sim.SignalClock: clearClock}[fault]
	if !ok || a.Start.Add(findIn).After(start.AddDate(0, 0, days)) {
		return
	}
	in := hit >= 0 && hit <= findIn
	if a.Size < limit {
		s.small[fault]++
		if in {
			s.seen[fault]++
		}
		return
	}
	s.clear[fault]++
	if in {
		s.found[fault]++
		s.delay[fault] = append(s.delay[fault], hit)
	}
}

func (s *healthScore) print() bool {
	var v verdict
	fmt.Println("| Fault | Clear faults | Found in 3 days | Median time | Result | Smaller faults | Found |")
	fmt.Println("|---|---:|---:|---:|---|---:|---:|")
	for _, k := range slices.Sorted(maps.Keys(s.clear)) {
		d := s.delay[k]
		slices.Sort(d)
		middle := "-"
		if len(d) > 0 {
			middle = fmt.Sprintf("%.0f h", d[len(d)/2].Hours())
		}
		share := float64(s.found[k]) / float64(s.clear[k])
		fmt.Printf("| %s | %d | %s | %s | %s | %d | %d |\n", k, s.clear[k], percent(share), middle, v.mark(share >= wantFaults), s.small[k], s.seen[k])
	}
	months := s.hours * 3600 / secondsMonth
	rate := float64(s.wrong) / months
	fmt.Printf("\nFalse findings: %d in %.0f signal months, %.2f per 1,000, %s\n", s.wrong, months, 1000*rate, v.mark(rate <= wantFalse))
	for _, k := range slices.Sorted(maps.Keys(s.falses)) {
		fmt.Printf("  %s: %d\n", k, s.falses[k])
	}
	return v.failed == 0
}

// hoursOf summarizes the rows of a signal.
func hoursOf(rows []health.Row, start time.Time, days int) []health.Hour {
	slices.SortStableFunc(rows, func(a, b health.Row) int { return a.Time.Compare(b.Time) })
	out := make([]health.Hour, 0, 24*days)
	i := 0
	for h := range 24 * days {
		at := start.Add(time.Duration(h) * time.Hour)
		k := i
		for k < len(rows) && rows[k].Time.Before(at.Add(time.Hour)) {
			k++
		}
		out = append(out, health.Summarize(at, rows[i:k]))
		i = k
	}
	return out
}

// track returns the findings of the two signals of a pair.
func track(a, b []health.Hour) (out [2][]health.Change) {
	t := health.Tracker{Config: health.Default()}
	for i := range a {
		for _, c := range t.Add(a[i], b[i]) {
			out[c.Point] = append(out[c.Point], c)
		}
	}
	return out
}

// runHealth scores the detectors of the sensor health in memory.
func runHealth(args []string) error {
	fs := flag.NewFlagSet("health", flag.ExitOnError)
	seed := fs.Uint64("seed", 9001, "seed: not one used for tuning")
	pairs := fs.Int("pairs", 2000, "pairs of signals")
	days := fs.Int("days", 30, "length of the histories")
	_ = fs.Parse(args)
	start := time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC)
	score, failed := newHealthScore(), error(nil)
	var mu sync.Mutex
	parallel(*pairs, func(k int) {
		rows := map[string][]health.Row{}
		a, err := sim.SignalPair(*seed, k, start, *days, func(r sim.SignalRow) error {
			rows[r.Tag] = append(rows[r.Tag], health.Row{Time: r.Time, Value: r.Value, Source: r.Source})
			return nil
		})
		found := track(hoursOf(rows[a.Tag], start, *days), hoursOf(rows[a.Reference], start, *days))
		mu.Lock()
		defer mu.Unlock()
		failed = errors.Join(failed, err)
		score.add(a, true, found[0], start, *days)
		score.add(a, false, found[1], start, *days)
	})
	if failed != nil {
		return failed
	}
	fmt.Printf("%d signals, %d days, seed %d\n\n", score.signals, *days, *seed)
	if !score.print() {
		return errors.New("some targets failed")
	}
	return nil
}
