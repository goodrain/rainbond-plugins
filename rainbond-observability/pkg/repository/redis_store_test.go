package repository

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugin-template/pkg/model"
)

type fakeRedisClient struct {
	calls         [][]string
	batchCalls    [][][]string
	keys          []interface{}
	keysByPattern map[string][]interface{}
	zrangeByKey   map[string][]interface{}
	hash          []interface{}
	hashByKey     map[string][]interface{}
	listsByKey    map[string][]interface{}
	get           interface{}
	members       []interface{}
	sets          map[string]interface{}
	errorsByKey   map[string]error
}

type orderedHashBatchClient struct {
	events []string
}

type directHashClient struct {
	calls   int
	failKey string
}

func (c *directHashClient) Do(_ context.Context, args ...string) (interface{}, error) {
	c.calls++
	if len(args) > 1 && args[1] == c.failKey {
		return nil, errors.New("read failed")
	}
	return []interface{}{
		"route_group", "/api/orders/*",
		"request_count", "1",
	}, nil
}

func (c *orderedHashBatchClient) Do(_ context.Context, args ...string) (interface{}, error) {
	return nil, nil
}

func (c *orderedHashBatchClient) DoBatch(_ context.Context, commands ...[]string) ([]interface{}, error) {
	c.events = append(c.events, "fetch:"+strconv.Itoa(len(commands)))
	values := make([]interface{}, len(commands))
	for index := range commands {
		values[index] = []interface{}{
			"route_group", "/api/orders/*",
			"request_count", "1",
		}
	}
	return values, nil
}

func (f *fakeRedisClient) DoBatch(ctx context.Context, commands ...[]string) ([]interface{}, error) {
	f.batchCalls = append(f.batchCalls, commands)
	values := make([]interface{}, 0, len(commands))
	for _, command := range commands {
		value, err := f.Do(ctx, command...)
		if err != nil {
			return nil, err
		}
		values = append(values, value)
	}
	return values, nil
}

func (f *fakeRedisClient) Do(_ context.Context, args ...string) (interface{}, error) {
	f.calls = append(f.calls, args)
	if len(args) > 1 && f.errorsByKey != nil {
		if err := f.errorsByKey[args[1]]; err != nil {
			return nil, err
		}
	}
	switch args[0] {
	case "KEYS":
		if f.keysByPattern != nil {
			if value, ok := f.keysByPattern[args[1]]; ok {
				return value, nil
			}
		}
		return f.keys, nil
	case "ZRANGEBYSCORE":
		if f.zrangeByKey != nil {
			if value, ok := f.zrangeByKey[args[1]]; ok {
				return value, nil
			}
		}
		return []interface{}{}, nil
	case "HGETALL":
		if f.hashByKey != nil {
			if value, ok := f.hashByKey[args[1]]; ok {
				return value, nil
			}
		}
		return f.hash, nil
	case "LRANGE":
		if f.listsByKey != nil {
			if value, ok := f.listsByKey[args[1]]; ok {
				return value, nil
			}
		}
		return []interface{}{}, nil
	case "GET":
		if f.sets != nil {
			if value, ok := f.sets[args[1]]; ok {
				return value, nil
			}
		}
		return f.get, nil
	case "MGET":
		values := make([]interface{}, 0, len(args)-1)
		for _, key := range args[1:] {
			if f.sets != nil {
				values = append(values, f.sets[key])
				continue
			}
			values = append(values, nil)
		}
		return values, nil
	case "SMEMBERS":
		if f.sets != nil {
			if value, ok := f.sets[args[1]]; ok {
				return value, nil
			}
		}
		return f.members, nil
	case "SET":
		if f.sets == nil {
			f.sets = make(map[string]interface{})
		}
		f.sets[args[1]] = args[2]
		return "OK", nil
	case "SADD":
		if f.sets == nil {
			f.sets = make(map[string]interface{})
		}
		existing, _ := f.sets[args[1]].([]interface{})
		for _, member := range args[2:] {
			existing = append(existing, member)
		}
		f.sets[args[1]] = existing
		return int64(1), nil
	case "ZADD":
		if f.sets == nil {
			f.sets = make(map[string]interface{})
		}
		existing, _ := f.sets[args[1]].([]interface{})
		for index := 3; index < len(args); index += 2 {
			existing = append(existing, args[index])
		}
		f.sets[args[1]] = existing
		return int64(1), nil
	case "SREM":
		if f.sets != nil {
			existing, _ := f.sets[args[1]].([]interface{})
			removed := int64(0)
			next := make([]interface{}, 0, len(existing))
			for _, item := range existing {
				itemValue, _ := item.(string)
				shouldRemove := false
				for _, member := range args[2:] {
					if itemValue == member {
						shouldRemove = true
						removed++
						break
					}
				}
				if !shouldRemove {
					next = append(next, item)
				}
			}
			f.sets[args[1]] = next
			return removed, nil
		}
		return int64(1), nil
	case "DEL":
		if f.sets != nil {
			delete(f.sets, args[1])
		}
		return int64(1), nil
	default:
		return int64(1), nil
	}
}

func TestRedisStoreStreamsHGETALLBatchesToVisitor(t *testing.T) {
	client := &orderedHashBatchClient{}
	store := NewRedisStore(client)
	keys := make([]string, redisBatchHGETALLLimit+1)
	for index := range keys {
		keys[index] = "bucket-" + strconv.Itoa(index)
	}

	err := store.forEachHGETALLBatch(context.Background(), keys, func(batchKeys []string, values []interface{}) error {
		client.events = append(client.events, "visit:"+strconv.Itoa(len(batchKeys)))
		if len(values) != len(batchKeys) {
			t.Fatalf("batch values = %d; want %d", len(values), len(batchKeys))
		}
		return nil
	})
	if err != nil {
		t.Fatalf("forEachHGETALLBatch() unexpected error: %v", err)
	}
	want := []string{
		"fetch:" + strconv.Itoa(redisBatchHGETALLLimit),
		"visit:" + strconv.Itoa(redisBatchHGETALLLimit),
		"fetch:1",
		"visit:1",
	}
	if !reflect.DeepEqual(client.events, want) {
		t.Fatalf("batch events = %#v; want %#v", client.events, want)
	}
}

func TestRedisStoreStreamsHGETALLWithoutBatchClient(t *testing.T) {
	client := &directHashClient{}
	store := NewRedisStore(client)
	visited := 0
	err := store.forEachHGETALLBatch(context.Background(), []string{"bucket-a", "bucket-b"}, func(batchKeys []string, values []interface{}) error {
		visited += len(batchKeys)
		if len(values) != len(batchKeys) {
			t.Fatalf("batch values = %d; want %d", len(values), len(batchKeys))
		}
		return nil
	})
	if err != nil {
		t.Fatalf("forEachHGETALLBatch() unexpected error: %v", err)
	}
	if visited != 2 || client.calls != 2 {
		t.Fatalf("visited/calls = %d/%d; want 2/2", visited, client.calls)
	}

	client.failKey = "bucket-b"
	if err := store.forEachHGETALLBatch(context.Background(), []string{"bucket-a", "bucket-b"}, func([]string, []interface{}) error {
		return nil
	}); err == nil {
		t.Fatal("forEachHGETALLBatch() error = nil; want direct read error")
	}
}

func TestRedisStoreStreamsHGETALLValidatesVisitorAndContext(t *testing.T) {
	store := NewRedisStore(&orderedHashBatchClient{})
	if err := store.forEachHGETALLBatch(context.Background(), nil, nil); err != nil {
		t.Fatalf("empty forEachHGETALLBatch() unexpected error: %v", err)
	}
	if err := store.forEachHGETALLBatch(context.Background(), []string{"bucket-a"}, nil); err == nil {
		t.Fatal("forEachHGETALLBatch() nil visitor error = nil")
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := store.forEachHGETALLBatch(ctx, []string{"bucket-a"}, func([]string, []interface{}) error { return nil }); !errors.Is(err, context.Canceled) {
		t.Fatalf("forEachHGETALLBatch() context error = %v; want context canceled", err)
	}

	wantErr := errors.New("stop visiting")
	if err := store.forEachHGETALLBatch(context.Background(), []string{"bucket-a"}, func([]string, []interface{}) error {
		return wantErr
	}); !errors.Is(err, wantErr) {
		t.Fatalf("forEachHGETALLBatch() visitor error = %v; want %v", err, wantErr)
	}
}

func TestRedisStoreSaveSLAConfigRegistersEnabledHealthCheck(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000000, 0) }

	err := store.SaveSLAConfig(context.Background(), model.SLAConfig{
		AppID:   "app-a",
		Enabled: true,
		URL:     "https://example.com/healthz",
	})
	if err != nil {
		t.Fatalf("SaveSLAConfig() unexpected error: %v", err)
	}

	var sawRegister bool
	raw, ok := client.sets["nm:app:app-a:sla-config"].(string)
	if !ok || raw == "" {
		t.Fatalf("saved config payload = %#v", client.sets["nm:app:app-a:sla-config"])
	}
	if !strings.Contains(raw, `"target":0.99`) || !strings.Contains(raw, `"interval_seconds":10`) {
		t.Fatalf("saved config payload = %s; want fixed defaults", raw)
	}
	for _, call := range client.calls {
		if len(call) == 3 && call[0] == "SADD" && call[1] == "nm:sla-health:apps" && call[2] == "app-a" {
			sawRegister = true
		}
	}
	if !sawRegister {
		t.Fatalf("expected SLA app registration, calls=%#v", client.calls)
	}
}

func TestRedisStoreListsAndDeletesSLAHealthConfigs(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000000, 0) }

	if err := store.SaveSLAConfig(context.Background(), model.SLAConfig{
		AppID:   "app-a",
		Enabled: true,
		URL:     "https://example.com/healthz",
	}); err != nil {
		t.Fatalf("SaveSLAConfig() unexpected error: %v", err)
	}
	configs, err := store.ListSLAHealthConfigs(context.Background())
	if err != nil {
		t.Fatalf("ListSLAHealthConfigs() unexpected error: %v", err)
	}
	if len(configs) != 1 || configs[0].AppID != "app-a" || !configs[0].Enabled {
		t.Fatalf("health configs = %#v; want enabled app-a", configs)
	}

	if err := store.DeleteSLAConfig(context.Background(), "app-a"); err != nil {
		t.Fatalf("DeleteSLAConfig() unexpected error: %v", err)
	}
	if _, ok := client.sets[slaConfigKey("app-a")]; ok {
		t.Fatalf("SLA config still exists after delete: %#v", client.sets)
	}
	if setContains(client.sets[slaHealthAppsKey()], "app-a") {
		t.Fatalf("SLA health registry still contains app-a: %#v", client.sets)
	}
	if err := store.DeleteSLAConfig(context.Background(), ""); err == nil {
		t.Fatal("DeleteSLAConfig() empty app id error = nil")
	}
}

func TestRedisStoreResolveRouteUsesStoredMappingAndComponentFallback(t *testing.T) {
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			routeMappingKey("route-a"): `{"route_id":"route-a","app_id":"app-a"}`,
		},
	}
	store := NewRedisStore(client)

	mapping, err := store.ResolveRoute(context.Background(), "route-a", "component-a")
	if err != nil {
		t.Fatalf("ResolveRoute() unexpected error: %v", err)
	}
	if mapping.RouteID != "route-a" || mapping.AppID != "app-a" || mapping.ComponentID != "component-a" {
		t.Fatalf("route mapping = %#v; want stored mapping with component fallback", mapping)
	}
	direct, err := store.ResolveRoute(context.Background(), "", "component-b")
	if err != nil || direct.ComponentID != "component-b" {
		t.Fatalf("ResolveRoute() direct component = %#v, %v", direct, err)
	}
	if _, err := store.ResolveRoute(context.Background(), "missing", "component-c"); err == nil {
		t.Fatal("ResolveRoute() missing mapping error = nil")
	}
}

func TestRedisStoreRecordSLAHealthCheckUsesBatchAndRecentFailure(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)

	err := store.RecordSLAHealthCheck(context.Background(), model.SLAHealthSample{
		AppID:      "app-a",
		CheckedAt:  1710000061,
		Success:    false,
		StatusCode: 500,
		LatencyMs:  25.5,
		ErrorType:  "status_code_5xx",
	})
	if err != nil {
		t.Fatalf("RecordSLAHealthCheck() unexpected error: %v", err)
	}
	if len(client.batchCalls) != 1 {
		t.Fatalf("batchCalls = %#v; want one batch", client.batchCalls)
	}
	commands := client.batchCalls[0]
	if len(commands) < 10 {
		t.Fatalf("commands = %#v; want bucket and recent failure commands", commands)
	}
	if commands[0][0] != "ZADD" || commands[0][1] != "nm:app:app-a:sla-health:index" || commands[0][2] != "1710000060" {
		t.Fatalf("first command = %#v; want ZADD minute index", commands[0])
	}
	var sawRecent bool
	for _, command := range commands {
		if len(command) >= 2 && command[0] == "LPUSH" && command[1] == "nm:app:app-a:sla-health:recent-failures" {
			sawRecent = true
		}
	}
	if !sawRecent {
		t.Fatalf("commands = %#v; want recent failure write", commands)
	}
}

func TestRedisStoreGetSLAHealthAggregateUsesTimeIndex(t *testing.T) {
	failurePayload, _ := json.Marshal(model.SLAHealthSample{
		AppID:      "app-a",
		CheckedAt:  1710000040,
		Success:    false,
		StatusCode: 500,
		ErrorType:  "status_code_5xx",
	})
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:sla-health:index": {"1710000000", "1710000060"},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:app-a:sla-health:bucket:1710000000": {
				"success_count", "4",
				"failure_count", "1",
				"latency_sum_ms", "100",
				"last_status_code", "200",
				"last_checked_at", "1710000050",
			},
			"nm:app:app-a:sla-health:bucket:1710000060": {
				"success_count", "5",
				"failure_count", "0",
				"latency_sum_ms", "150",
				"last_status_code", "204",
				"last_checked_at", "1710000068",
			},
		},
		listsByKey: map[string][]interface{}{
			"nm:app:app-a:sla-health:recent-failures": {string(failurePayload)},
		},
	}
	store := NewRedisStore(client)

	aggregate, err := store.GetSLAHealthAggregate(context.Background(), "app-a", time.Unix(1710000000, 0), time.Unix(1710000090, 0))
	if err != nil {
		t.Fatalf("GetSLAHealthAggregate() unexpected error: %v", err)
	}
	if aggregate.TotalChecks != 10 || aggregate.SuccessChecks != 9 || aggregate.FailureChecks != 1 {
		t.Fatalf("aggregate = %#v; want 9/10 success", aggregate)
	}
	if aggregate.LatencySumMs != 250 || aggregate.LastStatusCode != 204 || aggregate.LastCheckedAt != 1710000068 {
		t.Fatalf("aggregate metadata = %#v", aggregate)
	}
	if aggregate.LastUnavailableAt != 1710000040 {
		t.Fatalf("last unavailable = %d; want 1710000040", aggregate.LastUnavailableAt)
	}
	if countCommand(client.calls, "KEYS") != 0 {
		t.Fatalf("calls = %#v; want no KEYS", client.calls)
	}
	if countCommand(client.calls, "ZRANGEBYSCORE") != 1 {
		t.Fatalf("calls = %#v; want ZRANGEBYSCORE", client.calls)
	}
}

func countCommand(calls [][]string, command string) int {
	count := 0
	for _, call := range calls {
		if len(call) > 0 && call[0] == command {
			count++
		}
	}
	return count
}

func stringArgsContainPair(args []string, key, value string) bool {
	for i := 0; i+1 < len(args); i++ {
		if args[i] == key && args[i+1] == value {
			return true
		}
	}
	return false
}

func setContains(value interface{}, expected string) bool {
	for _, item := range stringSlice(value) {
		if item == expected {
			return true
		}
	}
	return false
}

func TestRedisStoreAddRouteGroupBucketUsesHotBucketTTL(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000010, 0) }

	err := store.AddRouteGroupBucket(context.Background(), model.AggregateScope{
		Kind: model.ScopeApp,
		ID:   "app-a",
	}, model.Window5m, 1710000005, model.RouteGroupMetric{
		RouteGroup:         "/api/order/detail/*",
		RequestCount:       1,
		ErrorCount:         1,
		UpstreamErrorCount: 1,
		LatencySumMs:       86,
		LatencyCount:       1,
		EgressBytes:        4096,
		AppID:              "app-a",
		TeamID:             "team-a",
		ComponentID:        "svc-a",
	})
	if err != nil {
		t.Fatalf("AddRouteGroupBucket() unexpected error: %v", err)
	}

	var sawScopeRegister bool
	var sawActiveScopeRegister bool
	for _, call := range client.calls {
		if len(call) == 3 && call[0] == "SADD" && call[1] == "nm:route-group:scopes" && call[2] == "app:app-a" {
			sawScopeRegister = true
		}
		if len(call) == 4 && call[0] == "ZADD" && call[1] == "nm:route-group:scopes:last-seen" && call[2] == "1710000010" && call[3] == "app:app-a" {
			sawActiveScopeRegister = true
		}
	}
	if !sawScopeRegister {
		t.Fatalf("expected scope registration, got %#v", client.calls)
	}
	if !sawActiveScopeRegister {
		t.Fatalf("expected active scope registration, got %#v", client.calls)
	}

	var evalCall []string
	for _, call := range client.calls {
		if len(call) > 0 && call[0] == "EVAL" {
			evalCall = call
		}
	}
	if evalCall == nil {
		t.Fatalf("expected route group bucket Lua write, got %#v", client.calls)
	}
	if len(evalCall) < 8 {
		t.Fatalf("unexpected EVAL call: %#v", evalCall)
	}
	if evalCall[2] != "2" {
		t.Fatalf("EVAL key count = %s; want 2", evalCall[2])
	}
	if evalCall[3] != "nm:app:app-a:5m:route-group:/api/order/detail/*:bucket:1710000005" {
		t.Fatalf("EVAL bucket key = %s", evalCall[3])
	}
	if evalCall[4] != "nm:app:app-a:route-group-buckets" {
		t.Fatalf("EVAL index key = %s", evalCall[4])
	}
	if evalCall[5] != "1710000005" || evalCall[6] != "2100" {
		t.Fatalf("EVAL bucket metadata = %#v; want bucket=1710000005 ttl=2100", evalCall[5:7])
	}
	for _, pair := range [][2]string{
		{"request_count", "1"},
		{"egress_bytes", "4096"},
		{"route_group", "/api/order/detail/*"},
		{"app_id", "app-a"},
		{"component_id", "svc-a"},
	} {
		if !stringArgsContainPair(evalCall, pair[0], pair[1]) {
			t.Fatalf("EVAL args missing %s=%s: %#v", pair[0], pair[1], evalCall)
		}
	}
}

func TestRedisStoreAddRouteGroupBucketPrunesExpiredIndexMembers(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710004205, 0) }

	err := store.AddRouteGroupBucket(context.Background(), model.AggregateScope{
		Kind: model.ScopePlatform,
	}, model.Window5m, 1710004205, model.RouteGroupMetric{
		RouteGroup:   "/api/ping",
		RequestCount: 1,
	})
	if err != nil {
		t.Fatalf("AddRouteGroupBucket() unexpected error: %v", err)
	}

	var evalCall []string
	for _, call := range client.calls {
		if len(call) > 0 && call[0] == "EVAL" {
			evalCall = call
			break
		}
	}
	if evalCall == nil {
		t.Fatalf("expected route group bucket Lua write, got %#v", client.calls)
	}
	if !strings.Contains(evalCall[1], "ZRANGEBYSCORE") || !strings.Contains(evalCall[1], "ZREM") {
		t.Fatalf("Lua script does not prune expired index members: %s", evalCall[1])
	}
	if len(evalCall) < 10 {
		t.Fatalf("unexpected EVAL call: %#v", evalCall)
	}
	if evalCall[7] != "1710002105" {
		t.Fatalf("index cutoff = %s; want 1710002105", evalCall[7])
	}
	if evalCall[8] != "1000" {
		t.Fatalf("index prune batch size = %s; want 1000", evalCall[8])
	}
}

func TestRedisStoreAppBucketKeyStaysAggregatedByRoute(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)
	first := model.RouteGroupMetric{
		RouteGroup:   "/api/ping",
		RequestCount: 30,
		LatencySumMs: 300,
		LatencyCount: 30,
		AppID:        "1023",
		ComponentID:  "gr1ea4bc",
	}
	second := model.RouteGroupMetric{
		RouteGroup:   "/api/ping",
		RequestCount: 40,
		LatencySumMs: 400,
		LatencyCount: 40,
		AppID:        "1023",
		ComponentID:  "gr707edd",
	}

	err := store.AddRouteGroupBucket(context.Background(), model.AggregateScope{
		Kind: model.ScopeApp,
		ID:   "1023",
	}, model.Window5m, 1710000005, first)
	if err != nil {
		t.Fatalf("AddRouteGroupBucket(first) unexpected error: %v", err)
	}
	err = store.AddRouteGroupBucket(context.Background(), model.AggregateScope{
		Kind: model.ScopeApp,
		ID:   "1023",
	}, model.Window5m, 1710000005, second)
	if err != nil {
		t.Fatalf("AddRouteGroupBucket(second) unexpected error: %v", err)
	}

	var bucketKeys []string
	for _, call := range client.calls {
		if len(call) > 3 && call[0] == "EVAL" {
			bucketKeys = append(bucketKeys, call[3])
		}
	}
	if len(bucketKeys) != 2 {
		t.Fatalf("bucket key writes = %#v; want two app-scope writes", bucketKeys)
	}
	if bucketKeys[0] != bucketKeys[1] {
		t.Fatalf("bucket keys = %#v; want same app route bucket to preserve app-level aggregation", bucketKeys)
	}
	if strings.Contains(bucketKeys[0], ":component:") {
		t.Fatalf("bucket key = %s; app-level key must not include component dimension", bucketKeys[0])
	}
}

func TestRedisStoreAddRouteGroupBucketSkipsEmptyStaticDisplayFields(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)

	err := store.AddRouteGroupBucket(context.Background(), model.AggregateScope{
		Kind: model.ScopePlatform,
	}, model.Window5m, 1710000005, model.RouteGroupMetric{
		RouteGroup:   "/api/order/detail/*",
		RequestCount: 1,
		AppID:        "app-a",
		Namespace:    "team-ns",
		TeamAlias:    "",
		AppName:      "",
	})
	if err != nil {
		t.Fatalf("AddRouteGroupBucket() unexpected error: %v", err)
	}

	var evalCall []string
	for _, call := range client.calls {
		if len(call) > 0 && call[0] == "EVAL" {
			evalCall = call
		}
	}
	if evalCall == nil {
		t.Fatalf("expected route group bucket Lua write, got %#v", client.calls)
	}
	if stringArgsContainPair(evalCall, "team_alias", "") {
		t.Fatalf("EVAL args include empty team_alias static field: %#v", evalCall)
	}
	if stringArgsContainPair(evalCall, "app_name", "") {
		t.Fatalf("EVAL args include empty app_name static field: %#v", evalCall)
	}
	if !stringArgsContainPair(evalCall, "namespace", "team-ns") {
		t.Fatalf("EVAL args = %#v; want non-empty namespace static field", evalCall)
	}
}

func TestRedisStoreAddRouteGroupBucketIndexesComponentByConsoleAndRegionAppID(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000010, 0) }

	err := store.AddRouteGroupBucket(context.Background(), model.AggregateScope{
		Kind: model.ScopeComponent,
		ID:   "gr1ea4bc",
	}, model.Window5m, 1710000005, model.RouteGroupMetric{
		RouteGroup:   "/api/ping",
		RequestCount: 1,
		AppID:        "1023",
		RegionAppID:  "region-app-a",
		ComponentID:  "gr1ea4bc",
	})
	if err != nil {
		t.Fatalf("AddRouteGroupBucket() unexpected error: %v", err)
	}
	if !setContains(client.sets[appComponentsKey("1023")], "gr1ea4bc") {
		t.Fatalf("console app component index = %#v; want gr1ea4bc", client.sets[appComponentsKey("1023")])
	}
	if !setContains(client.sets[appComponentsKey("region-app-a")], "gr1ea4bc") {
		t.Fatalf("region app component index = %#v; want gr1ea4bc", client.sets[appComponentsKey("region-app-a")])
	}
	if len(client.batchCalls) != 1 {
		t.Fatalf("batchCalls = %#v; want one batched write", client.batchCalls)
	}
	if len(client.batchCalls[0]) != 7 {
		t.Fatalf("batched commands = %#v; want legacy scope, active scope, bucket, and two component index pairs", client.batchCalls[0])
	}
}

func TestRedisStoreSaveRouteMappingRepairsConflictingCanonicalAppID(t *testing.T) {
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			appCanonicalKey("region-app-a"): "3",
			appAliasesKey("3"):              []interface{}{"region-app-a"},
		},
	}
	store := NewRedisStore(client)

	err := store.SaveRouteMapping(context.Background(), model.RouteMapping{
		RouteID:     "route-a",
		AppID:       "4",
		RegionAppID: "region-app-a",
	}, time.Hour)
	if err != nil {
		t.Fatalf("SaveRouteMapping() unexpected error: %v", err)
	}
	if got := client.sets[appCanonicalKey("region-app-a")]; got != "4" {
		t.Fatalf("canonical app id = %#v; want repaired app 4", got)
	}
	if setContains(client.sets[appAliasesKey("3")], "region-app-a") {
		t.Fatalf("old app aliases = %#v; want stale alias removed", client.sets[appAliasesKey("3")])
	}
	if !setContains(client.sets[appAliasesKey("4")], "region-app-a") {
		t.Fatalf("new app aliases = %#v; want region-app-a", client.sets[appAliasesKey("4")])
	}
}

func TestRedisStoreRefreshRouteGroupSnapshotsFiltersBucketsByWindow(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"platform"},
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_old:bucket:1709999000",
				"nm:platform:5m:route-group:_api_new:bucket:1710000005",
			},
		},
		hash: []interface{}{
			"route_group", "/api/new",
			"request_count", "1",
			"latency_count", "1",
			"latency_sum_ms", "10",
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	err := store.RefreshRouteGroupSnapshots(context.Background())
	if err != nil {
		t.Fatalf("RefreshRouteGroupSnapshots() unexpected error: %v", err)
	}

	var sawSnapshot bool
	for _, call := range client.calls {
		if len(call) >= 5 && call[0] == "SET" && call[1] == "nm:platform:5m:route-groups:summary" && call[3] == "EX" && call[4] == "600" {
			sawSnapshot = true
		}
		if call[0] == "KEYS" {
			t.Fatalf("RefreshRouteGroupSnapshots should use route bucket indexes without KEYS, got %#v", client.calls)
		}
	}
	if !sawSnapshot {
		t.Fatalf("expected summary snapshot write with TTL, got %#v", client.calls)
	}
}

func TestRedisStoreRefreshRouteGroupSnapshotsPrioritizesPlatformFiveMinuteSnapshot(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"app:app-a", "team:team-a", "platform"},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000010, 0) }

	if err := store.RefreshRouteGroupSnapshots(context.Background()); err != nil {
		t.Fatalf("RefreshRouteGroupSnapshots() unexpected error: %v", err)
	}

	var platformFiveMinuteIndex = -1
	var appFiveMinuteIndex = -1
	for index, call := range client.calls {
		if len(call) < 2 || call[0] != "SET" {
			continue
		}
		switch call[1] {
		case "nm:platform:5m:apps:throughput-top":
			platformFiveMinuteIndex = index
		case "nm:app:app-a:5m:route-groups:request-top":
			appFiveMinuteIndex = index
		}
	}
	if platformFiveMinuteIndex < 0 || appFiveMinuteIndex < 0 {
		t.Fatalf("missing expected snapshots in calls: %#v", client.calls)
	}
	if platformFiveMinuteIndex > appFiveMinuteIndex {
		t.Fatalf("platform 5m snapshot call index = %d, app 5m index = %d; want platform first", platformFiveMinuteIndex, appFiveMinuteIndex)
	}
}

func TestRedisStoreActiveSnapshotScopesIgnoresStaleLegacyMembers(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"app:stale"},
		zrangeByKey: map[string][]interface{}{
			activeScopeRegistryKey: {"app:active", "platform", "team:team-a"},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000010, 0) }

	scopes, err := store.activeSnapshotScopes(context.Background())
	if err != nil {
		t.Fatalf("activeSnapshotScopes() unexpected error: %v", err)
	}
	got := make([]string, 0, len(scopes))
	for _, scope := range scopes {
		got = append(got, scope.RedisPart())
	}
	want := []string{"platform", "team:team-a", "app:active"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("active scopes = %#v; want %#v", got, want)
	}
	if countCommand(client.calls, "SMEMBERS") != 0 {
		t.Fatalf("active registry should avoid legacy scope scan: %#v", client.calls)
	}
}

func TestRedisStoreRefreshPlatformSnapshotsReadsBucketsOncePerWindow(t *testing.T) {
	key := "nm:platform:5m:route-group:_api_ping:bucket:1710000005"
	client := &fakeRedisClient{
		members: []interface{}{"platform"},
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {key},
		},
		hashByKey: map[string][]interface{}{
			key: {
				"route_group", "/api/ping",
				"request_count", "1",
				"app_id", "1",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000010, 0) }

	if err := store.RefreshRouteGroupSnapshots(context.Background()); err != nil {
		t.Fatalf("RefreshRouteGroupSnapshots() unexpected error: %v", err)
	}
	if got := countCommand(client.calls, "HGETALL"); got != len(model.HotWindows()) {
		t.Fatalf("HGETALL calls = %d; want one bucket read per hot window", got)
	}
}

func TestRedisStoreRefreshPrioritySnapshotsOnlyBuildsPlatformAndTeamFiveMinuteData(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"app:app-a", "team:team-a", "platform"},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000010, 0) }

	if err := store.RefreshPriorityRouteGroupSnapshots(context.Background()); err != nil {
		t.Fatalf("RefreshPriorityRouteGroupSnapshots() unexpected error: %v", err)
	}
	var sawPlatform, sawTeam bool
	for _, call := range client.calls {
		if len(call) < 2 || call[0] != "SET" {
			continue
		}
		if strings.Contains(call[1], ":10m:") || strings.Contains(call[1], ":30m:") || strings.Contains(call[1], "nm:app:app-a:") {
			t.Fatalf("priority refresh wrote non-priority snapshot: %#v", call)
		}
		sawPlatform = sawPlatform || call[1] == "nm:platform:5m:apps:throughput-top"
		sawTeam = sawTeam || call[1] == "nm:team:team-a:5m:apps:throughput-top"
	}
	if !sawPlatform || !sawTeam {
		t.Fatalf("priority snapshots missing platform/team data: %#v", client.calls)
	}
}

func TestRedisStoreRefreshBackgroundSnapshotsDoesNotDuplicatePriorityData(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"app:app-a", "team:team-a", "platform"},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000010, 0) }

	if err := store.RefreshBackgroundRouteGroupSnapshots(context.Background()); err != nil {
		t.Fatalf("RefreshBackgroundRouteGroupSnapshots() unexpected error: %v", err)
	}
	var sawAppFiveMinute, sawPlatformTenMinute bool
	for _, call := range client.calls {
		if len(call) < 2 || call[0] != "SET" {
			continue
		}
		if strings.HasPrefix(call[1], "nm:platform:5m:") || strings.HasPrefix(call[1], "nm:team:team-a:5m:") {
			t.Fatalf("background refresh duplicated priority snapshot: %#v", call)
		}
		sawAppFiveMinute = sawAppFiveMinute || call[1] == "nm:app:app-a:5m:route-groups:request-top"
		sawPlatformTenMinute = sawPlatformTenMinute || call[1] == "nm:platform:10m:apps:throughput-top"
	}
	if !sawAppFiveMinute || !sawPlatformTenMinute {
		t.Fatalf("background snapshots missing expected data: %#v", client.calls)
	}
}

func TestRedisStoreRefreshRouteGroupSnapshotsContinuesAfterScopeFailure(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"app:broken", "platform"},
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "1",
				"app_id", "1",
			},
		},
		errorsByKey: map[string]error{
			"nm:app:broken:route-group-buckets": errors.New("redis unavailable"),
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000010, 0) }

	err := store.RefreshRouteGroupSnapshots(context.Background())
	if err == nil {
		t.Fatal("RefreshRouteGroupSnapshots() error = nil; want aggregated scope error")
	}
	for _, call := range client.calls {
		if len(call) >= 2 && call[0] == "SET" && call[1] == "nm:platform:5m:apps:throughput-top" {
			return
		}
	}
	t.Fatalf("platform snapshot was not written after another scope failed: %#v", client.calls)
}

func TestRedisStoreListRouteGroupsReadsSnapshot(t *testing.T) {
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			routeGroupSnapshotKey(model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, "errors"):     `[{"route_group":"/api/new","request_count":3,"error_count":1,"error_rate":0.3333333333333333,"avg_latency_ms":10}]`,
			routeGroupSnapshotMetaKey(model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, "errors"): `{"updated_unix":1710000009}`,
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListRouteGroups(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "errors")
	if err != nil {
		t.Fatalf("ListRouteGroups() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].RouteGroup != "/api/new" {
		t.Fatalf("route group = %q; want /api/new", items[0].RouteGroup)
	}
	for _, call := range client.calls {
		if call[0] == "KEYS" {
			t.Fatalf("ListRouteGroups should read snapshot without KEYS, got %#v", client.calls)
		}
	}
}

func TestRedisStoreListRouteGroupsFallsBackWhenSnapshotIsStale(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:route-group-buckets": {
				"nm:app:app-a:5m:route-group:_api_current:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:app-a:5m:route-group:_api_current:bucket:1710000005": {
				"route_group", "/api/current",
				"request_count", "7",
				"latency_count", "7",
				"latency_sum_ms", "70",
				"app_id", "app-a",
			},
		},
		sets: map[string]interface{}{
			routeGroupSnapshotKey(model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m, "summary"):     `[{"route_group":"/api/stale","request_count":99}]`,
			routeGroupSnapshotMetaKey(model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m, "summary"): `{"updated_unix":1709999900}`,
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListRouteGroups(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m, 50, "summary")
	if err != nil {
		t.Fatalf("ListRouteGroups() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].RouteGroup != "/api/current" || items[0].RequestCount != 7 {
		t.Fatalf("items[0] = %#v; want realtime bucket fallback", items[0])
	}
}

func TestRedisStoreListRouteGroupsFallsBackWhenSnapshotIsEmpty(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:route-group-buckets": {
				"nm:app:app-a:5m:route-group:_api_current:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:app-a:5m:route-group:_api_current:bucket:1710000005": {
				"route_group", "/api/current",
				"request_count", "5",
				"latency_count", "5",
				"latency_sum_ms", "50",
				"app_id", "app-a",
			},
		},
		sets: map[string]interface{}{
			routeGroupSnapshotKey(model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m, "summary"):     `[]`,
			routeGroupSnapshotMetaKey(model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m, "summary"): `{"updated_unix":1710000009}`,
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListRouteGroups(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m, 50, "summary")
	if err != nil {
		t.Fatalf("ListRouteGroups() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].RouteGroup != "/api/current" || items[0].RequestCount != 5 {
		t.Fatalf("items[0] = %#v; want realtime bucket fallback", items[0])
	}
}

func TestRedisStoreListRouteGroupsNormalizesNullSnapshotToEmptyList(t *testing.T) {
	client := &fakeRedisClient{get: `null`}
	store := NewRedisStore(client)

	items, err := store.ListRouteGroups(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m, 50, "summary")
	if err != nil {
		t.Fatalf("ListRouteGroups() unexpected error: %v", err)
	}
	if items == nil {
		t.Fatal("items is nil; want empty slice")
	}
	if len(items) != 0 {
		t.Fatalf("items length = %d; want 0", len(items))
	}
}

func TestRedisStoreAggregateComponentMetricsStreamsBucketBatches(t *testing.T) {
	scope := model.AggregateScope{Kind: model.ScopeComponent, ID: "component-a"}
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			routeGroupBucketIndexKey(scope): {
				"nm:component:component-a:5m:route-group:_api_orders:bucket:1710000005",
				"nm:component:component-a:5m:route-group:_api_pay:bucket:1710000006",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:component:component-a:5m:route-group:_api_orders:bucket:1710000005": {
				"route_group", "/api/orders/*",
				"request_count", "4",
				"error_count", "1",
				"component_id", "component-a",
				"service_alias", "orders",
			},
			"nm:component:component-a:5m:route-group:_api_pay:bucket:1710000006": {
				"route_group", "/api/pay/*",
				"request_count", "6",
				"error_count", "2",
				"component_id", "component-a",
				"service_alias", "orders",
			},
		},
	}
	store := NewRedisStore(client)

	metrics, err := store.aggregateComponentMetricsAt(context.Background(), scope, model.Window5m, time.Unix(1710000010, 0))
	if err != nil {
		t.Fatalf("aggregateComponentMetricsAt() unexpected error: %v", err)
	}
	metric := metrics["component-a"]
	if metric.RequestCount != 10 || metric.ErrorCount != 3 || metric.ServiceAlias != "orders" {
		t.Fatalf("component metric = %#v; want streamed aggregate 10 requests/3 errors", metric)
	}
	if len(client.batchCalls) != 1 || len(client.batchCalls[0]) != 2 {
		t.Fatalf("HGETALL batches = %#v; want one two-command batch", client.batchCalls)
	}
}

func TestRedisStoreAppComponentSummariesIgnoreAppOnlyBuckets(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:route-group-buckets": {
				"nm:app:app-a:5m:route-group:_api_orders:bucket:1710000005",
				"nm:app:app-a:5m:route-group:_api_pay:bucket:1710000005",
			},
		},
		hash: []interface{}{
			"route_group", "/api/orders/*",
			"request_count", "3",
			"error_count", "1",
			"latency_count", "3",
			"latency_sum_ms", "90",
			"component_id", "svc-a",
			"service_alias", "orders",
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListAppComponentSummaries(context.Background(), "app-a", model.Window5m, 50)
	if err != nil {
		t.Fatalf("ListAppComponentSummaries() unexpected error: %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("items = %#v; want app-scope buckets ignored for component summary", items)
	}
}

func TestRedisStoreAppComponentSummariesUseComponentScopesWhenAppBucketMergesSameRoute(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:1023:route-group-buckets": {
				"nm:app:1023:5m:route-group:_api_ping:bucket:1710000005",
			},
			"nm:component:gr1ea4bc:route-group-buckets": {
				"nm:component:gr1ea4bc:5m:route-group:_api_ping:bucket:1710000005",
			},
			"nm:component:gr707edd:route-group-buckets": {
				"nm:component:gr707edd:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:1023:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "70",
				"latency_count", "70",
				"latency_sum_ms", "700",
				"app_id", "1023",
				"component_id", "gr1ea4bc",
				"service_alias", "gr1ea4bc",
				"component_name", "订单组件",
			},
			"nm:component:gr1ea4bc:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "30",
				"latency_count", "30",
				"latency_sum_ms", "300",
				"app_id", "1023",
				"component_id", "gr1ea4bc",
				"service_alias", "gr1ea4bc",
			},
			"nm:component:gr707edd:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "40",
				"latency_count", "40",
				"latency_sum_ms", "400",
				"app_id", "1023",
				"component_id", "gr707edd",
				"service_alias", "gr707edd",
			},
		},
		sets: map[string]interface{}{
			scopeRegistryKey: []interface{}{
				"component:gr1ea4bc",
				"component:gr707edd",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListAppComponentSummaries(context.Background(), "1023", model.Window5m, 50)
	if err != nil {
		t.Fatalf("ListAppComponentSummaries() unexpected error: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("items length = %d; want summaries for both components", len(items))
	}
	countByComponent := map[string]int64{}
	for _, item := range items {
		countByComponent[item.ComponentID] = item.RequestCount
	}
	if countByComponent["gr1ea4bc"] != 30 || countByComponent["gr707edd"] != 40 {
		t.Fatalf("component counts = %#v; want gr1ea4bc=30 and gr707edd=40", countByComponent)
	}
}

func TestRedisStoreAppComponentSummariesUseIndexedComponentScopes(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:component:gr1ea4bc:route-group-buckets": {
				"nm:component:gr1ea4bc:5m:route-group:_api_ping:bucket:1710000005",
			},
			"nm:component:gr707edd:route-group-buckets": {
				"nm:component:gr707edd:5m:route-group:_api_ping:bucket:1710000005",
			},
			"nm:component:gr-other:route-group-buckets": {
				"nm:component:gr-other:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:component:gr1ea4bc:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "30",
				"latency_count", "30",
				"latency_sum_ms", "300",
				"app_id", "1023",
				"region_app_id", "region-app-a",
				"component_id", "gr1ea4bc",
				"service_alias", "gr1ea4bc",
				"component_name", "订单组件",
			},
			"nm:component:gr707edd:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "40",
				"latency_count", "40",
				"latency_sum_ms", "400",
				"app_id", "1023",
				"region_app_id", "region-app-a",
				"component_id", "gr707edd",
				"service_alias", "gr707edd",
			},
			"nm:component:gr-other:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "999",
				"latency_count", "999",
				"latency_sum_ms", "999",
				"app_id", "other-app",
				"component_id", "gr-other",
				"service_alias", "gr-other",
			},
		},
		sets: map[string]interface{}{
			appAliasesKey("1023"):            []interface{}{"region-app-a"},
			appComponentsKey("1023"):         []interface{}{"gr1ea4bc"},
			appComponentsKey("region-app-a"): []interface{}{"gr707edd"},
			scopeRegistryKey: []interface{}{
				"component:gr1ea4bc",
				"component:gr707edd",
				"component:gr-other",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListAppComponentSummaries(context.Background(), "1023", model.Window5m, 50)
	if err != nil {
		t.Fatalf("ListAppComponentSummaries() unexpected error: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("items length = %d; want indexed components only", len(items))
	}
	for _, call := range client.calls {
		if len(call) > 1 && call[0] == "ZRANGEBYSCORE" && call[1] == "nm:component:gr-other:route-group-buckets" {
			t.Fatalf("indexed component summary scanned unrelated component: %#v", client.calls)
		}
	}
	if items[1].Name != "订单组件" || items[1].ComponentName != "订单组件" {
		t.Fatalf("component display name = %#v; want component_name preferred", items[1])
	}
}

func TestRedisStoreAppComponentSummariesRejectsComponentWithConflictingRegionAppID(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:component:gra4e8f8:route-group-buckets": {
				"nm:component:gra4e8f8:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:component:gra4e8f8:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "1923",
				"latency_count", "1923",
				"latency_sum_ms", "50842",
				"app_id", "3",
				"region_app_id", "6cf2bf3464d74f3da0a612c5917b2957",
				"component_id", "gra4e8f8",
				"service_alias", "gra4e8f8",
			},
		},
		sets: map[string]interface{}{
			appComponentsKey("3"):                               []interface{}{"gra4e8f8"},
			appCanonicalKey("6cf2bf3464d74f3da0a612c5917b2957"): "4",
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListAppComponentSummaries(context.Background(), "3", model.Window5m, 50)
	if err != nil {
		t.Fatalf("ListAppComponentSummaries() unexpected error: %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("items = %#v; want component from app 4 filtered out of app 3 summary", items)
	}
}

func TestRedisStoreAppComponentSummariesFiltersMixedComponentBucketsByApp(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:component:grc7aee6:route-group-buckets": {
				"nm:component:grc7aee6:5m:route-group:_app4_only:bucket:1710000005",
				"nm:component:grc7aee6:5m:route-group:_app3_only:bucket:1710000006",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:component:grc7aee6:5m:route-group:_app4_only:bucket:1710000005": {
				"route_group", "/app4-only",
				"request_count", "5",
				"latency_count", "5",
				"latency_sum_ms", "50",
				"app_id", "4",
				"region_app_id", "region-app-4",
				"component_id", "grc7aee6",
				"service_alias", "grc7aee6",
			},
			"nm:component:grc7aee6:5m:route-group:_app3_only:bucket:1710000006": {
				"route_group", "/app3-only",
				"request_count", "100",
				"latency_count", "100",
				"latency_sum_ms", "1000",
				"app_id", "region-app-3",
				"region_app_id", "region-app-3",
				"component_id", "grc7aee6",
				"service_alias", "grc7aee6",
			},
		},
		sets: map[string]interface{}{
			appComponentsKey("4"):            []interface{}{"grc7aee6"},
			appCanonicalKey("region-app-3"):  "3",
			appCanonicalKey("region-app-4"):  "4",
			appAliasesKey("4"):               []interface{}{"region-app-4"},
			appComponentsKey("region-app-4"): []interface{}{"grc7aee6"},
			appComponentsKey("region-app-3"): []interface{}{"grc7aee6"},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListAppComponentSummaries(context.Background(), "4", model.Window5m, 50)
	if err != nil {
		t.Fatalf("ListAppComponentSummaries() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want only grc7aee6 for app 4", len(items))
	}
	if items[0].RequestCount != 5 {
		t.Fatalf("request count = %d; want only app 4 bucket counted", items[0].RequestCount)
	}
}

func TestRedisStoreAppScopesSkipsAliasOwnedByAnotherApp(t *testing.T) {
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			appAliasesKey("3"): []interface{}{
				"2333d579665f4d6ea0678338ea7adf9e",
				"dd0fef1bf3974c3987cb01696d0e834c",
			},
			appCanonicalKey("2333d579665f4d6ea0678338ea7adf9e"): "3",
			appCanonicalKey("dd0fef1bf3974c3987cb01696d0e834c"): "4",
		},
	}
	store := NewRedisStore(client)

	scopes, err := store.appScopes(context.Background(), "3")
	if err != nil {
		t.Fatalf("appScopes() unexpected error: %v", err)
	}
	got := map[string]bool{}
	for _, scope := range scopes {
		got[scope.ID] = true
	}
	if !got["3"] || !got["2333d579665f4d6ea0678338ea7adf9e"] {
		t.Fatalf("scopes = %#v; want app 3 and its own region app id", scopes)
	}
	if got["dd0fef1bf3974c3987cb01696d0e834c"] {
		t.Fatalf("scopes = %#v; must skip alias owned by app 4", scopes)
	}
}

func TestRedisStoreComponentSummaryReusesAggregationForSameWindow(t *testing.T) {
	componentScope := model.AggregateScope{Kind: model.ScopeComponent, ID: "gr1ea4bc"}
	bucketKey := "nm:component:gr1ea4bc:5m:route-group:_api_ping:bucket:1710000005"
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			appComponentsKey("1023"): []interface{}{"gr1ea4bc"},
		},
		zrangeByKey: map[string][]interface{}{
			routeGroupBucketIndexKey(componentScope): {bucketKey},
		},
		hashByKey: map[string][]interface{}{
			bucketKey: {
				"route_group", "/api/ping",
				"request_count", "10",
				"latency_count", "10",
				"latency_sum_ms", "100",
				"app_id", "1023",
				"component_id", "gr1ea4bc",
			},
		},
	}
	store := NewRedisStore(client)
	endTime := time.Unix(1710000010, 0)

	for i := 0; i < 2; i++ {
		metrics, err := store.aggregateComponentMetricsForAppAt(context.Background(), "1023", model.Window5m, endTime)
		if err != nil {
			t.Fatalf("aggregateComponentMetricsForAppAt(%d) unexpected error: %v", i, err)
		}
		if got := metrics["gr1ea4bc"].RequestCount; got != 10 {
			t.Fatalf("request count = %v; want 10", got)
		}
	}
	var zrangeCalls int
	for _, call := range client.calls {
		if len(call) > 1 && call[0] == "ZRANGEBYSCORE" && call[1] == routeGroupBucketIndexKey(componentScope) {
			zrangeCalls++
		}
	}
	if zrangeCalls != 1 {
		t.Fatalf("component summary zrange calls = %d; want one cached aggregation, calls=%#v", zrangeCalls, client.calls)
	}
}

func TestRedisStoreListAppsReadsSnapshotForPlatformScope(t *testing.T) {
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			appTrafficSnapshotKey(model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, "throughput"): `[{"app_id":"app-a","name":"orders","request_count":10,"error_count":2,"avg_latency_ms":30,"throughput_per_second":0.03333333333333333}]`,
		},
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:route-group-buckets": {
				"nm:app:app-a:5m:route-group:_api_orders:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:app-a:5m:route-group:_api_orders:bucket:1710000005": {
				"route_group", "/api/orders/*",
				"request_count", "999",
				"app_id", "app-a",
			},
		},
	}
	store := NewRedisStore(client)

	items, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps() unexpected error: %v", err)
	}
	if len(items) != 1 || items[0].RequestCount != 10 {
		t.Fatalf("items = %#v; want snapshot result", items)
	}
	if countCommand(client.calls, "ZRANGEBYSCORE") != 0 {
		t.Fatalf("ListApps platform scope should read app traffic snapshot without scanning buckets, got %#v", client.calls)
	}
}

func TestRedisStoreListAppsAtReusesLiveAggregationForSameWindow(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "10",
				"latency_count", "10",
				"latency_sum_ms", "100",
				"app_id", "4",
			},
		},
	}
	store := NewRedisStore(client)
	endTime := time.Unix(1710000010, 0)

	for _, sortBy := range []string{"errors", "latency", "throughput"} {
		if _, err := store.ListAppsAt(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, endTime, 10, sortBy); err != nil {
			t.Fatalf("ListAppsAt(%s) unexpected error: %v", sortBy, err)
		}
	}
	var zrangeCalls int
	for _, call := range client.calls {
		if len(call) > 1 && call[0] == "ZRANGEBYSCORE" && call[1] == "nm:platform:route-group-buckets" {
			zrangeCalls++
		}
	}
	if zrangeCalls != 1 {
		t.Fatalf("platform aggregation zrange calls = %d; want cache to reuse one live aggregation, calls=%#v", zrangeCalls, client.calls)
	}
}

func TestRedisStoreRegisteredAppAggregationSkipsUnresolvedRegionAppScopes(t *testing.T) {
	unresolvedRegionAppID := "efaf1d9558214490b87d6fe43196725b"
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			scopeRegistryKey: []interface{}{"app:" + unresolvedRegionAppID},
		},
	}
	store := NewRedisStore(client)

	metrics, routes, err := store.aggregateAppMetricsFromRegisteredAppScopesAt(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, time.Unix(1710000010, 0))
	if err != nil {
		t.Fatalf("aggregateAppMetricsFromRegisteredAppScopesAt() unexpected error: %v", err)
	}
	if len(metrics) != 0 || len(routes) != 0 {
		t.Fatalf("metrics = %#v routes = %#v; want unresolved region app scope skipped", metrics, routes)
	}
	for _, call := range client.calls {
		if len(call) > 1 && call[0] == "ZRANGEBYSCORE" && strings.Contains(call[1], unresolvedRegionAppID) {
			t.Fatalf("calls = %#v; unresolved region app scope should not be scanned", client.calls)
		}
	}
}

func TestRedisStoreListsAppsFromHotBuckets(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"app:app-a", "app:unknown_app"},
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:route-group-buckets": []interface{}{
				"nm:app:app-a:5m:route-group:_api_orders:bucket:1710000005",
				"nm:app:app-a:5m:route-group:_api_pay:bucket:1710000005",
			},
			"nm:app:unknown_app:route-group-buckets": []interface{}{
				"nm:app:unknown_app:5m:route-group:_api_unmapped:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:app-a:5m:route-group:_api_orders:bucket:1710000005": {
				"route_group", "/api/orders/*",
				"request_count", "6",
				"error_count", "2",
				"latency_count", "6",
				"latency_sum_ms", "180",
				"team_id", "team-a",
				"app_id", "app-a",
				"region_app_id", "region-app-a",
				"app_name", "订单系统",
				"team_name", "team-a",
				"team_alias", "研发团队",
				"region_name", "cn-east",
				"component_id", "svc-a",
			},
			"nm:app:app-a:5m:route-group:_api_pay:bucket:1710000005": {
				"route_group", "/api/pay/*",
				"request_count", "4",
				"error_count", "3",
				"latency_count", "4",
				"latency_sum_ms", "320",
				"team_id", "team-a",
				"app_id", "app-a",
				"region_app_id", "region-app-a",
				"app_name", "订单系统",
				"team_name", "team-a",
				"team_alias", "研发团队",
				"region_name", "cn-east",
				"component_id", "svc-a",
			},
			"nm:app:unknown_app:5m:route-group:_api_unmapped:bucket:1710000005": {
				"route_group", "/api/unmapped/*",
				"request_count", "100",
				"error_count", "50",
				"latency_count", "100",
				"latency_sum_ms", "10000",
				"team_id", "unknown_team",
				"app_id", "unknown_app",
				"component_id", "unknown_component",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].AppID != "app-a" || items[0].TeamID != "team-a" {
		t.Fatalf("app identity = %#v; want app-a/team-a", items[0])
	}
	if items[0].RegionAppID != "region-app-a" || items[0].AppName != "订单系统" {
		t.Fatalf("app display identity = %#v; want region-app-a and app name", items[0])
	}
	if items[0].TeamName != "team-a" || items[0].TeamAlias != "研发团队" || items[0].RegionName != "cn-east" {
		t.Fatalf("team display identity = %#v; want team and region display metadata", items[0])
	}
	if items[0].RequestCount != 10 {
		t.Fatalf("request count = %d; want 10", items[0].RequestCount)
	}
	if items[0].ErrorCount != 5 {
		t.Fatalf("error count = %d; want 5", items[0].ErrorCount)
	}
	if items[0].AvgLatencyMs != 50 {
		t.Fatalf("avg latency = %v; want 50", items[0].AvgLatencyMs)
	}
	if items[0].ThroughputPerSecond != float64(10)/model.Window5m.Duration().Seconds() {
		t.Fatalf("throughput = %v; want %v", items[0].ThroughputPerSecond, float64(10)/model.Window5m.Duration().Seconds())
	}
	if items[0].TopErrorRouteGroup != "/api/pay/*" || items[0].TopErrorRouteErrors != 3 {
		t.Fatalf("top error route = %q/%d; want /api/pay/*/3", items[0].TopErrorRouteGroup, items[0].TopErrorRouteErrors)
	}
	if items[0].TopLatencyRouteGroup != "/api/pay/*" || items[0].TopLatencyRouteAvgMs != 80 {
		t.Fatalf("top latency route = %q/%v; want /api/pay/*/80", items[0].TopLatencyRouteGroup, items[0].TopLatencyRouteAvgMs)
	}
}

func TestRedisStoreListAppsCanonicalizesRegionAppID(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"app:region-app-a"},
		zrangeByKey: map[string][]interface{}{
			"nm:app:region-app-a:route-group-buckets": []interface{}{
				"nm:app:region-app-a:5m:route-group:_api_pay:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:region-app-a:5m:route-group:_api_pay:bucket:1710000005": {
				"route_group", "/api/pay/*",
				"request_count", "7",
				"latency_count", "7",
				"latency_sum_ms", "140",
				"app_id", "region-app-a",
				"region_app_id", "region-app-a",
				"team_id", "team-ns",
			},
		},
		sets: map[string]interface{}{
			appCanonicalKey("region-app-a"): "1023",
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].AppID != "1023" || items[0].RegionAppID != "region-app-a" {
		t.Fatalf("app ids = %#v; want console app id with region app id retained", items[0])
	}
}

func TestRedisStoreListAppsSkipsUnresolvedRegionAppID(t *testing.T) {
	regionAppID := "efaf1d9558214490b87d6fe43196725b"
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_pay:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_pay:bucket:1710000005": {
				"route_group", "/api/pay/*",
				"request_count", "7",
				"latency_count", "7",
				"latency_sum_ms", "140",
				"app_id", regionAppID,
				"region_app_id", regionAppID,
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListAppsAt(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, time.Unix(1710000010, 0), 50, "throughput")
	if err != nil {
		t.Fatalf("ListAppsAt() unexpected error: %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("items = %#v; want unresolved region app id filtered", items)
	}
}

func TestRedisStoreListAppsFiltersUnresolvedRegionAppIDSnapshot(t *testing.T) {
	regionAppID := "efaf1d9558214490b87d6fe43196725b"
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			appTrafficSnapshotKey(model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, "throughput"): `[{"app_id":"` + regionAppID + `","region_app_id":"` + regionAppID + `","name":"` + regionAppID + `","request_count":10,"throughput_per_second":1}]`,
		},
	}
	store := NewRedisStore(client)

	items, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps() unexpected error: %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("items = %#v; want unresolved snapshot app id filtered", items)
	}
	if countCommand(client.calls, "ZRANGEBYSCORE") != 0 {
		t.Fatalf("unresolved snapshot should not trigger synchronous live aggregation: %#v", client.calls)
	}
}

func TestRedisStoreListAppsUsesPlatformRouteBucketsWithoutScanningAppScopes(t *testing.T) {
	client := &fakeRedisClient{
		members: []interface{}{"platform", "app:app-a", "app:app-b"},
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:route-group-buckets": []interface{}{
				"nm:app:app-a:5m:route-group:_api_same:bucket:1710000005",
				"nm:app:app-a:5m:route-group:_api_same:bucket:1709999100",
			},
			"nm:app:app-b:route-group-buckets": []interface{}{
				"nm:app:app-b:5m:route-group:_api_same:bucket:1710000005",
				"nm:app:app-b:5m:route-group:_api_same:bucket:1709999100",
			},
			"nm:platform:route-group-buckets": []interface{}{
				"nm:platform:5m:route-group:_api_a:bucket:1710000005",
				"nm:platform:5m:route-group:_api_b:bucket:1710000005",
				"nm:platform:5m:route-group:_api_b_old:bucket:1709999100",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_a:bucket:1710000005": {
				"route_group", "/api/a",
				"request_count", "10",
				"latency_count", "10",
				"latency_sum_ms", "100",
				"app_id", "app-a",
				"team_id", "team-a",
			},
			"nm:platform:5m:route-group:_api_b:bucket:1710000005": {
				"route_group", "/api/b",
				"request_count", "20",
				"latency_count", "20",
				"latency_sum_ms", "400",
				"app_id", "app-b",
				"team_id", "team-b",
			},
			"nm:platform:5m:route-group:_api_b_old:bucket:1709999100": {
				"route_group", "/api/b-old",
				"request_count", "20",
				"latency_count", "20",
				"latency_sum_ms", "400",
				"app_id", "app-b",
				"team_id", "team-b",
			},
			"nm:app:app-a:5m:route-group:_api_same:bucket:1710000005": {
				"route_group", "/api/same",
				"request_count", "999",
				"latency_count", "10",
				"latency_sum_ms", "100",
				"app_id", "app-a",
				"team_id", "team-a",
			},
			"nm:app:app-b:5m:route-group:_api_same:bucket:1710000005": {
				"route_group", "/api/same",
				"request_count", "20",
				"latency_count", "20",
				"latency_sum_ms", "400",
				"app_id", "app-b",
				"team_id", "team-b",
			},
			"nm:app:app-a:5m:route-group:_api_same:bucket:1709999100": {
				"route_group", "/api/same",
				"request_count", "20",
				"latency_count", "20",
				"latency_sum_ms", "200",
				"app_id", "app-a",
				"team_id", "team-a",
			},
			"nm:app:app-b:5m:route-group:_api_same:bucket:1709999100": {
				"route_group", "/api/same",
				"request_count", "20",
				"latency_count", "20",
				"latency_sum_ms", "400",
				"app_id", "app-b",
				"team_id", "team-b",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items5m, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps(5m) unexpected error: %v", err)
	}
	if len(items5m) != 2 {
		t.Fatalf("5m items length = %d; want 2", len(items5m))
	}
	if items5m[0].AppID != "app-b" || items5m[0].RequestCount != 20 {
		t.Fatalf("5m top item = %#v; want app-b with 20 requests from platform scope", items5m[0])
	}
	items30m, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window30m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps(30m) unexpected error: %v", err)
	}
	if len(items30m) != 2 {
		t.Fatalf("30m items length = %d; want 2", len(items30m))
	}
	if items30m[0].AppID != "app-b" || items30m[0].RequestCount != 40 {
		t.Fatalf("30m top item = %#v; want app-b with current and older raw buckets from selected window", items30m[0])
	}
	if countCommand(client.calls, "SMEMBERS") != 0 {
		t.Fatalf("ListApps platform scope should not scan registered app scopes, calls=%#v", client.calls)
	}
}

func TestRedisStoreListAppsRequestRankingUsesOnlySelectedWindowBuckets(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_old:bucket:1709999400",
				"nm:platform:5m:route-group:_api_current:bucket:1710000000",
				"nm:platform:5m:route-group:_api_future:bucket:1710000360",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_old:bucket:1709999400": {
				"route_group", "/api/old",
				"request_count", "1000",
				"latency_count", "1000",
				"latency_sum_ms", "1000",
				"app_id", "app-a",
			},
			"nm:platform:5m:route-group:_api_current:bucket:1710000000": {
				"route_group", "/api/current",
				"request_count", "200",
				"latency_count", "200",
				"latency_sum_ms", "2000",
				"app_id", "app-a",
			},
			"nm:platform:5m:route-group:_api_future:bucket:1710000360": {
				"route_group", "/api/future",
				"request_count", "5000",
				"latency_count", "5000",
				"latency_sum_ms", "5000",
				"app_id", "app-a",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].RequestCount != 200 {
		t.Fatalf("request ranking count = %d; want only requests inside the selected 5m window", items[0].RequestCount)
	}
	if items[0].TopErrorRouteGroup == "/api/old" || items[0].TopLatencyRouteGroup == "/api/future" {
		t.Fatalf("top routes = %#v; want out-of-window buckets excluded", items[0])
	}
}

func TestRedisStoreListAppsAtUsesExplicitWindowEndTime(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_inside:bucket:1710000000",
				"nm:platform:5m:route-group:_api_after_end:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_inside:bucket:1710000000": {
				"route_group", "/api/inside",
				"request_count", "70",
				"latency_count", "70",
				"latency_sum_ms", "700",
				"app_id", "app-a",
			},
			"nm:platform:5m:route-group:_api_after_end:bucket:1710000005": {
				"route_group", "/api/after-end",
				"request_count", "900",
				"latency_count", "900",
				"latency_sum_ms", "9000",
				"app_id", "app-a",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListAppsAt(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, time.Unix(1710000000, 0), 50, "throughput")
	if err != nil {
		t.Fatalf("ListAppsAt() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].RequestCount != 70 {
		t.Fatalf("request count = %d; want only buckets up to explicit end_time", items[0].RequestCount)
	}
	if items[0].TopLatencyRouteGroup == "/api/after-end" {
		t.Fatalf("top routes = %#v; want buckets after explicit end_time excluded", items[0])
	}
}

func TestRedisStoreListAppsDeduplicatesCanonicalAliasBuckets(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "50",
				"latency_count", "50",
				"latency_sum_ms", "500",
				"app_id", "1023",
				"region_app_id", "region-app-a",
				"team_id", "team-a",
			},
		},
		sets: map[string]interface{}{
			appAliasesKey("1023"):           []interface{}{"region-app-a"},
			appCanonicalKey("region-app-a"): "1023",
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].AppID != "1023" || items[0].RequestCount != 50 {
		t.Fatalf("item = %#v; want canonical app counted once", items[0])
	}
}

func TestRedisStoreListAppsBatchesCanonicalLookupsWithinAggregation(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_ping:bucket:1710000001",
				"nm:platform:5m:route-group:_api_ping:bucket:1710000002",
				"nm:platform:5m:route-group:_api_ping:bucket:1710000003",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_ping:bucket:1710000001": {
				"route_group", "/api/ping",
				"request_count", "1",
				"latency_count", "1",
				"latency_sum_ms", "10",
				"app_id", "region-app-a",
			},
			"nm:platform:5m:route-group:_api_ping:bucket:1710000002": {
				"route_group", "/api/ping",
				"request_count", "2",
				"latency_count", "2",
				"latency_sum_ms", "20",
				"app_id", "region-app-a",
			},
			"nm:platform:5m:route-group:_api_ping:bucket:1710000003": {
				"route_group", "/api/ping",
				"request_count", "3",
				"latency_count", "3",
				"latency_sum_ms", "30",
				"app_id", "region-app-a",
			},
		},
		sets: map[string]interface{}{
			appCanonicalKey("region-app-a"): "1023",
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListApps(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, 50, "throughput")
	if err != nil {
		t.Fatalf("ListApps() unexpected error: %v", err)
	}
	if len(items) != 1 || items[0].AppID != "1023" || items[0].RequestCount != 6 {
		t.Fatalf("items = %#v; want canonical app with aggregated request count", items)
	}
	var canonicalGets int
	var canonicalMGETs int
	for _, call := range client.calls {
		if len(call) == 2 && call[0] == "GET" && call[1] == appCanonicalKey("region-app-a") {
			canonicalGets++
		}
		if len(call) >= 2 && call[0] == "MGET" {
			canonicalMGETs++
		}
	}
	if canonicalGets != 0 || canonicalMGETs != 1 {
		t.Fatalf("canonical GET count = %d, MGET count = %d; want 0 GET and 1 MGET", canonicalGets, canonicalMGETs)
	}
}

func TestRedisStoreListAppsReusesCurrentWindowAggregationAcrossNearbyEndTimes(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {
				"nm:platform:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:platform:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "1",
				"latency_count", "1",
				"latency_sum_ms", "10",
				"app_id", "1023",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710000012, 0) }

	for _, endTime := range []time.Time{time.Unix(1710000005, 0), time.Unix(1710000010, 0)} {
		if _, err := store.ListAppsAt(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, endTime, 50, "throughput"); err != nil {
			t.Fatalf("ListAppsAt() unexpected error: %v", err)
		}
	}

	var zrangeCalls int
	for _, call := range client.calls {
		if len(call) >= 2 && call[0] == "ZRANGEBYSCORE" && call[1] == "nm:platform:route-group-buckets" {
			zrangeCalls++
		}
	}
	if zrangeCalls != 1 {
		t.Fatalf("platform aggregation ZRANGEBYSCORE calls = %d; want 1 cached aggregation", zrangeCalls)
	}
}

func TestRedisStoreListAppsKeepsHistoricalEndTimesExact(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:platform:route-group-buckets": {},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time { return time.Unix(1710010000, 0) }

	for _, endTime := range []time.Time{time.Unix(1710000005, 0), time.Unix(1710000010, 0)} {
		if _, err := store.ListAppsAt(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, endTime, 50, "throughput"); err != nil {
			t.Fatalf("ListAppsAt() unexpected error: %v", err)
		}
	}

	var zrangeCalls int
	for _, call := range client.calls {
		if len(call) >= 2 && call[0] == "ZRANGEBYSCORE" && call[1] == "nm:platform:route-group-buckets" {
			zrangeCalls++
		}
	}
	if zrangeCalls != 2 {
		t.Fatalf("historical aggregation ZRANGEBYSCORE calls = %d; want exact, uncached end times", zrangeCalls)
	}
}

func TestRedisStoreListRouteGroupsForAppIncludesRegionAliasBuckets(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:1023:route-group-buckets": []interface{}{
				"nm:app:1023:5m:route-group:_api_pay:bucket:1710000005",
			},
			"nm:app:region-app-a:route-group-buckets": []interface{}{
				"nm:app:region-app-a:5m:route-group:_api_pay:bucket:1710000010",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:region-app-a:5m:route-group:_api_pay:bucket:1710000010": {
				"route_group", "/api/pay/*",
				"request_count", "5",
				"error_count", "2",
				"latency_count", "5",
				"latency_sum_ms", "250",
				"app_id", "region-app-a",
				"region_app_id", "region-app-a",
			},
			"nm:app:1023:5m:route-group:_api_pay:bucket:1710000005": {
				"route_group", "/api/pay/*",
				"request_count", "3",
				"latency_count", "3",
				"latency_sum_ms", "60",
				"app_id", "1023",
				"region_app_id", "region-app-a",
			},
		},
		sets: map[string]interface{}{
			appAliasesKey("1023"): []interface{}{"region-app-a"},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListRouteGroups(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "1023"}, model.Window5m, 50, "requests")
	if err != nil {
		t.Fatalf("ListRouteGroups() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].RequestCount != 8 || items[0].ErrorCount != 2 {
		t.Fatalf("item = %#v; want merged console and region app buckets", items[0])
	}
	if items[0].AvgLatencyMs != 38.75 {
		t.Fatalf("avg latency = %v; want 38.75", items[0].AvgLatencyMs)
	}
}

func TestRedisStoreListRouteGroupsForAppDeduplicatesCanonicalAliasBuckets(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:1023:route-group-buckets": {
				"nm:app:1023:5m:route-group:_api_ping:bucket:1710000005",
			},
			"nm:app:region-app-a:route-group-buckets": {
				"nm:app:region-app-a:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:1023:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "50",
				"latency_count", "50",
				"latency_sum_ms", "500",
				"app_id", "1023",
				"region_app_id", "region-app-a",
			},
			"nm:app:region-app-a:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "50",
				"latency_count", "50",
				"latency_sum_ms", "500",
				"app_id", "region-app-a",
				"region_app_id", "region-app-a",
			},
		},
		sets: map[string]interface{}{
			appAliasesKey("1023"):           []interface{}{"region-app-a"},
			appCanonicalKey("region-app-a"): "1023",
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListRouteGroups(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "1023"}, model.Window5m, 50, "requests")
	if err != nil {
		t.Fatalf("ListRouteGroups() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].RequestCount != 50 {
		t.Fatalf("request count = %d; want canonical alias duplicate counted once", items[0].RequestCount)
	}
}

func TestRedisStoreListRouteGroupsForAppRequestRankingUsesOnlySelectedWindowBuckets(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:route-group-buckets": {
				"nm:app:app-a:5m:route-group:_api_old:bucket:1709999400",
				"nm:app:app-a:5m:route-group:_api_current:bucket:1710000000",
				"nm:app:app-a:5m:route-group:_api_future:bucket:1710000360",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:app-a:5m:route-group:_api_old:bucket:1709999400": {
				"route_group", "/api/old",
				"request_count", "1000",
				"latency_count", "1000",
				"latency_sum_ms", "1000",
				"app_id", "app-a",
			},
			"nm:app:app-a:5m:route-group:_api_current:bucket:1710000000": {
				"route_group", "/api/current",
				"request_count", "200",
				"latency_count", "200",
				"latency_sum_ms", "2000",
				"app_id", "app-a",
			},
			"nm:app:app-a:5m:route-group:_api_future:bucket:1710000360": {
				"route_group", "/api/future",
				"request_count", "5000",
				"latency_count", "5000",
				"latency_sum_ms", "5000",
				"app_id", "app-a",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	items, err := store.ListRouteGroups(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m, 50, "requests")
	if err != nil {
		t.Fatalf("ListRouteGroups() unexpected error: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("items length = %d; want 1", len(items))
	}
	if items[0].RouteGroup != "/api/current" || items[0].RequestCount != 200 {
		t.Fatalf("request ranking item = %#v; want only selected-window route", items[0])
	}
}

func TestRedisStoreListsRouteGroupBucketPoints(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:component:svc-a:route-group-buckets": {
				"nm:component:svc-a:5m:route-group:_api_ping:bucket:1710000005",
				"nm:component:svc-a:5m:route-group:_api_order:bucket:1710000005",
				"nm:component:svc-a:5m:route-group:_api_ping:bucket:1710000010",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:component:svc-a:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "2",
				"error_count", "1",
				"latency_count", "2",
				"latency_sum_ms", "40",
				"egress_bytes", "200",
			},
			"nm:component:svc-a:5m:route-group:_api_order:bucket:1710000005": {
				"route_group", "/api/order",
				"request_count", "3",
				"latency_count", "3",
				"latency_sum_ms", "90",
				"egress_bytes", "300",
			},
			"nm:component:svc-a:5m:route-group:_api_ping:bucket:1710000010": {
				"route_group", "/api/ping",
				"request_count", "4",
				"error_count", "2",
				"latency_count", "4",
				"latency_sum_ms", "200",
				"egress_bytes", "800",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000015, 0)
	}

	points, err := store.ListRouteGroupBucketPoints(context.Background(), model.AggregateScope{Kind: model.ScopeComponent, ID: "svc-a"}, model.Window5m)
	if err != nil {
		t.Fatalf("ListRouteGroupBucketPoints() unexpected error: %v", err)
	}
	if len(points) != 2 {
		t.Fatalf("points length = %d; want 2", len(points))
	}
	if points[0].Timestamp != 1710000005 || points[0].Metric.RequestCount != 5 || points[0].Metric.ErrorCount != 1 {
		t.Fatalf("first point = %#v", points[0])
	}
	if points[0].Metric.EgressBytes != 500 {
		t.Fatalf("first egress bytes = %d; want 500", points[0].Metric.EgressBytes)
	}
	if points[1].Timestamp != 1710000010 || points[1].Metric.RequestCount != 4 || points[1].Metric.ErrorCount != 2 {
		t.Fatalf("second point = %#v", points[1])
	}
	if points[1].Metric.EgressBytes != 800 {
		t.Fatalf("second egress bytes = %d; want 800", points[1].Metric.EgressBytes)
	}
}

func TestRedisStoreListRouteGroupBucketPointsForAppDeduplicatesCanonicalAliasScopes(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:1023:route-group-buckets": {
				"nm:app:1023:5m:route-group:_api_ping:bucket:1710000005",
			},
			"nm:app:region-app-a:route-group-buckets": {
				"nm:app:region-app-a:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:1023:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "50",
				"latency_count", "50",
				"latency_sum_ms", "500",
				"app_id", "1023",
				"region_app_id", "region-app-a",
			},
			"nm:app:region-app-a:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "50",
				"latency_count", "50",
				"latency_sum_ms", "500",
				"app_id", "region-app-a",
				"region_app_id", "region-app-a",
			},
		},
		sets: map[string]interface{}{
			appAliasesKey("1023"):           []interface{}{"region-app-a"},
			appCanonicalKey("region-app-a"): "1023",
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	points, err := store.ListRouteGroupBucketPoints(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "1023"}, model.Window5m)
	if err != nil {
		t.Fatalf("ListRouteGroupBucketPoints() unexpected error: %v", err)
	}
	if len(points) != 1 {
		t.Fatalf("points length = %d; want 1", len(points))
	}
	if points[0].Metric.RequestCount != 50 {
		t.Fatalf("request count = %d; want canonical alias duplicate counted once", points[0].Metric.RequestCount)
	}
}

func TestRedisStoreListRouteGroupBucketPointsReadsRawBucketsForEveryWindow(t *testing.T) {
	client := &fakeRedisClient{
		zrangeByKey: map[string][]interface{}{
			"nm:app:app-a:route-group-buckets": {
				"nm:app:app-a:5m:route-group:_api_ping:bucket:1710000005",
			},
		},
		hashByKey: map[string][]interface{}{
			"nm:app:app-a:5m:route-group:_api_ping:bucket:1710000005": {
				"route_group", "/api/ping",
				"request_count", "70",
				"latency_count", "70",
				"latency_sum_ms", "700",
				"app_id", "app-a",
			},
		},
	}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000010, 0)
	}

	points5m, err := store.ListRouteGroupBucketPoints(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window5m)
	if err != nil {
		t.Fatalf("ListRouteGroupBucketPoints(5m) unexpected error: %v", err)
	}
	points10m, err := store.ListRouteGroupBucketPoints(context.Background(), model.AggregateScope{Kind: model.ScopeApp, ID: "app-a"}, model.Window10m)
	if err != nil {
		t.Fatalf("ListRouteGroupBucketPoints(10m) unexpected error: %v", err)
	}
	if len(points5m) != 1 || len(points10m) != 1 {
		t.Fatalf("points length 5m=%d 10m=%d; want both windows to read the same raw bucket", len(points5m), len(points10m))
	}
	if points5m[0].Timestamp != points10m[0].Timestamp || points5m[0].Metric.RequestCount != points10m[0].Metric.RequestCount {
		t.Fatalf("points differ: 5m=%#v 10m=%#v; want same raw bucket value", points5m[0], points10m[0])
	}
	for _, call := range client.calls {
		if call[0] == "KEYS" {
			t.Fatalf("ListRouteGroupBucketPoints used KEYS: %#v", client.calls)
		}
	}
}

func TestRedisStoreReturnsRouteGroupSnapshotMeta(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)
	store.now = func() time.Time {
		return time.Unix(1710000012, 0)
	}

	if err := store.saveSnapshot(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, "errors", nil); err != nil {
		t.Fatalf("saveSnapshot() unexpected error: %v", err)
	}
	meta, err := store.GetRouteGroupSnapshotMeta(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, "errors")
	if err != nil {
		t.Fatalf("GetRouteGroupSnapshotMeta() unexpected error: %v", err)
	}
	if meta.Window != model.Window5m {
		t.Fatalf("window = %q; want 5m", meta.Window)
	}
	if meta.FreshnessSeconds != 0 || meta.Stale {
		t.Fatalf("fresh meta = %#v; want freshness 0 and stale false", meta)
	}

	store.now = func() time.Time {
		return time.Unix(1710000045, 0)
	}
	meta, err = store.GetRouteGroupSnapshotMeta(context.Background(), model.AggregateScope{Kind: model.ScopePlatform}, model.Window5m, "errors")
	if err != nil {
		t.Fatalf("GetRouteGroupSnapshotMeta() unexpected error: %v", err)
	}
	if meta.FreshnessSeconds != 33 || !meta.Stale {
		t.Fatalf("stale meta = %#v; want freshness 33 and stale true", meta)
	}
}

func TestRedisStoreSavesAndLoadsSLAConfig(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)

	err := store.SaveSLAConfig(context.Background(), model.SLAConfig{AppID: "app-a", Enabled: true, URL: "https://example.com/healthz", Target: 0.995})
	if err != nil {
		t.Fatalf("SaveSLAConfig() unexpected error: %v", err)
	}

	config, err := store.GetSLAConfig(context.Background(), "app-a", 0.999)
	if err != nil {
		t.Fatalf("GetSLAConfig() unexpected error: %v", err)
	}
	if config.Target != 0.995 {
		t.Fatalf("target = %v; want 0.995", config.Target)
	}
	if !config.Enabled || config.URL != "https://example.com/healthz" {
		t.Fatalf("health config = %#v; want enabled URL", config)
	}
	if config.IntervalSeconds != 10 || config.TimeoutSeconds != 3 || config.SuccessStatusMin != 200 || config.SuccessStatusMax != 399 {
		t.Fatalf("fixed health defaults = %#v", config)
	}
}

func TestRedisStoreSavesAndLoadsGatewayDomainSLAConfig(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)

	err := store.SaveSLAConfig(context.Background(), model.SLAConfig{
		AppID:   "app-a",
		Enabled: true,
		URL:     "https://demo.example.com/",
		Domain:  "demo.example.com",
		Scheme:  "https",
		Source:  "gateway_domain",
	})
	if err != nil {
		t.Fatalf("SaveSLAConfig() unexpected error: %v", err)
	}

	config, err := store.GetSLAConfig(context.Background(), "app-a", 0.99)
	if err != nil {
		t.Fatalf("GetSLAConfig() unexpected error: %v", err)
	}
	if config.Domain != "demo.example.com" || config.Scheme != "https" || config.Source != "gateway_domain" {
		t.Fatalf("gateway domain config = %#v", config)
	}
	if config.URL != "https://demo.example.com/" {
		t.Fatalf("url = %q; want generated gateway URL", config.URL)
	}
}

func TestRedisStoreReturnsDefaultSLAConfigWhenMissing(t *testing.T) {
	store := NewRedisStore(&fakeRedisClient{})

	config, err := store.GetSLAConfig(context.Background(), "app-a", 0.999)
	if err != nil {
		t.Fatalf("GetSLAConfig() unexpected error: %v", err)
	}
	if config.Target != 0.999 {
		t.Fatalf("target = %v; want default 0.999", config.Target)
	}
	if config.Enabled || config.URL != "" {
		t.Fatalf("default health config = %#v; want disabled empty URL", config)
	}
	if config.IntervalSeconds != 10 || config.TimeoutSeconds != 3 {
		t.Fatalf("default timing = %#v; want fixed health defaults", config)
	}
}

func TestRedisStoreSavesRouteGroupRules(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)
	rules := []model.RouteGroupRule{
		{Prefix: "/api/orders/", Group: "/api/orders/*"},
	}

	if err := store.SaveRouteGroupRules(context.Background(), "app-a", rules); err != nil {
		t.Fatalf("SaveRouteGroupRules() unexpected error: %v", err)
	}
	got, err := store.GetRouteGroupRules(context.Background(), "app-a")
	if err != nil {
		t.Fatalf("GetRouteGroupRules() unexpected error: %v", err)
	}
	if len(got) != 1 || got[0].Group != "/api/orders/*" {
		t.Fatalf("rules = %#v", got)
	}
}

func TestRedisStoreIndexesPrometheusRoutesByApp(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)

	if err := store.SaveRouteMapping(context.Background(), model.RouteMapping{
		RouteID:         "route-a",
		AppID:           "app-a",
		PrometheusRoute: "prom-route-a",
	}, time.Minute); err != nil {
		t.Fatalf("SaveRouteMapping() unexpected error: %v", err)
	}

	routes, err := store.GetAppPrometheusRoutes(context.Background(), "app-a")
	if err != nil {
		t.Fatalf("GetAppPrometheusRoutes() unexpected error: %v", err)
	}
	if len(routes) != 1 || routes[0] != "prom-route-a" {
		t.Fatalf("routes = %#v", routes)
	}
}

func TestRedisStoreIndexesRegionAppAliasByConsoleApp(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)

	err := store.SaveRouteMapping(context.Background(), model.RouteMapping{
		RouteID:         "route-a",
		AppID:           "1023",
		RegionAppID:     "region-app-a",
		PrometheusRoute: "prom-route-a",
	}, 0)
	if err != nil {
		t.Fatalf("SaveRouteMapping() unexpected error: %v", err)
	}
	aliases, err := store.appScopes(context.Background(), "1023")
	if err != nil {
		t.Fatalf("appScopes() unexpected error: %v", err)
	}
	if len(aliases) != 2 || aliases[0].ID != "1023" || aliases[1].ID != "region-app-a" {
		t.Fatalf("app scopes = %#v; want console and region app ids", aliases)
	}
	canonical, err := store.appScopes(context.Background(), "region-app-a")
	if err != nil {
		t.Fatalf("appScopes(region) unexpected error: %v", err)
	}
	if len(canonical) < 2 || canonical[0].ID != "region-app-a" || canonical[1].ID != "1023" {
		t.Fatalf("canonical app scopes = %#v; want region and console app ids", canonical)
	}
}

func TestRedisStoreReplacesAppPrometheusRoutes(t *testing.T) {
	client := &fakeRedisClient{
		sets: map[string]interface{}{
			"nm:app:app-a:prometheus-routes": []interface{}{"old-route"},
		},
	}
	store := NewRedisStore(client)

	err := store.ReplaceAppPrometheusRoutes(context.Background(), "app-a", []string{"route-a", "route-b"})
	if err != nil {
		t.Fatalf("ReplaceAppPrometheusRoutes() unexpected error: %v", err)
	}

	routes, err := store.GetAppPrometheusRoutes(context.Background(), "app-a")
	if err != nil {
		t.Fatalf("GetAppPrometheusRoutes() unexpected error: %v", err)
	}
	if len(routes) != 2 || routes[0] != "route-a" || routes[1] != "route-b" {
		t.Fatalf("routes = %#v; want route-a and route-b", routes)
	}
	platformRoutes, err := store.GetPlatformPrometheusRoutes(context.Background())
	if err != nil {
		t.Fatalf("GetPlatformPrometheusRoutes() unexpected error: %v", err)
	}
	if len(platformRoutes) != 2 || platformRoutes[0] != "route-a" || platformRoutes[1] != "route-b" {
		t.Fatalf("platform routes = %#v; want route-a and route-b", platformRoutes)
	}
}

func TestRedisStoreSaveRouteMappingIndexesPlatformPrometheusRoute(t *testing.T) {
	client := &fakeRedisClient{}
	store := NewRedisStore(client)

	err := store.SaveRouteMapping(context.Background(), model.RouteMapping{
		RouteID:         "route-id",
		AppID:           "app-a",
		PrometheusRoute: "route-a",
	}, time.Minute)
	if err != nil {
		t.Fatalf("SaveRouteMapping() unexpected error: %v", err)
	}
	routes, err := store.GetPlatformPrometheusRoutes(context.Background())
	if err != nil {
		t.Fatalf("GetPlatformPrometheusRoutes() unexpected error: %v", err)
	}
	if len(routes) != 1 || routes[0] != "route-a" {
		t.Fatalf("platform routes = %#v; want route-a", routes)
	}
}

func BenchmarkRedisStoreAggregateAppMetricsFromBucketMetrics(b *testing.B) {
	const bucketCount = 2500
	bucketMetrics := make([]routeGroupBucketMetric, 0, bucketCount)
	for index := 0; index < bucketCount; index++ {
		appID := strconv.Itoa(index%20 + 1)
		bucketMetrics = append(bucketMetrics, routeGroupBucketMetric{
			timestamp: int64(1710000000 + index%300),
			metric: model.RouteGroupMetric{
				RouteGroup:   "/api/route/" + strconv.Itoa(index%125),
				AppID:        appID,
				RequestCount: 1,
				LatencyCount: 1,
				LatencySumMs: 10,
			},
		})
	}
	store := NewRedisStore(&fakeRedisClient{})
	b.ReportAllocs()
	b.ResetTimer()
	for index := 0; index < b.N; index++ {
		if _, _, err := store.aggregateAppMetricsFromBucketMetrics(context.Background(), bucketMetrics); err != nil {
			b.Fatalf("aggregateAppMetricsFromBucketMetrics() unexpected error: %v", err)
		}
	}
}
