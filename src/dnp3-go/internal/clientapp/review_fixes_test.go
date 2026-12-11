package clientapp

import (
	"errors"
	"testing"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
)

func TestCommandAddressRejectsMalformed(t *testing.T) {
	cases := []struct {
		name string
		cmd  bson.M
		want int
		ok   bool
	}{
		{"missing", bson.M{}, -1, false},
		{"null", bson.M{"protocolSourceObjectAddress": nil}, -1, false},
		{"non-numeric", bson.M{"protocolSourceObjectAddress": "abc"}, -1, false},
		{"fractional", bson.M{"protocolSourceObjectAddress": 5.5}, -1, false},
		{"negative", bson.M{"protocolSourceObjectAddress": -1.0}, -1, false},
		{"too large", bson.M{"protocolSourceObjectAddress": 65541.0}, -1, false},
		{"zero", bson.M{"protocolSourceObjectAddress": 0.0}, 0, true},
		{"int32", bson.M{"protocolSourceObjectAddress": int32(7)}, 7, true},
		{"max", bson.M{"protocolSourceObjectAddress": 65535.0}, 65535, true},
	}
	for _, c := range cases {
		got, ok := commandAddress(c.cmd)
		if ok != c.ok || (ok && got != c.want) {
			t.Errorf("%s: commandAddress = %d, %v; want %d, %v", c.name, got, ok, c.want, c.ok)
		}
	}
}

func TestResumeTokenLostOnlyForNonResumableErrors(t *testing.T) {
	if resumeTokenLost(errors.New("connection refused")) {
		t.Error("a network error must keep the resume token")
	}
	if resumeTokenLost(mongo.CommandError{Code: 91, Name: "ShutdownInProgress"}) {
		t.Error("a transient server error must keep the resume token")
	}
	if !resumeTokenLost(mongo.CommandError{Code: 286, Name: "ChangeStreamHistoryLost"}) {
		t.Error("ChangeStreamHistoryLost must drop the resume token")
	}
	if !resumeTokenLost(mongo.CommandError{Code: 280, Name: "ChangeStreamFatalError"}) {
		t.Error("ChangeStreamFatalError must drop the resume token")
	}
}
