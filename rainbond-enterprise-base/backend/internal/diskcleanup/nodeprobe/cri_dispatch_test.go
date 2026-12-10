package nodeprobe

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestCRIImageDispatchSeparatesDirectoryAdmission(t *testing.T) {
	var image, directory ManagedTarget
	raw := `{"nodeUid":"node-uid","storageId":"store","entry":"` + strings.Repeat("a", 64) + `","fingerprint":"` + strings.Repeat("b", 64) + `","kind":"images"}`
	if err := json.Unmarshal([]byte(raw), &image); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(strings.Replace(raw, `,"kind":"images"`, "", 1)), &directory); err != nil {
		t.Fatal(err)
	}
	a, err := NewNodeRequest(image, "generation", "owner", "operation", "plan")
	if err != nil {
		t.Fatal(err)
	}
	b, err := NewNodeRequest(directory, "generation", "owner", "operation", "plan")
	if err != nil {
		t.Fatal(err)
	}
	if a.Scope == b.Scope || a.Target == b.Target {
		t.Fatal("image deletion must not reuse directory admission identity")
	}
}
