package cleanup

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestZeroDayNodeImagesStillRequireUnreferencedEvidence(t *testing.T) {
	rules := DefaultRules()
	rule := rules["nodeResources"]
	rule.ImageIdleDays = 0
	if err := ValidateRule("nodeResources", rule); err != nil {
		t.Fatal("zero-day node images should be supported", err)
	}
	wire, _ := json.Marshal(rule)
	if !bytes.Contains(wire, []byte(`"imageIdleDays":0`)) {
		t.Fatal("zero-day image retention lost in policy response")
	}
	rule.CacheIdleDays = 0
	if ValidateRule("nodeResources", rule) == nil {
		t.Fatal("image rule relaxed cache retention")
	}
	rule = rules["nodeResources"]
	rule.ImageIdleDays = -1
	if ValidateRule("nodeResources", rule) == nil {
		t.Fatal("negative image retention accepted")
	}
}
