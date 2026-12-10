/*
 * {json:scada} - Copyright (c) 2020-2026 - Ricardo L. Olsen
 * This file is part of the JSON-SCADA distribution (https://github.com/riclolsen/json-scada).
 * Licensed under the GNU General Public License v3. See LICENSE in the repo root.
 */

package mongoio

import (
	"testing"
	"time"

	"iec61131-go/internal/engine"
)

// A rate-limited change that returns to the published value before the
// interval ends must not be published later by FlushPending.
func TestPendingDroppedWhenValueReturns(t *testing.T) {
	t0 := time.Now()
	d := &Driver{MinInterval: time.Second}
	b := OutputBinding{ID: 1.0, Path: "X", Root: "X", TagType: "analog"}
	p := engine.Publish(10.0)
	d.last = map[string]lastPub{IDKey(b.ID): {value: p.Value, str: p.ValueString, at: t0}}

	if _, _, _, ok := d.model(b, 20.0, false, t0.Add(100*time.Millisecond), false); ok {
		t.Fatal("20 inside the interval was published, want held")
	}
	if _, held := d.pending[IDKey(b.ID)]; !held {
		t.Fatal("20 not held pending")
	}
	if _, _, _, ok := d.model(b, 10.0, false, t0.Add(200*time.Millisecond), false); ok {
		t.Fatal("unchanged 10 was published")
	}
	if _, held := d.pending[IDKey(b.ID)]; held {
		t.Fatal("stale 20 still pending after the value returned to 10")
	}
}
