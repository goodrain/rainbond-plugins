package kube

import "testing"

func TestLocalReadOnlyConnectionRejectsUnsafeEndpoints(t *testing.T) {
	for _, endpoint := range []string{"http://cluster.example", "http://localhost.example", "https://user:pass@cluster.example", "https://cluster.example/?query=value", "file:///tmp/api"} {
		if _, err := NewExternalReadOnly("r", endpoint, "", ""); err == nil {
			t.Fatal("unsafe endpoint accepted")
		}
	}
	if _, err := NewExternalReadOnly("r", "http://127.0.0.1:8001", "", ""); err != nil {
		t.Fatal("local authenticated proxy not accepted", err)
	}
}
