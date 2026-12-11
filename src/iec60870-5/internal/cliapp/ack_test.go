/*
 * IEC 60870-5-101/103/104 protocol drivers for {json:scada} - ack tests
 * {json:scada} - Copyright (c) 2020 - 2026 - Ricardo L. Olsen
 * This file is part of the JSON-SCADA distribution (https://github.com/riclolsen/json-scada).
 */

package cliapp

import (
	"context"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"iec60870-5/internal/conv"
	"iec60870-5/internal/testmongo"

	"github.com/riclolsen/go-iecp5/asdu"
	"github.com/riclolsen/json-scada/src/go-common/jsmongo"
)

// TestWriteAckCorrelation checks that a confirmation acknowledges only the
// pending command of its own connection, common address, object address and
// type, once, and never a command older than AckWindow.
func TestWriteAckCorrelation(t *testing.T) {
	_, db := testmongo.DB(t, "json_scada_cliack_test")
	col := db.Collection(jsmongo.CommandsQueueCollectionName)
	ctx := context.Background()
	now := time.Now()
	cmd := func(name string, ca, ioa int, typ asdu.TypeID, at time.Time) bson.M {
		return bson.M{"name": name, "protocolSourceConnectionNumber": 1.0,
			"protocolSourceCommonAddress": float64(ca), "protocolSourceObjectAddress": float64(ioa),
			"protocolSourceASDU": float64(typ), "timeTag": at}
	}
	docs := []interface{}{
		cmd("old", 2, 100, asdu.C_SC_NA_1, now.Add(-AckWindow-time.Minute)),
		cmd("ca2", 2, 100, asdu.C_SC_NA_1, now),
		cmd("ca3", 3, 100, asdu.C_SC_NA_1, now), // newest, other device
		cmd("setpoint", 2, 100, asdu.C_SE_NC_1, now),
	}
	if _, err := col.InsertMany(ctx, docs); err != nil {
		t.Fatal(err)
	}
	e := &Engine{}
	ack := conv.IecCmdAck{Ack: true, ConnNumber: 1, CommonAddress: 2, ObjectAddress: 100,
		TypeID: int(asdu.C_SC_NA_1), AckTimeTag: now}
	e.writeAck(col, ack)
	// a termination or a duplicate confirmation acknowledges nothing else
	ack.Ack = false
	e.writeAck(col, ack)

	want := map[string]interface{}{"old": nil, "ca2": true, "ca3": nil, "setpoint": nil}
	cur, err := col.Find(ctx, bson.M{})
	if err != nil {
		t.Fatal(err)
	}
	var got []bson.M
	if err := cur.All(ctx, &got); err != nil {
		t.Fatal(err)
	}
	for _, d := range got {
		name := d["name"].(string)
		if d["ack"] != want[name] {
			t.Errorf("%s: ack %v, want %v", name, d["ack"], want[name])
		}
	}
}
