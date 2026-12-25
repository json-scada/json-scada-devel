package correlator

import (
	"testing"
	"time"

	"alarm-analytics/internal/scada"
	"alarm-analytics/internal/topology"
)

var t0 = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// station has one bay with a protection, a breaker and equipment alarms.
func station(first int, name string, into map[int]*scada.Point) {
	add := func(n int, on string, event bool) {
		into[first+n] = &scada.Point{ID: first + n, Tag: name, Group1: name, Group2: "BAY1", Digital: true, StateOn: on, IsEvent: event, AlarmState: 1, Priority: 1}
	}
	add(0, "OPERATED", true)
	add(1, "CLOSED", false)
	for i := 2; i < 30; i++ {
		add(i, "FAILURE", false)
	}
}

func setup(t *testing.T) (*Correlator, func(point int, ms int) scada.Alarm) {
	t.Helper()
	points := map[int]*scada.Point{}
	station(100, "A", points)
	station(200, "B", points)
	id := 0
	return New(Default(), topology.Groups{W: topology.GroupWeights{Station: 0.4, Bay: 0.8, Device: 0.9}}, points), func(point, ms int) scada.Alarm {
		id++
		at := t0.Add(time.Duration(ms) * time.Millisecond)
		return scada.Alarm{ID: id, Point: point, Time: at.Add(300 * time.Millisecond), Source: at, SourceOK: true, Value: 1, Active: true}
	}
}

func TestTripMakesOneIncident(t *testing.T) {
	c, a := setup(t)
	var alarms []scada.Alarm
	alarms = append(alarms, a(100, 0), a(101, 60))
	for i := 2; i < 12; i++ {
		alarms = append(alarms, a(100+i, 500+i*300))
	}
	c.Add(alarms)
	c.Add(alarms) // read again: no effect
	in := c.Incidents()
	if len(in) != 1 || len(in[0].Alarms) != 12 {
		t.Fatalf("%+v", in)
	}
	if len(in[0].Causes) == 0 || in[0].Causes[0].Point != 100 {
		t.Fatalf("causes %+v, want the protection", in[0].Causes)
	}
}

func TestStationsStayApart(t *testing.T) {
	c, a := setup(t)
	for i := range 10 {
		c.Add([]scada.Alarm{a(100+i, i*100), a(200+i, i*100+20)})
	}
	if in := c.Incidents(); len(in) != 2 || len(in[0].Points) != 10 || len(in[1].Points) != 10 {
		t.Fatalf("%+v", in)
	}
}

func TestOperatorOpensABreaker(t *testing.T) {
	c, a := setup(t)
	c.Add([]scada.Alarm{a(101, 0)})
	for i := range 6 { // unrelated alarms, one every 6 s
		c.Add([]scada.Alarm{a(102+i, 6000*(i+1))})
	}
	if in := c.Incidents(); len(in) != 0 {
		t.Fatalf("an incident from unrelated alarms: %+v", in)
	}
}

func TestLateAlarmJoinsByEventTime(t *testing.T) {
	c, a := setup(t)
	for i := range 8 {
		c.Add([]scada.Alarm{a(100+i, i*100)})
	}
	late := a(110, 900)
	late.Time = t0.Add(3 * time.Minute)
	c.Add([]scada.Alarm{late})
	if in := c.Incidents(); len(in) != 1 || len(in[0].Points) != 9 {
		t.Fatalf("%+v", in)
	}
}

func TestReconnectionClaimsNoCause(t *testing.T) {
	c, a := setup(t)
	c.Reconnected(0, t0)
	for i := range 10 {
		x := a(100+i, 1000+i)
		x.Source, x.SourceOK = time.Time{}, false
		c.Add([]scada.Alarm{x})
	}
	in := c.Incidents()
	if len(in) != 1 || !in[0].Burst || len(in[0].Causes) != 0 {
		t.Fatalf("%+v", in)
	}
}

func TestRepeatingPointLeavesTheIncident(t *testing.T) {
	c, a := setup(t)
	for i := range 8 {
		c.Add([]scada.Alarm{a(100+i, i*100)})
	}
	for i := range 20 {
		c.Add([]scada.Alarm{a(115, 1000+i*500)})
	}
	in := c.Incidents()
	if len(in) != 1 || len(in[0].Points) != 8 {
		t.Fatalf("%+v", in)
	}
}
