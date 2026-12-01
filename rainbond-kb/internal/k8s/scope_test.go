package k8s

import "testing"

func TestManagerNamespaceScope(t *testing.T) {
	t.Setenv("WATCH_NAMESPACE", "kb-verify-20261201")
	options, err := managerOptions()
	if err != nil {
		t.Fatal(err)
	}
	if len(options.Cache.DefaultNamespaces) != 1 {
		t.Fatal("scoped mode must not watch other namespaces")
	}
	if _, ok := options.Cache.DefaultNamespaces["kb-verify-20261201"]; !ok {
		t.Fatal("missing selected namespace")
	}
	if options.LeaderElectionNamespace != "kb-verify-20261201" {
		t.Fatal("leader election must remain in the authorized namespace")
	}
	t.Setenv("WATCH_NAMESPACE", "*")
	if _, err := managerOptions(); err == nil {
		t.Fatal("an invalid namespace must not silently enable cluster scope")
	}
	t.Setenv("WATCH_NAMESPACE", "")
	options, err = managerOptions()
	if err != nil || options.Cache.DefaultNamespaces != nil {
		t.Fatal("default mode must preserve existing behavior")
	}
}
