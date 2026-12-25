package sim

import (
	"fmt"
	"math"
	"math/rand/v2"
	"time"
)

// Signal faults of section 11.3 of the plan.
const (
	SignalClean  = "clean"
	SignalNoise  = "noise"  // the deviation grows
	SignalSpikes = "spikes" // single wrong samples
	SignalClock  = "clock"  // the device clock is wrong
	SignalDrift  = "drift"  // a slow offset
)

// SignalAnswer is the truth of a simulated analog history.
type SignalAnswer struct {
	Tag string `json:"tag"`
	// Reference measures the same quantity at another place.
	Reference string    `json:"reference"`
	Fault     string    `json:"fault"`
	Start     time.Time `json:"start,omitzero"`
	// Size is, by fault: times the normal noise, spikes per day, seconds of
	// clock error, or the final offset as a share of the usual value.
	Size float64 `json:"size,omitempty"`
	// Off tells that the equipment is out of service for some days. The
	// signal is then constant for a good reason: a trap, not a fault.
	Off bool `json:"off,omitempty"`
}

// SignalRow is a row of hist.
type SignalRow struct {
	Tag    string
	Time   time.Time
	Value  float64
	Source time.Time
}

// Signals generates pairs of analog histories that measure the same
// quantity, as a driver with a deadband records them: a daily and weekly
// load curve, steps, rounding, and noise. Half of the pairs have a fault in
// their first signal. emit gets the rows of one signal after another.
func Signals(seed uint64, pairs int, start time.Time, days int, emit func(SignalRow) error) ([]SignalAnswer, error) {
	const step = time.Minute
	faults := []string{SignalNoise, SignalSpikes, SignalClock, SignalDrift}
	var out []SignalAnswer
	n := days * 24 * 60
	for k := range pairs {
		rng := rand.New(rand.NewPCG(seed, uint64(k)))
		base := []float64{13.8, 69, 230, 50, 400}[rng.IntN(5)]
		daily, noise := 0.02+0.3*rng.Float64(), 0.001+0.002*rng.Float64()
		phase := rng.Float64() * 2 * math.Pi
		a := SignalAnswer{Tag: fmt.Sprintf("SIG%04dA", k), Reference: fmt.Sprintf("SIG%04dB", k), Fault: SignalClean, Off: k%5 == 4}
		if k%2 == 1 {
			a.Fault = faults[k/2%len(faults)]
			a.Start = start.Add(time.Duration(float64(days)*(0.3+0.3*rng.Float64())*24) * time.Hour)
			switch a.Fault {
			case SignalNoise:
				a.Size = 4 + 6*rng.Float64()
			case SignalSpikes:
				a.Size = 5 + 20*rng.Float64()
			case SignalClock:
				a.Size = 30 + 600*rng.Float64()
			case SignalDrift:
				a.Size = 0.01 + 0.03*rng.Float64()
			}
		}
		offFrom, offTo := -1, -1
		if a.Off {
			offFrom = n/10 + rng.IntN(n/10+1)
			offTo = offFrom + n/20
		}
		// the quantity, the same for both signals
		truth := make([]float64, n)
		level := 0.0
		for i := range truth {
			at := start.Add(time.Duration(i) * step)
			if rng.Float64() < 4.0/(24*60) { // a load is switched
				level += (rng.Float64() - 0.5) * daily / 2
				level *= 0.8
			}
			week := 1.0
			if d := at.Weekday(); d == time.Saturday || d == time.Sunday {
				week = 0.8
			}
			hour := float64(at.Hour()) + float64(at.Minute())/60
			truth[i] = base * (1 + week*daily*math.Sin(hour/24*2*math.Pi+phase) + level)
			if i >= offFrom && i < offTo {
				truth[i] = 0
			}
		}
		end := start.Add(time.Duration(n) * step)
		for side := range 2 {
			tag, faulty := a.Reference, false
			if side == 0 {
				tag, faulty = a.Tag, a.Fault != SignalClean
			}
			last, have := 0.0, false
			for i := range truth {
				at := start.Add(time.Duration(i) * step)
				v, dev, clock := truth[i], base*noise, 0.0
				if faulty && !at.Before(a.Start) && v != 0 {
					switch a.Fault {
					case SignalNoise:
						dev *= a.Size
					case SignalSpikes:
						if rng.Float64() < a.Size/(24*60) {
							v *= 1.3 + rng.Float64()
						}
					case SignalDrift:
						v += base * a.Size * float64(at.Sub(a.Start)) / float64(end.Sub(a.Start))
					}
				}
				if faulty && !at.Before(a.Start) && a.Fault == SignalClock {
					clock = a.Size
				}
				if v != 0 {
					v += rng.NormFloat64() * dev
				}
				v = math.Round(v/base*2000) / 2000 * base // resolution of the transducer
				if have && math.Abs(v-last) < base*0.001 && i%60 != 0 {
					continue // deadband, with a record every hour
				}
				last, have = v, true
				arrive := at.Add(time.Duration(rng.IntN(2000)) * time.Millisecond)
				err := emit(SignalRow{Tag: tag, Time: arrive, Value: v, Source: at.Add(time.Duration(clock * float64(time.Second)))})
				if err != nil {
					return nil, err
				}
			}
		}
		out = append(out, a)
	}
	return out, nil
}
