package main

import (
	"fmt"
	"math"
	"sort"
)

// One bounded partition uses a frozen set of approved point families.
type Rule struct {
	ID                         string
	Revision, Policy, Priority int
	Level                      int
	Limit                      float64
}
type Binding struct {
	Key                       int64
	Generation                int64
	Kind                      string
	Momentary                 bool
	Scale, Offset, Hysteresis float64
	OnMS, OffMS               int64
	Rules                     []Rule
}
type Sample struct {
	Value              float64
	Invalid, Momentary bool
}
type State struct {
	Sequence       int64
	Level, Target  int
	Due, Qualifier int64
	Invalid        bool
	Active         string
	Value          float64
}
type Decision struct {
	ID                             int64 `bson:"_id"`
	At, Point, Sequence, Qualifier int64
	Generation                     int64
	Kind, Occurrence               string
	Rule                           Rule
	Value                          float64
}
type Engine struct {
	Now, Serial int64
	Points      map[int64]State
}

func (b Binding) rule(level int) Rule {
	for _, r := range b.Rules {
		if r.Level == level {
			return r
		}
	}
	return Rule{}
}
func (b Binding) classify(value float64, prev int) int {
	if b.Kind == "digital" {
		if value == b.Rules[0].Limit {
			return 1
		}
		return 0
	}
	// The strict entry and inclusive hold boundaries match the legacy ranges.
	entry, hold := 0, 0
	for _, r := range b.Rules {
		delta := value - r.Limit
		if r.Level < 0 {
			delta = -delta
		}
		if delta > b.Hysteresis && abs(r.Level) > abs(entry) {
			entry = r.Level
		}
		if delta >= -b.Hysteresis && r.Level*prev > 0 && abs(r.Level) <= abs(prev) && abs(r.Level) > abs(hold) {
			hold = r.Level
		}
	}
	if entry*prev <= 0 && entry != 0 || abs(entry) > abs(prev) {
		return entry
	}
	return hold
}
func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}

func (e *Engine) change(b Binding, s *State, at int64) []Decision {
	var out []Decision
	emit := func(kind string, r Rule) {
		e.Serial++
		out = append(out, Decision{e.Serial, at, b.Key, s.Sequence, s.Qualifier, b.Generation, kind, s.Active, r, s.Value})
	}
	if s.Active != "" {
		emit("return", b.rule(s.Level))
		s.Active = ""
	}
	if s.Target != 0 {
		r := b.rule(s.Target)
		s.Active = fmt.Sprintf("%s/%d/%d", r.ID, b.Generation, s.Qualifier)
		kind := "raise"
		if s.Level*s.Target > 0 && abs(s.Target) > abs(s.Level) {
			kind = "escalate"
		}
		emit(kind, r)
	}
	s.Level = s.Target
	s.Due = 0
	return out
}

// Advance uses the input watermark, never the host clock during replay.
// A deadline exactly at a sample boundary matures before that sample.
func (e *Engine) advance(bindings map[int64]Binding, now int64) []Decision {
	if now <= e.Now {
		return nil
	}
	var keys []int64
	for k, s := range e.Points {
		if s.Due != 0 && s.Due <= now {
			keys = append(keys, k)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		a, c := e.Points[keys[i]].Due, e.Points[keys[j]].Due
		if a == c {
			return keys[i] < keys[j]
		}
		return a < c
	})
	var out []Decision
	for _, k := range keys {
		s := e.Points[k]
		out = append(out, e.change(bindings[k], &s, s.Due)...)
		e.Points[k] = s
	}
	e.Now = now
	return out
}

func (e *Engine) input(b Binding, v Sample) []Decision {
	s := e.Points[b.Key]
	s.Sequence++
	defer func() { e.Points[b.Key] = s }()
	var out []Decision
	if s.Invalid != v.Invalid {
		s.Invalid = v.Invalid
		kind := "valid"
		if s.Invalid {
			kind = "invalid"
		}
		e.Serial++
		out = append(out, Decision{e.Serial, e.Now, b.Key, s.Sequence, s.Sequence, b.Generation, kind, s.Active, b.rule(s.Level), v.Value})
	}
	if v.Invalid {
		s.Due = 0
		s.Target = s.Level
		return out
	}
	s.Value = v.Value
	target := b.classify(v.Value, s.Level)
	if v.Momentary {
		if target != 0 {
			r := b.rule(target)
			e.Serial++
			id := fmt.Sprintf("%s/%d/%d", r.ID, b.Generation, s.Sequence)
			out = append(out, Decision{e.Serial, e.Now, b.Key, s.Sequence, s.Sequence, b.Generation, "momentary", id, r, v.Value})
		}
		return out
	}
	if target == s.Target {
		return out
	}
	s.Target = target
	s.Qualifier = s.Sequence
	s.Due = 0
	if target == s.Level {
		return out
	}
	delay := b.OnMS
	if target == 0 {
		delay = b.OffMS
	}
	if delay > 0 {
		s.Due = e.Now + delay
		return out
	}
	return append(out, e.change(b, &s, e.Now)...)
}

func (b Binding) validate() error {
	bad := fmt.Errorf("invalid binding for point %d", b.Key)
	if b.Key <= 0 || b.Generation <= 0 || len(b.Rules) == 0 || b.OnMS < 0 || b.OffMS < 0 || b.OnMS > 86400000 || b.OffMS > 86400000 || b.Hysteresis < 0 || b.Scale == 0 {
		return bad
	}
	if b.Kind == "digital" {
		if len(b.Rules) != 1 || b.Rules[0].Level != 1 || b.Rules[0].Limit != 0 && b.Rules[0].Limit != 1 || math.Abs(b.Scale) != 1 || b.Offset != 0 {
			return bad
		}
	} else if b.Kind != "analog" {
		return bad
	}
	for i, r := range b.Rules {
		if r.ID == "" || r.Revision < 1 || r.Policy < 1 || r.Priority < 0 || r.Priority > 9 || r.Level == 0 || abs(r.Level) > 3 {
			return bad
		}
		for _, p := range b.Rules[:i] {
			if p.Level == r.Level || p.Level < r.Level && p.Limit >= r.Limit || p.Level > r.Level && p.Limit <= r.Limit {
				return bad
			}
		}
	}
	return nil
}
