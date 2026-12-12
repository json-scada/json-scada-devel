package main

import (
	"context"
	"net/netip"
	"testing"
	"time"

	"github.com/dscsystems/go-iec61850/client"
)

// The driver never disables a block it has no evidence of owning (#430).
func TestClaimRCB(t *testing.T) {
	us := netip.MustParseAddr("10.0.0.5")
	them := []byte{10, 0, 0, 9}
	ours := []byte{10, 0, 0, 5}
	cases := []struct {
		name              string
		occ               rcbOccupancy
		explicit, resumed bool
		use, mayDisable   bool
	}{
		{"idle block", rcbOccupancy{enabledKnown: true}, false, false, true, false},
		{"idle block in topics", rcbOccupancy{enabledKnown: true}, true, false, true, false},
		{"Ed1 enabled, no evidence", rcbOccupancy{enabledKnown: true, enabled: true}, false, false, false, false},
		{"Ed1 enabled, in topics", rcbOccupancy{enabledKnown: true, enabled: true}, true, false, true, true},
		{"Ed1 enabled, saved EntryID", rcbOccupancy{enabledKnown: true, enabled: true}, false, true, true, true},
		{"URCB reserved, no evidence", rcbOccupancy{enabledKnown: true, reserved: true}, false, false, false, false},
		{"Ed2 enabled by another host", rcbOccupancy{enabledKnown: true, enabled: true, owner: them}, true, true, false, false},
		{"Ed2 reserved by another host", rcbOccupancy{enabledKnown: true, reserved: true, owner: them}, false, false, false, false},
		{"Ed2 enabled by this host", rcbOccupancy{enabledKnown: true, enabled: true, owner: ours}, false, false, true, true},
		{"unparsable Owner, enabled", rcbOccupancy{enabledKnown: true, enabled: true, owner: []byte{1, 2, 3}}, true, false, false, false},
		{"stale Owner on idle block", rcbOccupancy{enabledKnown: true, owner: them}, false, false, true, false},
		{"state unknown, no evidence", rcbOccupancy{}, false, false, true, false},
		{"state unknown, in topics", rcbOccupancy{}, true, false, true, true},
	}
	for _, c := range cases {
		got := claimRCB(c.occ, us, c.explicit, c.resumed)
		if got.use != c.use || got.mayDisable != c.mayDisable {
			t.Errorf("%s: use=%v mayDisable=%v, want use=%v mayDisable=%v (%s)",
				c.name, got.use, got.mayDisable, c.use, c.mayDisable, got.reason)
		}
	}
}

// A block another client holds is read as enabled with that client's
// Owner. When the Owner is not this host the driver must leave the block
// alone, and keep the data set free for another block.
func TestLoopbackRCBOfAnotherHostIsLeftAlone(t *testing.T) {
	addr, _ := startTestIED(t)

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	other, err := client.Dial(ctx, addr, client.WithTimeout(5*time.Second))
	if err != nil {
		t.Fatalf("dial the other client: %v", err)
	}
	defer other.Close()
	held, err := other.GetRCB(ctx, sampleBRCB)
	if err != nil {
		t.Fatalf("GetRCB: %v", err)
	}
	held.Buffered = true
	if _, err := other.EnableReporting(ctx, held, func(*client.Report) {}); err != nil {
		t.Fatalf("the other client could not take the block: %v", err)
	}

	conn := newTestConnection(addr)
	redundancy.ForceActive(true)
	defer redundancy.ForceActive(false)
	connectTest(t, conn)
	drainQueue()
	defer drainQueue()

	domain, item := rcbToMMS(sampleBRCB)
	occ := readRCBOccupancy(ctx, conn.Client(), domain, item, true)
	if !occ.enabledKnown || !occ.enabled {
		t.Fatalf("occupancy = %+v, want the block read as enabled", occ)
	}
	if owner, ok := ownerAddr(occ.owner); !ok || owner != netip.MustParseAddr("127.0.0.1") {
		t.Fatalf("Owner = %x, want the other client's 127.0.0.1", occ.owner)
	}

	// The other client is on another host as far as the driver knows.
	conn.localIP = netip.MustParseAddr("192.0.2.1")
	conn.Topics = []string{string(sampleBRCB)} // even when listed explicitly
	enableRCB(ctx, conn, sampleBRCB, true)
	if len(conn.Subs) != 0 {
		t.Errorf("subscriptions = %d, want none on another host's block", len(conn.Subs))
	}
	if len(conn.RcbByDataSet) != 0 {
		t.Errorf("data set claimed by another host's block: %v", conn.RcbByDataSet)
	}
	if occ := readRCBOccupancy(ctx, conn.Client(), domain, item, true); !occ.enabled {
		t.Error("the other client's block was disabled")
	}
}
