package chatter

import (
	"sort"
	"time"

	"alarm-analytics/internal/scada"
)

// Mode is what a policy allows.
type Mode string

// Policy modes.
const (
	Off     Mode = "off"
	Observe Mode = "observe"
	Enforce Mode = "enforce"
)

// Level is how much a point is suppressed.
type Level int

// Suppression levels. Level 3, scan off, is never automatic.
const (
	Normal Level = iota
	Throttled
	Shelved
)

// Config holds the thresholds of sections 3.4 and 4 of the plan.
type Config struct {
	Mode             Mode
	MaxLevel         Level
	Throttle         time.Duration // interval at level 1
	Shelve           time.Duration // interval at level 2
	ShelveAfter      time.Duration // still chattering this long after level 1
	Quiet            time.Duration // release after this time with at most one change
	Expiry           time.Duration // the driver drops an entry that is not renewed
	BudgetShare      float64       // largest share of the points of a connection to shelve
	BudgetPoints     int           // and at least this many
	ProtectForwarded bool          // points sent to other control centres are protected
}

// DefaultConfig is the built-in configuration.
func DefaultConfig() Config {
	return Config{Mode: Observe, MaxLevel: Shelved, Throttle: 10 * time.Second, Shelve: time.Minute,
		ShelveAfter: 2 * time.Minute, Quiet: 10 * time.Minute, Expiry: 30 * time.Minute,
		BudgetShare: 0.02, BudgetPoints: 5}
}

// Protected reports whether automation must leave the point alone, and why.
func (c Config) Protected(p *scada.Point) (bool, string) {
	switch {
	case p.Priority == 0:
		return true, "priority 0"
	case p.Digital && p.IsEvent:
		return true, "protection event"
	case p.HasCommand:
		return true, "has a command"
	case p.Input:
		return true, "input of a calculation"
	case c.ProtectForwarded && p.Forwarded:
		return true, "sent to another control centre"
	}
	return false, ""
}

// Suppression is a document of pointSuppressions.
type Suppression struct {
	Point    int
	Level    Level
	Interval time.Duration
	Since    time.Time
	Until    time.Time
	Observed bool // policy observe: nothing is applied
	raised   time.Time
	quiet    time.Time // no more than one change since
	changes  int       // since quiet
	active   int       // changes since the level was raised
}

// ActionKind is a step the service must carry out.
type ActionKind string

// Actions.
const (
	ActionThrottle ActionKind = "throttle"
	ActionShelve   ActionKind = "shelve" // also sets alarmDisabled
	ActionRelease  ActionKind = "release"
	ActionReport   ActionKind = "report" // protected point, or budget reached
)

// Action is a decision.
type Action struct {
	Kind     ActionKind
	Point    int
	Reason   string
	Observed bool
	From     Level
}

// Controller decides the suppression of every point.
type Controller struct {
	cfg      Config
	points   map[int]*scada.Point
	size     map[int]int // points by connection
	open     map[int]*Suppression
	reported map[int]time.Time
}

// NewController creates a controller for the points of a site.
func NewController(cfg Config, points map[int]*scada.Point) *Controller {
	c := &Controller{cfg: cfg, points: points, size: map[int]int{}, open: map[int]*Suppression{}, reported: map[int]time.Time{}}
	for _, p := range points {
		c.size[p.Connection]++
	}
	return c
}

// Open returns the suppressions to apply, for the drivers.
func (c *Controller) Open() map[int]Suppression {
	out := make(map[int]Suppression, len(c.open))
	for id, s := range c.open {
		if !s.Observed {
			out[id] = *s
		}
	}
	return out
}

// Tick takes the detections of the last query and the changes the driver
// gates counted since the last tick. seen counts, for the points the gate
// does not follow, the changes found in hist.
func (c *Controller) Tick(now time.Time, found []Detection, gate map[int]int) []Action {
	var out []Action
	for _, d := range found {
		p := c.points[d.Point]
		if p == nil || c.cfg.Mode == Off || c.open[d.Point] != nil {
			continue
		}
		if yes, why := c.cfg.Protected(p); yes {
			out = c.report(out, now, d.Point, "protected: "+why)
			continue
		}
		s := &Suppression{Point: d.Point, Level: Throttled, Interval: c.interval(p, c.cfg.Throttle), Since: now,
			Until: now.Add(c.cfg.Expiry), Observed: c.cfg.Mode == Observe, raised: now, quiet: now}
		c.open[d.Point] = s
		out = append(out, Action{Kind: ActionThrottle, Point: d.Point, Observed: s.Observed})
	}

	detected := map[int]int{}
	for _, d := range found {
		detected[d.Point] = d.Changes
	}
	ids := make([]int, 0, len(c.open))
	for id := range c.open {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	for _, id := range ids {
		s := c.open[id]
		p := c.points[id]
		n := gate[id]
		if s.Observed {
			n = detected[id]
		}
		s.changes += n
		s.active += n
		if s.changes > 1 {
			s.quiet, s.changes = now, 0
		}
		if now.Sub(s.quiet) >= c.cfg.Quiet {
			delete(c.open, id)
			out = append(out, Action{Kind: ActionRelease, Point: id, Observed: s.Observed, From: s.Level})
			continue
		}
		s.Until = now.Add(c.cfg.Expiry)
		if s.Level == Throttled && p.Digital && c.cfg.MaxLevel >= Shelved && now.Sub(s.raised) >= c.cfg.ShelveAfter {
			if s.active > 5 {
				if !c.budget(p.Connection) {
					out = c.report(out, now, id, "too many chattering points on the connection")
				} else {
					s.Level, s.Interval = Shelved, c.interval(p, c.cfg.Shelve)
					out = append(out, Action{Kind: ActionShelve, Point: id, Observed: s.Observed, From: Throttled})
				}
			}
			s.raised, s.active = now, 0
		}
	}
	return out
}

func (c *Controller) report(out []Action, now time.Time, id int, reason string) []Action {
	if t, ok := c.reported[id]; ok && now.Sub(t) < c.cfg.Quiet {
		return out
	}
	c.reported[id] = now
	return append(out, Action{Kind: ActionReport, Point: id, Reason: reason})
}

// interval keeps a point from becoming invalid by timeout while throttled.
func (c *Controller) interval(p *scada.Point, d time.Duration) time.Duration {
	if p.InvalidAfter > 0 {
		d = min(d, time.Duration(p.InvalidAfter)*time.Second/3)
	}
	return d
}

func (c *Controller) budget(conn int) bool {
	n := 0
	for id, s := range c.open {
		if s.Level == Shelved && c.points[id].Connection == conn {
			n++
		}
	}
	return n < max(c.cfg.BudgetPoints, int(c.cfg.BudgetShare*float64(c.size[conn])))
}
