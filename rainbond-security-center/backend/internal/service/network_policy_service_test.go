package service

import (
	"context"
	"testing"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestTrivySecurityServiceCreatesAndReadsComponentNetworkPolicy(t *testing.T) {
	svc := newTestTrivySecurityService(
		rainbondPod("team-runtime", "backend-7d9c4", "registry.example.com/app/backend:latest", map[string]string{
			"name":          "gr614a46",
			"service_alias": "gr614a46",
			"service_id":    "d3906d4b96dbc71cf18e5461e95614a46",
			"tenant_name":   "oyql35ju",
		}),
	)
	query := model.ComponentNetworkPolicyQuery{
		TeamName:     "oyql35ju",
		RegionName:   "rainbond",
		ServiceAlias: "gr614a46",
		ServiceID:    "gr614a46",
	}

	policy, err := svc.UpdateComponentNetworkPolicy(context.Background(), model.ComponentNetworkPolicyUpdate{
		Query:   query,
		Enabled: true,
		InboundRules: []model.NetworkPolicyRule{{
			ID:   "manual-in",
			Peer: "gr-gateway",
			Port: 8080,
		}},
		OutboundRules: []model.NetworkPolicyRule{{
			ID:   "manual-out",
			Peer: "gr-redis",
			Port: 6379,
		}},
	})
	if err != nil {
		t.Fatalf("update component network policy: %v", err)
	}
	if !policy.Enabled || policy.Namespace != "team-runtime" || policy.PolicyName == "" {
		t.Fatalf("expected enabled policy in target pod namespace, got %+v", policy)
	}

	rawPolicy, err := svc.client.Resource(networkPolicyGVR).Namespace("team-runtime").Get(context.Background(), policy.PolicyName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get created network policy: %v", err)
	}
	assertNetworkPolicySelectsComponent(t, rawPolicy, "d3906d4b96dbc71cf18e5461e95614a46")
	assertNetworkPolicyAllowsPeer(t, rawPolicy, "ingress", "from", "gr-gateway", 8080)
	assertNetworkPolicyAllowsPeer(t, rawPolicy, "egress", "to", "gr-redis", 6379)

	read, err := svc.GetComponentNetworkPolicy(context.Background(), query)
	if err != nil {
		t.Fatalf("get component network policy: %v", err)
	}
	if !read.Enabled || len(read.InboundRules) != 1 || len(read.OutboundRules) != 1 {
		t.Fatalf("expected persisted inbound/outbound rules, got %+v", read)
	}
	if read.InboundRules[0].Peer != "gr-gateway" || read.InboundRules[0].Port != 8080 || !read.InboundRules[0].Removable {
		t.Fatalf("unexpected inbound rule: %+v", read.InboundRules[0])
	}
	if read.OutboundRules[0].Peer != "gr-redis" || read.OutboundRules[0].Port != 6379 || !read.OutboundRules[0].Removable {
		t.Fatalf("unexpected outbound rule: %+v", read.OutboundRules[0])
	}
}

func TestTrivySecurityServiceDeletesManagedComponentNetworkPolicyWhenOpened(t *testing.T) {
	svc := newTestTrivySecurityService(
		rainbondPod("team-runtime", "backend-7d9c4", "registry.example.com/app/backend:latest", map[string]string{
			"name":          "gr614a46",
			"service_alias": "gr614a46",
			"service_id":    "d3906d4b96dbc71cf18e5461e95614a46",
			"tenant_name":   "oyql35ju",
		}),
	)
	query := model.ComponentNetworkPolicyQuery{
		TeamName:     "oyql35ju",
		RegionName:   "rainbond",
		ServiceAlias: "gr614a46",
		ServiceID:    "gr614a46",
	}
	created, err := svc.UpdateComponentNetworkPolicy(context.Background(), model.ComponentNetworkPolicyUpdate{
		Query:   query,
		Enabled: true,
		InboundRules: []model.NetworkPolicyRule{{
			Peer: "gr-gateway",
			Port: 8080,
		}},
	})
	if err != nil {
		t.Fatalf("create component network policy: %v", err)
	}

	opened, err := svc.UpdateComponentNetworkPolicy(context.Background(), model.ComponentNetworkPolicyUpdate{
		Query:   query,
		Enabled: false,
	})
	if err != nil {
		t.Fatalf("disable component network policy: %v", err)
	}
	if opened.Enabled {
		t.Fatalf("expected policy to be disabled, got %+v", opened)
	}
	list, err := svc.client.Resource(networkPolicyGVR).Namespace("team-runtime").List(context.Background(), metav1.ListOptions{})
	if err != nil {
		t.Fatalf("list network policies: %v", err)
	}
	for i := range list.Items {
		if list.Items[i].GetName() == created.PolicyName {
			t.Fatalf("expected managed network policy %s to be deleted", created.PolicyName)
		}
	}
}

func TestTrivySecurityServicePreservesComponentNetworkPolicyRuleMetadata(t *testing.T) {
	svc := newTestTrivySecurityService(
		rainbondPod("team-runtime", "backend-7d9c4", "registry.example.com/app/backend:latest", map[string]string{
			"name":          "gr614a46",
			"service_alias": "gr614a46",
			"service_id":    "d3906d4b96dbc71cf18e5461e95614a46",
			"tenant_name":   "oyql35ju",
		}),
	)
	query := model.ComponentNetworkPolicyQuery{
		TeamName:     "oyql35ju",
		RegionName:   "rainbond",
		ServiceAlias: "gr614a46",
		ServiceID:    "gr614a46",
	}

	_, err := svc.UpdateComponentNetworkPolicy(context.Background(), model.ComponentNetworkPolicyUpdate{
		Query:   query,
		Enabled: true,
		InboundRules: []model.NetworkPolicyRule{{
			ID:        "auto-in-gr-frontend-8080",
			Peer:      "gr-frontend",
			Port:      8080,
			Origin:    "依赖自动生成",
			Removable: false,
		}},
		OutboundRules: []model.NetworkPolicyRule{{
			ID:        "manual-out-gr-redis-6379",
			Peer:      "gr-redis",
			Port:      6379,
			Origin:    "手动新增",
			Removable: true,
		}},
	})
	if err != nil {
		t.Fatalf("update component network policy: %v", err)
	}

	read, err := svc.GetComponentNetworkPolicy(context.Background(), query)
	if err != nil {
		t.Fatalf("get component network policy: %v", err)
	}
	if len(read.InboundRules) != 1 || read.InboundRules[0].Origin != "依赖自动生成" || read.InboundRules[0].Removable {
		t.Fatalf("expected dependency inbound rule metadata to be preserved, got %+v", read.InboundRules)
	}
	if len(read.OutboundRules) != 1 || read.OutboundRules[0].Origin != "手动新增" || !read.OutboundRules[0].Removable {
		t.Fatalf("expected manual outbound rule metadata to be preserved, got %+v", read.OutboundRules)
	}
}

func TestTrivySecurityServiceSyncsDependencyNetworkPolicyRules(t *testing.T) {
	svc := newTestTrivySecurityService(
		rainbondPod("team-runtime", "backend-7d9c4", "registry.example.com/app/backend:latest", map[string]string{
			"name":          "gr614a46",
			"service_alias": "gr614a46",
			"service_id":    "d3906d4b96dbc71cf18e5461e95614a46",
			"tenant_name":   "oyql35ju",
		}),
	)
	query := model.ComponentNetworkPolicyQuery{
		TeamName:     "oyql35ju",
		RegionName:   "rainbond",
		ServiceAlias: "gr614a46",
		ServiceID:    "gr614a46",
	}

	_, err := svc.UpdateComponentNetworkPolicy(context.Background(), model.ComponentNetworkPolicyUpdate{
		Query:   query,
		Enabled: true,
		InboundRules: []model.NetworkPolicyRule{
			{Peer: "manual-client", Port: 8080, Origin: "手动新增", Removable: true},
			{Peer: "old-auto-client", Port: 8080, Origin: "依赖自动生成", Removable: false},
		},
		OutboundRules: []model.NetworkPolicyRule{
			{Peer: "manual-target", Port: 6379, Origin: "手动新增", Removable: true},
			{Peer: "old-auto-target", Port: 6379, Origin: "依赖自动生成", Removable: false},
		},
	})
	if err != nil {
		t.Fatalf("seed component network policy: %v", err)
	}

	synced, err := svc.SyncComponentNetworkPolicyDependencies(context.Background(), model.ComponentNetworkPolicyDependencySync{
		Query: query,
		InboundRules: []model.NetworkPolicyRule{
			{Peer: "new-auto-client", Port: 8080},
		},
		OutboundRules: []model.NetworkPolicyRule{
			{Peer: "new-auto-target", Port: 3306},
		},
	})
	if err != nil {
		t.Fatalf("sync dependency network policy rules: %v", err)
	}

	assertRuleState(t, synced.InboundRules, "manual-client", 8080, "手动新增", true)
	assertRuleState(t, synced.InboundRules, "new-auto-client", 8080, "依赖自动生成", false)
	assertRuleAbsent(t, synced.InboundRules, "old-auto-client", 8080)
	assertRuleState(t, synced.OutboundRules, "manual-target", 6379, "手动新增", true)
	assertRuleState(t, synced.OutboundRules, "new-auto-target", 3306, "依赖自动生成", false)
	assertRuleAbsent(t, synced.OutboundRules, "old-auto-target", 6379)
}

func TestTrivySecurityServiceSkipsDependencySyncWhenNetworkPolicyDisabled(t *testing.T) {
	svc := newTestTrivySecurityService(
		rainbondPod("team-runtime", "backend-7d9c4", "registry.example.com/app/backend:latest", map[string]string{
			"name":          "gr614a46",
			"service_alias": "gr614a46",
			"service_id":    "d3906d4b96dbc71cf18e5461e95614a46",
			"tenant_name":   "oyql35ju",
		}),
	)
	query := model.ComponentNetworkPolicyQuery{
		TeamName:     "oyql35ju",
		RegionName:   "rainbond",
		ServiceAlias: "gr614a46",
		ServiceID:    "gr614a46",
	}

	synced, err := svc.SyncComponentNetworkPolicyDependencies(context.Background(), model.ComponentNetworkPolicyDependencySync{
		Query:        query,
		InboundRules: []model.NetworkPolicyRule{{Peer: "new-auto-client", Port: 8080}},
	})
	if err != nil {
		t.Fatalf("sync disabled dependency network policy rules: %v", err)
	}
	if synced.Enabled || len(synced.InboundRules) != 0 || len(synced.OutboundRules) != 0 {
		t.Fatalf("expected disabled policy to stay untouched, got %+v", synced)
	}
}

func assertRuleState(t *testing.T, rules []model.NetworkPolicyRule, peer string, port int, origin string, removable bool) {
	t.Helper()

	for _, rule := range rules {
		if rule.Peer == peer && rule.Port == port {
			if rule.Origin != origin || rule.Removable != removable {
				t.Fatalf("expected rule %s:%d origin=%q removable=%t, got %+v", peer, port, origin, removable, rule)
			}
			return
		}
	}
	t.Fatalf("expected rule %s:%d in %+v", peer, port, rules)
}

func assertRuleAbsent(t *testing.T, rules []model.NetworkPolicyRule, peer string, port int) {
	t.Helper()

	for _, rule := range rules {
		if rule.Peer == peer && rule.Port == port {
			t.Fatalf("expected rule %s:%d to be absent, got %+v", peer, port, rules)
		}
	}
}

func assertNetworkPolicySelectsComponent(t *testing.T, policy *unstructured.Unstructured, serviceID string) {
	t.Helper()

	value, _, _ := unstructured.NestedString(policy.Object, "spec", "podSelector", "matchLabels", "service_id")
	if value == serviceID {
		return
	}
	t.Fatalf("expected network policy to select component service_id %q, got %+v", serviceID, policy.Object["spec"])
}

func assertNetworkPolicyAllowsPeer(t *testing.T, policy *unstructured.Unstructured, ruleField, peerField, peer string, port int64) {
	t.Helper()

	rules, _, _ := unstructured.NestedSlice(policy.Object, "spec", ruleField)
	if len(rules) == 0 {
		t.Fatalf("expected %s rules, got %+v", ruleField, policy.Object["spec"])
	}
	rule, ok := rules[0].(map[string]any)
	if !ok {
		t.Fatalf("expected first %s rule to be an object, got %+v", ruleField, rules[0])
	}
	ports, _ := rule["ports"].([]any)
	if len(ports) != 1 {
		t.Fatalf("expected one %s port rule, got %+v", ruleField, ports)
	}
	portItem, ok := ports[0].(map[string]any)
	if !ok || portItem["port"] != port {
		t.Fatalf("expected %s port %d, got %+v", ruleField, port, ports[0])
	}
	peers, _ := rule[peerField].([]any)
	seen := map[string]bool{}
	for _, raw := range peers {
		peerItem, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		labels, _, _ := unstructured.NestedStringMap(peerItem, "podSelector", "matchLabels")
		for _, labelKey := range []string{"service_id", "service_alias", "component_alias", "name", "app.kubernetes.io/name"} {
			if labels[labelKey] == peer {
				seen[labelKey] = true
			}
		}
	}
	for _, labelKey := range []string{"service_id", "service_alias", "component_alias", "name", "app.kubernetes.io/name"} {
		if !seen[labelKey] {
			t.Fatalf("expected %s peer selector %s=%s, got %+v", ruleField, labelKey, peer, peers)
		}
	}
}
