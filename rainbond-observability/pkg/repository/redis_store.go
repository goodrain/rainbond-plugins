package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/goodrain/rainbond-plugin-template/pkg/model"
	"github.com/sirupsen/logrus"
)

const bucketTTLSeconds = 35 * 60
const snapshotTTLSeconds = 10 * 60
const slaHealthTTLSeconds = 31 * 24 * 60 * 60
const redisBatchHGETALLLimit = 512
const routeGroupIndexPruneBatchSize = 1000
const currentWindowSnapshotTolerance = 15 * time.Second
const routeGroupSnapshotFreshnessLimitSeconds = 5
const appTrafficAggregationSlowThreshold = 500 * time.Millisecond
const appTrafficAggregationCacheTTL = 20 * time.Second
const appTrafficAggregationCacheBucket = 15 * time.Second
const canonicalAppCacheTTL = time.Minute
const componentSummaryAggregationSlowThreshold = 500 * time.Millisecond
const scopeRegistryKey = "nm:route-group:scopes"
const activeScopeRegistryKey = "nm:route-group:scopes:last-seen"
const addRouteGroupBucketScript = `
local bucketKey = KEYS[1]
local indexKey = KEYS[2]
local bucketUnix = ARGV[1]
local ttl = ARGV[2]
local cutoff = ARGV[3]
local pruneBatchSize = tonumber(ARGV[4])
local numericCount = tonumber(ARGV[5])
local offset = 6

local staleMembers = redis.call("ZRANGEBYSCORE", indexKey, "-inf", cutoff, "LIMIT", 0, pruneBatchSize)
if #staleMembers > 0 then
    redis.call("ZREM", indexKey, unpack(staleMembers))
end
redis.call("ZADD", indexKey, bucketUnix, bucketKey)
redis.call("EXPIRE", indexKey, ttl)

for i = 1, numericCount do
	local field = ARGV[offset]
	local value = ARGV[offset + 1]
	if value ~= "0" then
		redis.call("HINCRBYFLOAT", bucketKey, field, value)
	end
	offset = offset + 2
end

if offset <= #ARGV then
	redis.call("HSET", bucketKey, unpack(ARGV, offset))
end
redis.call("EXPIRE", bucketKey, ttl)
return 1
`

type CommandClient interface {
	Do(ctx context.Context, args ...string) (interface{}, error)
}

type BatchCommandClient interface {
	DoBatch(ctx context.Context, commands ...[]string) ([]interface{}, error)
}

type RedisStore struct {
	client CommandClient
	now    func() time.Time
	logger *logrus.Logger

	aggregateMu          sync.Mutex
	appAggregateCache    map[string]appAggregateCacheEntry
	appAggregateInflight map[string]*appAggregateCall
	componentCache       map[string]componentAggregateCacheEntry
	componentInflight    map[string]*componentAggregateCall
	canonicalCache       map[string]canonicalAppCacheEntry
}

type routeGroupBucketMetric struct {
	timestamp int64
	metric    model.RouteGroupMetric
}

type appTrafficAggregationDiagnostic struct {
	scope            model.AggregateScope
	window           model.Window
	endTime          time.Time
	minBucket        int64
	maxBucket        int64
	rawKeyCount      int
	filteredKeyCount int
	appCount         int
	routeCount       int
	zrangeElapsed    time.Duration
	hgetallElapsed   time.Duration
	canonicalCalls   int
	canonicalElapsed time.Duration
	aggregateElapsed time.Duration
	unresolvedAppIDs map[string]struct{}
}

type appAggregateCacheEntry struct {
	expiresAt    time.Time
	metrics      map[string]model.RouteGroupMetric
	routeMetrics map[string]map[string]model.RouteGroupMetric
}

type appAggregateCall struct {
	wg           sync.WaitGroup
	metrics      map[string]model.RouteGroupMetric
	routeMetrics map[string]map[string]model.RouteGroupMetric
	err          error
}

type canonicalAppCacheEntry struct {
	canonical string
	expiresAt time.Time
}

type componentAggregateCacheEntry struct {
	expiresAt time.Time
	metrics   map[string]model.RouteGroupMetric
}

type componentAggregateCall struct {
	wg      sync.WaitGroup
	metrics map[string]model.RouteGroupMetric
	err     error
}

func nonEmptyFieldPairs(pairs [][2]string) []string {
	result := make([]string, 0, len(pairs)*2)
	for _, pair := range pairs {
		value := strings.TrimSpace(pair[1])
		if value == "" {
			continue
		}
		result = append(result, pair[0], value)
	}
	return result
}

func NewRedisStore(client CommandClient) *RedisStore {
	return &RedisStore{
		client: client,
		now:    time.Now,
	}
}

func (s *RedisStore) SetLogger(logger *logrus.Logger) {
	s.logger = logger
}

func (s *RedisStore) AddRouteGroupBucket(ctx context.Context, scope model.AggregateScope, window model.Window, bucketUnix int64, metric model.RouteGroupMetric) error {
	key := routeGroupBucketKey(scope, window, metric, bucketUnix)
	indexKey := routeGroupBucketIndexKey(scope)
	updates := []struct {
		field string
		value float64
	}{
		{"request_count", float64(metric.RequestCount)},
		{"error_count", float64(metric.ErrorCount)},
		{"upstream_error_count", float64(metric.UpstreamErrorCount)},
		{"latency_sum_ms", metric.LatencySumMs},
		{"latency_count", float64(metric.LatencyCount)},
		{"egress_bytes", float64(metric.EgressBytes)},
	}
	static := nonEmptyFieldPairs([][2]string{
		{"route_group", metric.RouteGroup},
		{"team_id", metric.TeamID},
		{"team_name", metric.TeamName},
		{"team_alias", metric.TeamAlias},
		{"app_id", metric.AppID},
		{"namespace", metric.Namespace},
		{"region_app_id", metric.RegionAppID},
		{"app_name", metric.AppName},
		{"region_name", metric.RegionName},
		{"component_id", metric.ComponentID},
		{"service_alias", metric.ServiceAlias},
		{"component_name", metric.ComponentName},
	})
	args := []string{
		"EVAL",
		addRouteGroupBucketScript,
		"2",
		key,
		indexKey,
		strconv.FormatInt(bucketUnix, 10),
		strconv.Itoa(bucketTTLSeconds),
		strconv.FormatInt(s.now().Unix()-bucketTTLSeconds, 10),
		strconv.Itoa(routeGroupIndexPruneBatchSize),
		strconv.Itoa(len(updates)),
	}
	for _, update := range updates {
		args = append(args, update.field, strconv.FormatFloat(update.value, 'f', -1, 64))
	}
	args = append(args, static...)
	commands := [][]string{
		{"SADD", scopeRegistryKey, scope.RedisPart()},
		{"ZADD", activeScopeRegistryKey, strconv.FormatInt(s.now().Unix(), 10), scope.RedisPart()},
		args,
	}
	commands = append(commands, appComponentIndexCommands(scope, metric)...)
	return s.runRedisCommands(ctx, commands)
}

func appComponentIndexCommands(scope model.AggregateScope, metric model.RouteGroupMetric) [][]string {
	if scope.Kind != model.ScopeComponent {
		return nil
	}
	componentID := firstNonEmpty(metric.ComponentID, scope.ID)
	if componentID == "" {
		return nil
	}
	seen := map[string]struct{}{}
	commands := make([][]string, 0, 4)
	for _, appID := range []string{metric.AppID, metric.RegionAppID} {
		appID = strings.TrimSpace(appID)
		if appID == "" {
			continue
		}
		if _, ok := seen[appID]; ok {
			continue
		}
		seen[appID] = struct{}{}
		commands = append(commands,
			[]string{"SADD", appComponentsKey(appID), componentID},
			[]string{"EXPIRE", appComponentsKey(appID), strconv.Itoa(bucketTTLSeconds)},
		)
	}
	return commands
}

func (s *RedisStore) runRedisCommands(ctx context.Context, commands [][]string) error {
	if len(commands) == 0 {
		return nil
	}
	if batch, ok := s.client.(BatchCommandClient); ok {
		_, err := batch.DoBatch(ctx, commands...)
		return err
	}
	for _, command := range commands {
		if _, err := s.client.Do(ctx, command...); err != nil {
			return err
		}
	}
	return nil
}

func (s *RedisStore) ListRouteGroups(ctx context.Context, scope model.AggregateScope, window model.Window, limit int, sortBy string) ([]model.RouteGroupItem, error) {
	if limit <= 0 {
		limit = 50
	}
	if items, ok, err := s.readFreshRouteGroupSnapshot(ctx, scope, window, sortBy, limit); err != nil {
		return nil, err
	} else if ok {
		return items, nil
	}
	if scope.Kind == model.ScopeApp {
		return s.aggregateRouteGroupsForAppAt(ctx, scope.ID, window, s.now(), limit, sortBy)
	}
	return s.aggregateRouteGroupsAt(ctx, scope, window, s.now(), limit, sortBy)
}

func (s *RedisStore) ListRouteGroupsAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time, limit int, sortBy string) ([]model.RouteGroupItem, error) {
	if limit <= 0 {
		limit = 50
	}
	if s.isCurrentWindowEnd(endTime) {
		if items, ok, err := s.readFreshRouteGroupSnapshot(ctx, scope, window, sortBy, limit); err != nil {
			return nil, err
		} else if ok {
			return items, nil
		}
	}
	if scope.Kind == model.ScopeApp {
		return s.aggregateRouteGroupsForAppAt(ctx, scope.ID, window, endTime, limit, sortBy)
	}
	return s.aggregateRouteGroupsAt(ctx, scope, window, endTime, limit, sortBy)
}

func (s *RedisStore) ListAppComponentSummaries(ctx context.Context, appID string, window model.Window, limit int) ([]model.AppComponentSummary, error) {
	return s.ListAppComponentSummariesAt(ctx, appID, window, s.now(), limit)
}

func (s *RedisStore) ListAppComponentSummariesAt(ctx context.Context, appID string, window model.Window, endTime time.Time, limit int) ([]model.AppComponentSummary, error) {
	if limit <= 0 {
		limit = 50
	}
	metrics, err := s.aggregateComponentMetricsForAppAt(ctx, appID, window, endTime)
	if err != nil {
		return nil, err
	}
	items := make([]model.AppComponentSummary, 0, len(metrics))
	for componentID, metric := range metrics {
		name := firstNonEmpty(metric.ComponentName, metric.ServiceAlias, componentID)
		items = append(items, model.AppComponentSummary{
			ComponentID:   componentID,
			ServiceAlias:  metric.ServiceAlias,
			ComponentName: metric.ComponentName,
			Name:          name,
			RequestCount:  metric.RequestCount,
			ErrorCount:    metric.ErrorCount,
			ErrorRate:     metric.ErrorRate(),
			AvgLatencyMs:  metric.AvgLatencyMs(),
		})
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].RequestCount > items[j].RequestCount
	})
	if len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (s *RedisStore) ListApps(ctx context.Context, scope model.AggregateScope, window model.Window, limit int, sortBy string) ([]model.AppTrafficItem, error) {
	if limit <= 0 {
		limit = 50
	}
	if scope.Kind == model.ScopePlatform || scope.Kind == model.ScopeTeam {
		snapshotStarted := time.Now()
		if items, ok, err := s.readAppTrafficSnapshot(ctx, scope, window, sortBy); err != nil {
			return nil, err
		} else if ok {
			if len(items) > limit {
				items = items[:limit]
			}
			return items, nil
		} else {
			s.logAppTrafficSnapshotMiss(scope, window, sortBy, limit, false, time.Since(snapshotStarted))
		}
	}
	metrics, routeMetrics, err := s.aggregateAppMetricsAt(ctx, scope, window, s.now())
	if err != nil {
		return nil, err
	}
	return appTrafficItemsFromMetrics(metrics, routeMetrics, window, limit, sortBy), nil
}

func (s *RedisStore) ListAppsAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time, limit int, sortBy string) ([]model.AppTrafficItem, error) {
	if limit <= 0 {
		limit = 50
	}
	if (scope.Kind == model.ScopePlatform || scope.Kind == model.ScopeTeam) && s.isCurrentWindowEnd(endTime) {
		snapshotStarted := time.Now()
		if items, ok, err := s.readAppTrafficSnapshot(ctx, scope, window, sortBy); err != nil {
			return nil, err
		} else if ok {
			if len(items) > limit {
				items = items[:limit]
			}
			return items, nil
		} else {
			s.logAppTrafficSnapshotMiss(scope, window, sortBy, limit, true, time.Since(snapshotStarted))
		}
	}
	metrics, routeMetrics, err := s.aggregateAppMetricsAt(ctx, scope, window, endTime)
	if err != nil {
		return nil, err
	}
	return appTrafficItemsFromMetrics(metrics, routeMetrics, window, limit, sortBy), nil
}

func (s *RedisStore) readFreshRouteGroupSnapshot(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string, limit int) ([]model.RouteGroupItem, bool, error) {
	items, ok, err := s.readRouteGroupSnapshot(ctx, scope, window, sortBy, limit)
	if err != nil || !ok || len(items) == 0 {
		return nil, false, err
	}
	meta, err := s.GetRouteGroupSnapshotMeta(ctx, scope, window, sortBy)
	if err != nil {
		return nil, false, err
	}
	if meta.Partial || meta.Stale || meta.FreshnessSeconds > routeGroupSnapshotFreshnessLimitSeconds {
		return nil, false, nil
	}
	return items, true, nil
}

func (s *RedisStore) readRouteGroupSnapshot(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string, limit int) ([]model.RouteGroupItem, bool, error) {
	value, err := s.client.Do(ctx, "GET", routeGroupSnapshotKey(scope, window, sortBy))
	if err != nil {
		return nil, false, err
	}
	raw, ok := value.(string)
	if !ok || raw == "" {
		return nil, false, nil
	}
	var items []model.RouteGroupItem
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		return nil, false, err
	}
	if items == nil {
		items = []model.RouteGroupItem{}
	}
	if len(items) > limit {
		items = items[:limit]
	}
	return items, true, nil
}

func (s *RedisStore) isCurrentWindowEnd(endTime time.Time) bool {
	if endTime.IsZero() {
		return true
	}
	diff := s.now().Sub(endTime)
	if diff < 0 {
		diff = -diff
	}
	return diff <= currentWindowSnapshotTolerance
}

func appTrafficItemsFromMetrics(metrics map[string]model.RouteGroupMetric, routeMetrics map[string]map[string]model.RouteGroupMetric, window model.Window, limit int, sortBy string) []model.AppTrafficItem {
	items := make([]model.AppTrafficItem, 0, len(metrics))
	windowSeconds := window.Duration().Seconds()
	if windowSeconds <= 0 {
		windowSeconds = 1
	}
	for appID, metric := range metrics {
		name := firstNonEmpty(metric.AppName, appID)
		if appID == "" {
			name = "unknown_app"
		}
		errorRoute := topErrorRouteGroup(routeMetrics[appID])
		latencyRoute := topLatencyRouteGroup(routeMetrics[appID])
		items = append(items, model.AppTrafficItem{
			AppID:                appID,
			TeamID:               metric.TeamID,
			TeamName:             metric.TeamName,
			TeamAlias:            metric.TeamAlias,
			Namespace:            metric.Namespace,
			RegionAppID:          metric.RegionAppID,
			AppName:              metric.AppName,
			RegionName:           metric.RegionName,
			Name:                 name,
			RequestCount:         metric.RequestCount,
			ErrorCount:           metric.ErrorCount,
			ErrorRate:            metric.ErrorRate(),
			UpstreamErrorCount:   metric.UpstreamErrorCount,
			UpstreamErrorRate:    metric.UpstreamErrorRate(),
			AvgLatencyMs:         metric.AvgLatencyMs(),
			ThroughputPerSecond:  float64(metric.RequestCount) / windowSeconds,
			TopErrorRouteGroup:   errorRoute.RouteGroup,
			TopErrorRouteErrors:  errorRoute.ErrorCount,
			TopLatencyRouteGroup: latencyRoute.RouteGroup,
			TopLatencyRouteAvgMs: latencyRoute.AvgLatencyMs(),
		})
	}
	sortAppTrafficItems(items, sortBy)
	if len(items) > limit {
		items = items[:limit]
	}
	return items
}

func (s *RedisStore) ListRouteGroupBucketPoints(ctx context.Context, scope model.AggregateScope, window model.Window) ([]model.RouteGroupBucketPoint, error) {
	return s.ListRouteGroupBucketPointsAt(ctx, scope, window, s.now())
}

func (s *RedisStore) ListRouteGroupBucketPointsAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time) ([]model.RouteGroupBucketPoint, error) {
	if scope.Kind == model.ScopeApp {
		return s.listRouteGroupBucketPointsForAppAt(ctx, scope.ID, window, endTime)
	}
	return s.listRouteGroupBucketPointsForScopeAt(ctx, scope, window, endTime)
}

func (s *RedisStore) listRouteGroupBucketPointsForScope(ctx context.Context, scope model.AggregateScope, window model.Window) ([]model.RouteGroupBucketPoint, error) {
	return s.listRouteGroupBucketPointsForScopeAt(ctx, scope, window, s.now())
}

func (s *RedisStore) listRouteGroupBucketPointsForScopeAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time) ([]model.RouteGroupBucketPoint, error) {
	metrics, err := s.listRouteGroupBucketMetricsForScopeAt(ctx, scope, window, endTime)
	if err != nil {
		return nil, err
	}
	return aggregateRouteGroupBucketPoints(metrics), nil
}

func (s *RedisStore) listRouteGroupBucketMetricsForScope(ctx context.Context, scope model.AggregateScope, window model.Window) ([]routeGroupBucketMetric, error) {
	return s.listRouteGroupBucketMetricsForScopeAt(ctx, scope, window, s.now())
}

func (s *RedisStore) listRouteGroupBucketMetricsForScopeAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time) ([]routeGroupBucketMetric, error) {
	minBucket, maxBucket := bucketWindowBounds(endTime, window)
	keysValue, err := s.client.Do(ctx, "ZRANGEBYSCORE", routeGroupBucketIndexKey(scope), strconv.FormatInt(minBucket, 10), strconv.FormatInt(maxBucket, 10))
	if err != nil {
		return nil, err
	}
	keys := stringSlice(keysValue)
	filteredKeys := make([]string, 0, len(keys))
	for _, key := range keys {
		bucketUnix, ok := bucketUnixFromKey(key)
		if !ok || bucketUnix < minBucket || bucketUnix > maxBucket {
			continue
		}
		filteredKeys = append(filteredKeys, key)
	}
	metrics := make([]routeGroupBucketMetric, 0, len(filteredKeys))
	err = s.forEachHGETALLBatch(ctx, filteredKeys, func(batchKeys []string, values []interface{}) error {
		for index, key := range batchKeys {
			metric := metricFromHash(values[index])
			if metric.RouteGroup == "" {
				continue
			}
			bucketUnix, ok := bucketUnixFromKey(key)
			if !ok {
				continue
			}
			metrics = append(metrics, routeGroupBucketMetric{
				timestamp: bucketUnix,
				metric:    metric,
			})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return metrics, nil
}

func (s *RedisStore) forEachHGETALLBatch(ctx context.Context, keys []string, visit func([]string, []interface{}) error) error {
	if len(keys) == 0 {
		return nil
	}
	if visit == nil {
		return errors.New("HGETALL batch visitor is required")
	}
	batch, supportsBatch := s.client.(BatchCommandClient)
	for start := 0; start < len(keys); start += redisBatchHGETALLLimit {
		if err := ctx.Err(); err != nil {
			return err
		}
		end := start + redisBatchHGETALLLimit
		if end > len(keys) {
			end = len(keys)
		}
		batchKeys := keys[start:end]
		values := make([]interface{}, len(batchKeys))
		if supportsBatch {
			commands := make([][]string, 0, len(batchKeys))
			for _, key := range batchKeys {
				commands = append(commands, []string{"HGETALL", key})
			}
			batchValues, err := batch.DoBatch(ctx, commands...)
			if err != nil {
				return err
			}
			copy(values, batchValues)
		} else {
			for index, key := range batchKeys {
				value, err := s.client.Do(ctx, "HGETALL", key)
				if err != nil {
					return err
				}
				values[index] = value
			}
		}
		if err := visit(batchKeys, values); err != nil {
			return err
		}
	}
	return nil
}

func (s *RedisStore) listRouteGroupBucketPointsForApp(ctx context.Context, appID string, window model.Window) ([]model.RouteGroupBucketPoint, error) {
	return s.listRouteGroupBucketPointsForAppAt(ctx, appID, window, s.now())
}

func (s *RedisStore) listRouteGroupBucketPointsForAppAt(ctx context.Context, appID string, window model.Window, endTime time.Time) ([]model.RouteGroupBucketPoint, error) {
	scopes, err := s.appScopes(ctx, appID)
	if err != nil {
		return nil, err
	}
	metrics := make([]routeGroupBucketMetric, 0)
	for _, scope := range scopes {
		scopeMetrics, err := s.listRouteGroupBucketMetricsForScopeAt(ctx, scope, window, endTime)
		if err != nil {
			return nil, err
		}
		metrics = append(metrics, scopeMetrics...)
	}
	return aggregateRouteGroupBucketPoints(dedupeRouteGroupBucketMetrics(metrics)), nil
}

func aggregateRouteGroupBucketPoints(bucketMetrics []routeGroupBucketMetric) []model.RouteGroupBucketPoint {
	pointsByBucket := make(map[int64]model.RouteGroupMetric)
	for _, bucketMetric := range bucketMetrics {
		current := pointsByBucket[bucketMetric.timestamp]
		mergeRouteGroupMetric(&current, bucketMetric.metric)
		pointsByBucket[bucketMetric.timestamp] = current
	}
	timestamps := make([]int64, 0, len(pointsByBucket))
	for timestamp := range pointsByBucket {
		timestamps = append(timestamps, timestamp)
	}
	sort.Slice(timestamps, func(i, j int) bool { return timestamps[i] < timestamps[j] })
	points := make([]model.RouteGroupBucketPoint, 0, len(timestamps))
	for _, timestamp := range timestamps {
		points = append(points, model.RouteGroupBucketPoint{
			Timestamp: timestamp,
			Metric:    pointsByBucket[timestamp],
		})
	}
	return points
}

func aggregateRouteGroupMetrics(bucketMetrics []routeGroupBucketMetric) map[string]model.RouteGroupMetric {
	metrics := make(map[string]model.RouteGroupMetric)
	for _, bucketMetric := range bucketMetrics {
		metric := bucketMetric.metric
		if metric.RouteGroup == "" {
			continue
		}
		current := metrics[metric.RouteGroup]
		mergeRouteGroupMetric(&current, metric)
		current.RouteGroup = metric.RouteGroup
		metrics[metric.RouteGroup] = current
	}
	return metrics
}

func dedupeRouteGroupBucketMetrics(bucketMetrics []routeGroupBucketMetric) []routeGroupBucketMetric {
	byBucketAndRoute := make(map[string]routeGroupBucketMetric)
	for _, bucketMetric := range bucketMetrics {
		if bucketMetric.metric.RouteGroup == "" {
			continue
		}
		key := fmt.Sprintf("%d\x00%s", bucketMetric.timestamp, bucketMetric.metric.RouteGroup)
		current, ok := byBucketAndRoute[key]
		if !ok || bucketMetric.metric.RequestCount > current.metric.RequestCount {
			byBucketAndRoute[key] = bucketMetric
		}
	}
	deduped := make([]routeGroupBucketMetric, 0, len(byBucketAndRoute))
	for _, bucketMetric := range byBucketAndRoute {
		deduped = append(deduped, bucketMetric)
	}
	return deduped
}

func (s *RedisStore) RefreshRouteGroupSnapshots(ctx context.Context) error {
	scopes, err := s.activeSnapshotScopes(ctx)
	if err != nil {
		return err
	}
	priorityScopes, regularScopes := splitSnapshotScopes(scopes)
	tasks := make([]snapshotRefreshTask, 0, len(scopes)*len(model.HotWindows()))
	for _, scope := range priorityScopes {
		tasks = append(tasks, snapshotRefreshTask{scope: scope, window: model.Window5m})
	}
	for _, scope := range priorityScopes {
		for _, window := range []model.Window{model.Window10m, model.Window30m} {
			tasks = append(tasks, snapshotRefreshTask{scope: scope, window: window})
		}
	}
	for _, scope := range regularScopes {
		for _, window := range model.HotWindows() {
			tasks = append(tasks, snapshotRefreshTask{scope: scope, window: window})
		}
	}
	return s.refreshSnapshotTasks(ctx, tasks)
}

func (s *RedisStore) RefreshPriorityRouteGroupSnapshots(ctx context.Context) error {
	scopes, err := s.activeSnapshotScopes(ctx)
	if err != nil {
		return err
	}
	priorityScopes, _ := splitSnapshotScopes(scopes)
	tasks := make([]snapshotRefreshTask, 0, len(priorityScopes))
	for _, scope := range priorityScopes {
		tasks = append(tasks, snapshotRefreshTask{scope: scope, window: model.Window5m})
	}
	return s.refreshSnapshotTasks(ctx, tasks)
}

func (s *RedisStore) RefreshBackgroundRouteGroupSnapshots(ctx context.Context) error {
	scopes, err := s.activeSnapshotScopes(ctx)
	if err != nil {
		return err
	}
	priorityScopes, regularScopes := splitSnapshotScopes(scopes)
	tasks := make([]snapshotRefreshTask, 0, len(scopes)*len(model.HotWindows()))
	for _, scope := range priorityScopes {
		for _, window := range []model.Window{model.Window10m, model.Window30m} {
			tasks = append(tasks, snapshotRefreshTask{scope: scope, window: window})
		}
	}
	for _, scope := range regularScopes {
		for _, window := range model.HotWindows() {
			tasks = append(tasks, snapshotRefreshTask{scope: scope, window: window})
		}
	}
	return s.refreshSnapshotTasks(ctx, tasks)
}

func (s *RedisStore) refreshSnapshotTasks(ctx context.Context, tasks []snapshotRefreshTask) error {
	var refreshErrors []error
	for _, task := range tasks {
		if err := ctx.Err(); err != nil {
			refreshErrors = append(refreshErrors, err)
			break
		}
		if err := s.refreshScopeSnapshots(ctx, task.scope, task.window); err != nil {
			refreshErrors = append(refreshErrors, fmt.Errorf("refresh %s %s snapshots: %w", task.scope.RedisPart(), task.window, err))
		}
	}
	return errors.Join(refreshErrors...)
}

type snapshotRefreshTask struct {
	scope  model.AggregateScope
	window model.Window
}

func (s *RedisStore) activeSnapshotScopes(ctx context.Context) ([]model.AggregateScope, error) {
	cutoff := strconv.FormatInt(s.now().Unix()-bucketTTLSeconds, 10)
	_, _ = s.client.Do(ctx, "ZREMRANGEBYSCORE", activeScopeRegistryKey, "-inf", cutoff)
	activeValue, activeErr := s.client.Do(ctx, "ZRANGEBYSCORE", activeScopeRegistryKey, cutoff, "+inf")
	parts := stringSlice(activeValue)
	if activeErr != nil || len(parts) == 0 {
		legacyValue, legacyErr := s.client.Do(ctx, "SMEMBERS", scopeRegistryKey)
		if legacyErr != nil {
			if activeErr != nil {
				return nil, errors.Join(activeErr, legacyErr)
			}
			return nil, legacyErr
		}
		parts = stringSlice(legacyValue)
	}
	seen := make(map[string]struct{}, len(parts))
	scopes := make([]model.AggregateScope, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if _, ok := seen[part]; ok {
			continue
		}
		seen[part] = struct{}{}
		scopes = append(scopes, scopeFromRedisPart(part))
	}
	sort.Slice(scopes, func(i, j int) bool {
		leftPriority := snapshotScopePriority(scopes[i])
		rightPriority := snapshotScopePriority(scopes[j])
		if leftPriority != rightPriority {
			return leftPriority < rightPriority
		}
		return scopes[i].RedisPart() < scopes[j].RedisPart()
	})
	return scopes, nil
}

func splitSnapshotScopes(scopes []model.AggregateScope) ([]model.AggregateScope, []model.AggregateScope) {
	priority := make([]model.AggregateScope, 0, len(scopes))
	regular := make([]model.AggregateScope, 0, len(scopes))
	for _, scope := range scopes {
		if scope.Kind == model.ScopePlatform || scope.Kind == model.ScopeTeam {
			priority = append(priority, scope)
			continue
		}
		regular = append(regular, scope)
	}
	return priority, regular
}

func snapshotScopePriority(scope model.AggregateScope) int {
	switch scope.Kind {
	case model.ScopePlatform:
		return 0
	case model.ScopeTeam:
		return 1
	case model.ScopeApp:
		return 2
	case model.ScopeComponent:
		return 3
	default:
		return 4
	}
}

func (s *RedisStore) refreshScopeSnapshots(ctx context.Context, scope model.AggregateScope, window model.Window) error {
	bucketMetrics, err := s.listRouteGroupBucketMetricsForScopeAt(ctx, scope, window, s.now())
	if err != nil {
		return err
	}
	routeMetrics := aggregateRouteGroupMetrics(bucketMetrics)
	items := make([]model.RouteGroupItem, 0, len(routeMetrics))
	for _, metric := range routeMetrics {
		items = append(items, model.NewRouteGroupItem(metric))
	}
	sortRouteGroupItems(items, "requests")
	if len(items) > 200 {
		items = items[:200]
	}
	if err := s.saveSnapshot(ctx, scope, window, "requests", items); err != nil {
		return err
	}
	errorItems := append([]model.RouteGroupItem(nil), items...)
	sortRouteGroupItems(errorItems, "errors")
	if err := s.saveSnapshot(ctx, scope, window, "errors", errorItems); err != nil {
		return err
	}
	latencyItems := append([]model.RouteGroupItem(nil), items...)
	sortRouteGroupItems(latencyItems, "latency")
	if err := s.saveSnapshot(ctx, scope, window, "latency", latencyItems); err != nil {
		return err
	}
	if err := s.saveSnapshot(ctx, scope, window, "summary", items); err != nil {
		return err
	}
	if scope.Kind != model.ScopePlatform && scope.Kind != model.ScopeTeam {
		return nil
	}
	appMetrics, appRouteMetrics, err := s.aggregateAppMetricsFromBucketMetrics(ctx, bucketMetrics)
	if err != nil {
		return err
	}
	for _, sortBy := range []string{"errors", "latency", "throughput"} {
		appItems := appTrafficItemsFromMetrics(appMetrics, appRouteMetrics, window, 200, sortBy)
		if err := s.saveAppTrafficSnapshot(ctx, scope, window, sortBy, appItems); err != nil {
			return err
		}
	}
	return nil
}

func (s *RedisStore) aggregateAppMetricsFromBucketMetrics(ctx context.Context, bucketMetrics []routeGroupBucketMetric) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	canonicalIDs := make(map[string]struct{})
	for _, bucketMetric := range bucketMetrics {
		for _, appID := range []string{bucketMetric.metric.AppID, bucketMetric.metric.RegionAppID} {
			appID = strings.TrimSpace(appID)
			if appID != "" && appID != "unknown_app" {
				canonicalIDs[appID] = struct{}{}
			}
		}
	}
	canonicalMappings, err := s.resolveCanonicalAppIDs(ctx, sampleStringSet(canonicalIDs, len(canonicalIDs)))
	if err != nil {
		return nil, nil, err
	}
	metrics := make(map[string]model.RouteGroupMetric)
	routeMetrics := make(map[string]map[string]model.RouteGroupMetric)
	for _, bucketMetric := range bucketMetrics {
		metric := bucketMetric.metric
		if metric.AppID == "" || metric.AppID == "unknown_app" {
			continue
		}
		appID := canonicalAppIDFromMappings(metric, canonicalMappings)
		if isUnresolvedRegionAppID(metric, appID) {
			continue
		}
		current := metrics[appID]
		mergeRouteGroupMetric(&current, metric)
		current.AppID = appID
		current.RegionAppID = firstNonEmpty(current.RegionAppID, metric.RegionAppID, alternateRegionAppID(metric, appID))
		metrics[appID] = current
		if metric.RouteGroup == "" {
			continue
		}
		if routeMetrics[appID] == nil {
			routeMetrics[appID] = make(map[string]model.RouteGroupMetric)
		}
		currentRoute := routeMetrics[appID][metric.RouteGroup]
		mergeRouteGroupMetric(&currentRoute, metric)
		currentRoute.RouteGroup = metric.RouteGroup
		routeMetrics[appID][metric.RouteGroup] = currentRoute
	}
	return metrics, routeMetrics, nil
}

func (s *RedisStore) aggregateRouteGroups(ctx context.Context, scope model.AggregateScope, window model.Window, limit int, sortBy string) ([]model.RouteGroupItem, error) {
	return s.aggregateRouteGroupsAt(ctx, scope, window, s.now(), limit, sortBy)
}

func (s *RedisStore) aggregateRouteGroupsAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time, limit int, sortBy string) ([]model.RouteGroupItem, error) {
	bucketMetrics, err := s.listRouteGroupBucketMetricsForScopeAt(ctx, scope, window, endTime)
	if err != nil {
		return nil, err
	}
	metrics := aggregateRouteGroupMetrics(bucketMetrics)

	items := make([]model.RouteGroupItem, 0, len(metrics))
	for _, metric := range metrics {
		items = append(items, model.NewRouteGroupItem(metric))
	}
	sortRouteGroupItems(items, sortBy)
	if len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (s *RedisStore) aggregateRouteGroupsForApp(ctx context.Context, appID string, window model.Window, limit int, sortBy string) ([]model.RouteGroupItem, error) {
	return s.aggregateRouteGroupsForAppAt(ctx, appID, window, s.now(), limit, sortBy)
}

func (s *RedisStore) aggregateRouteGroupsForAppAt(ctx context.Context, appID string, window model.Window, endTime time.Time, limit int, sortBy string) ([]model.RouteGroupItem, error) {
	scopes, err := s.appScopes(ctx, appID)
	if err != nil {
		return nil, err
	}
	bucketMetrics := make([]routeGroupBucketMetric, 0)
	for _, scope := range scopes {
		scopeMetrics, err := s.listRouteGroupBucketMetricsForScopeAt(ctx, scope, window, endTime)
		if err != nil {
			return nil, err
		}
		bucketMetrics = append(bucketMetrics, scopeMetrics...)
	}
	metrics := aggregateRouteGroupMetrics(dedupeRouteGroupBucketMetrics(bucketMetrics))
	for routeGroup, metric := range metrics {
		metric.AppID = firstNonEmpty(appID, metric.AppID)
		if metric.RegionAppID == "" && metric.AppID != "" && metric.AppID != appID {
			metric.RegionAppID = metric.AppID
		}
		metrics[routeGroup] = metric
	}
	items := make([]model.RouteGroupItem, 0, len(metrics))
	for _, metric := range metrics {
		items = append(items, model.NewRouteGroupItem(metric))
	}
	sortRouteGroupItems(items, sortBy)
	if limit > 0 && len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (s *RedisStore) aggregateAppMetrics(ctx context.Context, scope model.AggregateScope, window model.Window) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	return s.aggregateAppMetricsAt(ctx, scope, window, s.now())
}

func (s *RedisStore) aggregateAppMetricsAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	if scope.Kind == model.ScopeApp {
		return s.aggregateAppMetricsForAppAt(ctx, scope.ID, window, endTime)
	}
	metrics, routeMetrics, err := s.aggregateAppMetricsFromScopeAt(ctx, scope, window, endTime)
	if err != nil {
		return nil, nil, err
	}
	if (scope.Kind == model.ScopePlatform || scope.Kind == model.ScopeTeam) && len(metrics) == 0 && len(routeMetrics) == 0 {
		return s.aggregateAppMetricsFromRegisteredAppScopesAt(ctx, scope, window, endTime)
	}
	return metrics, routeMetrics, nil
}

func (s *RedisStore) aggregateAppMetricsFromRegisteredAppScopes(ctx context.Context, scope model.AggregateScope, window model.Window) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	return s.aggregateAppMetricsFromRegisteredAppScopesAt(ctx, scope, window, s.now())
}

func (s *RedisStore) aggregateAppMetricsFromRegisteredAppScopesAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	scopesValue, err := s.client.Do(ctx, "SMEMBERS", scopeRegistryKey)
	if err != nil {
		return nil, nil, err
	}
	metrics := make(map[string]model.RouteGroupMetric)
	routeMetrics := make(map[string]map[string]model.RouteGroupMetric)
	visitedApps := make(map[string]struct{})
	for _, scopePart := range stringSlice(scopesValue) {
		appScope := scopeFromRedisPart(scopePart)
		if appScope.Kind != model.ScopeApp || appScope.ID == "" {
			continue
		}
		appID, err := s.canonicalAppIDForID(ctx, appScope.ID)
		if err != nil {
			return nil, nil, err
		}
		if appID == appScope.ID && isLikelyRegionAppID(appID) {
			continue
		}
		if _, ok := visitedApps[appID]; ok {
			continue
		}
		visitedApps[appID] = struct{}{}
		appMetrics, appRouteMetrics, err := s.aggregateAppMetricsForAppAt(ctx, appScope.ID, window, endTime)
		if err != nil {
			return nil, nil, err
		}
		for appID, metric := range appMetrics {
			if scope.Kind == model.ScopeTeam && !appMetricBelongsToTeam(metric, scope.ID) {
				continue
			}
			current := metrics[appID]
			mergeRouteGroupMetric(&current, metric)
			current.AppID = firstNonEmpty(current.AppID, appID, metric.AppID)
			metrics[appID] = current
			if routeMetrics[appID] == nil {
				routeMetrics[appID] = make(map[string]model.RouteGroupMetric)
			}
			for routeGroup, routeMetric := range appRouteMetrics[appID] {
				currentRoute := routeMetrics[appID][routeGroup]
				mergeRouteGroupMetric(&currentRoute, routeMetric)
				currentRoute.RouteGroup = firstNonEmpty(currentRoute.RouteGroup, routeGroup, routeMetric.RouteGroup)
				routeMetrics[appID][routeGroup] = currentRoute
			}
		}
	}
	return metrics, routeMetrics, nil
}

func (s *RedisStore) aggregateAppMetricsForApp(ctx context.Context, appID string, window model.Window) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	return s.aggregateAppMetricsForAppAt(ctx, appID, window, s.now())
}

func (s *RedisStore) aggregateAppMetricsForAppAt(ctx context.Context, appID string, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	scopes, err := s.appScopes(ctx, appID)
	if err != nil {
		return nil, nil, err
	}
	metrics, routeMetrics, err := s.aggregateAppMetricsFromScopeAt(ctx, model.AggregateScope{Kind: model.ScopeApp, ID: appID}, window, endTime)
	if err != nil {
		return nil, nil, err
	}
	if len(scopes) <= 1 && (len(metrics) > 0 || len(routeMetrics) > 0) {
		return metrics, routeMetrics, nil
	}
	bucketMetrics := make([]routeGroupBucketMetric, 0)
	for _, scope := range scopes {
		scopeMetrics, err := s.listRouteGroupBucketMetricsForScopeAt(ctx, scope, window, endTime)
		if err != nil {
			return nil, nil, err
		}
		bucketMetrics = append(bucketMetrics, scopeMetrics...)
	}
	bucketMetrics = dedupeRouteGroupBucketMetrics(bucketMetrics)
	metrics = make(map[string]model.RouteGroupMetric)
	routeMetrics = make(map[string]map[string]model.RouteGroupMetric)
	unresolvedAppIDs := make(map[string]struct{})
	for _, bucketMetric := range bucketMetrics {
		metric := bucketMetric.metric
		if metric.AppID == "" || metric.AppID == "unknown_app" {
			continue
		}
		metricAppID, err := s.canonicalAppID(ctx, metric)
		if err != nil {
			return nil, nil, err
		}
		if isUnresolvedRegionAppID(metric, metricAppID) {
			addUnresolvedAppID(unresolvedAppIDs, metric.AppID, metric.RegionAppID)
			continue
		}
		current := metrics[metricAppID]
		mergeRouteGroupMetric(&current, metric)
		current.AppID = firstNonEmpty(current.AppID, metricAppID, metric.AppID)
		current.RegionAppID = firstNonEmpty(current.RegionAppID, metric.RegionAppID, alternateRegionAppID(metric, metricAppID))
		metrics[metricAppID] = current
		if metric.RouteGroup == "" {
			continue
		}
		if routeMetrics[metricAppID] == nil {
			routeMetrics[metricAppID] = make(map[string]model.RouteGroupMetric)
		}
		currentRoute := routeMetrics[metricAppID][metric.RouteGroup]
		mergeRouteGroupMetric(&currentRoute, metric)
		currentRoute.RouteGroup = metric.RouteGroup
		routeMetrics[metricAppID][metric.RouteGroup] = currentRoute
	}
	s.logUnresolvedRegionAppIDs(model.AggregateScope{Kind: model.ScopeApp, ID: appID}, window, endTime, unresolvedAppIDs)
	return metrics, routeMetrics, nil
}

func (s *RedisStore) aggregateAppMetricsFromScope(ctx context.Context, scope model.AggregateScope, window model.Window) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	return s.aggregateAppMetricsFromScopeAt(ctx, scope, window, s.now())
}

func (s *RedisStore) aggregateAppMetricsFromScopeAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	cacheEndTime := endTime
	if s.isCurrentWindowEnd(endTime) {
		cacheEndTime = truncateTime(endTime, appTrafficAggregationCacheBucket)
	}
	key := appAggregateCacheKey(scope, window, cacheEndTime)
	if metrics, routeMetrics, ok := s.readAppAggregateCache(key); ok {
		return metrics, routeMetrics, nil
	}
	call, owner := s.beginAppAggregateCall(key)
	if !owner {
		call.wg.Wait()
		if call.err != nil {
			return nil, nil, call.err
		}
		return cloneRouteGroupMetricMap(call.metrics), cloneNestedRouteGroupMetricMap(call.routeMetrics), nil
	}
	metrics, routeMetrics, err := s.aggregateAppMetricsFromScopeAtUncached(ctx, scope, window, endTime)
	s.finishAppAggregateCall(key, call, metrics, routeMetrics, err)
	if err != nil {
		return nil, nil, err
	}
	return metrics, routeMetrics, nil
}

func (s *RedisStore) aggregateAppMetricsFromScopeAtUncached(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, error) {
	started := time.Now()
	minBucket, maxBucket := bucketWindowBounds(endTime, window)
	zrangeStarted := time.Now()
	keysValue, err := s.client.Do(ctx, "ZRANGEBYSCORE", routeGroupBucketIndexKey(scope), strconv.FormatInt(minBucket, 10), strconv.FormatInt(maxBucket, 10))
	zrangeElapsed := time.Since(zrangeStarted)
	if err != nil {
		return nil, nil, err
	}
	keys := stringSlice(keysValue)
	filteredKeys := make([]string, 0, len(keys))
	for _, key := range keys {
		bucketUnix, ok := bucketUnixFromKey(key)
		if !ok || bucketUnix < minBucket || bucketUnix > maxBucket {
			continue
		}
		filteredKeys = append(filteredKeys, key)
	}
	hgetallStarted := time.Now()
	canonicalIDs := make(map[string]struct{})
	metrics := make(map[string]model.RouteGroupMetric)
	routeMetrics := make(map[string]map[string]model.RouteGroupMetric)
	unresolvedAppIDs := make(map[string]struct{})
	var canonicalElapsed time.Duration
	err = s.forEachHGETALLBatch(ctx, filteredKeys, func(batchKeys []string, values []interface{}) error {
		batchMetrics := make([]model.RouteGroupMetric, 0, len(batchKeys))
		batchCanonicalIDs := make(map[string]struct{})
		for index := range batchKeys {
			metric := metricFromHash(values[index])
			batchMetrics = append(batchMetrics, metric)
			for _, appID := range []string{metric.AppID, metric.RegionAppID} {
				appID = strings.TrimSpace(appID)
				if appID == "" || appID == "unknown_app" {
					continue
				}
				batchCanonicalIDs[appID] = struct{}{}
				canonicalIDs[appID] = struct{}{}
			}
		}
		canonicalStarted := time.Now()
		canonicalMappings, err := s.resolveCanonicalAppIDs(ctx, sampleStringSet(batchCanonicalIDs, len(batchCanonicalIDs)))
		canonicalElapsed += time.Since(canonicalStarted)
		if err != nil {
			return err
		}
		for _, metric := range batchMetrics {
			if metric.AppID == "" || metric.AppID == "unknown_app" {
				continue
			}
			appID := canonicalAppIDFromMappings(metric, canonicalMappings)
			if isUnresolvedRegionAppID(metric, appID) {
				addUnresolvedAppID(unresolvedAppIDs, metric.AppID, metric.RegionAppID)
				continue
			}
			current := metrics[appID]
			current.AppID = appID
			current.RequestCount += metric.RequestCount
			current.ErrorCount += metric.ErrorCount
			current.UpstreamErrorCount += metric.UpstreamErrorCount
			current.LatencySumMs += metric.LatencySumMs
			current.LatencyCount += metric.LatencyCount
			current.EgressBytes += metric.EgressBytes
			current.TeamID = firstNonEmpty(current.TeamID, metric.TeamID)
			current.TeamName = firstNonEmpty(current.TeamName, metric.TeamName)
			current.TeamAlias = firstNonEmpty(current.TeamAlias, metric.TeamAlias)
			current.Namespace = firstNonEmpty(current.Namespace, metric.Namespace)
			current.RegionAppID = firstNonEmpty(current.RegionAppID, metric.RegionAppID, alternateRegionAppID(metric, appID))
			current.AppName = firstNonEmpty(current.AppName, metric.AppName)
			current.RegionName = firstNonEmpty(current.RegionName, metric.RegionName)
			metrics[appID] = current
			if metric.RouteGroup != "" {
				if routeMetrics[appID] == nil {
					routeMetrics[appID] = make(map[string]model.RouteGroupMetric)
				}
				currentRoute := routeMetrics[appID][metric.RouteGroup]
				mergeRouteGroupMetric(&currentRoute, metric)
				currentRoute.RouteGroup = metric.RouteGroup
				routeMetrics[appID][metric.RouteGroup] = currentRoute
			}
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	hgetallElapsed := time.Since(hgetallStarted) - canonicalElapsed
	if hgetallElapsed < 0 {
		hgetallElapsed = 0
	}
	s.logAppTrafficAggregationDiagnostics(appTrafficAggregationDiagnostic{
		scope:            scope,
		window:           window,
		endTime:          endTime,
		minBucket:        minBucket,
		maxBucket:        maxBucket,
		rawKeyCount:      len(keys),
		filteredKeyCount: len(filteredKeys),
		appCount:         len(metrics),
		routeCount:       countAppRouteMetrics(routeMetrics),
		zrangeElapsed:    zrangeElapsed,
		hgetallElapsed:   hgetallElapsed,
		canonicalCalls:   len(canonicalIDs),
		canonicalElapsed: canonicalElapsed,
		aggregateElapsed: time.Since(started),
		unresolvedAppIDs: unresolvedAppIDs,
	})
	return metrics, routeMetrics, nil
}

func (s *RedisStore) aggregateComponentMetrics(ctx context.Context, scope model.AggregateScope, window model.Window) (map[string]model.RouteGroupMetric, error) {
	return s.aggregateComponentMetricsAt(ctx, scope, window, s.now())
}

func (s *RedisStore) aggregateComponentMetricsAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, error) {
	minBucket, maxBucket := bucketWindowBounds(endTime, window)
	keysValue, err := s.client.Do(ctx, "ZRANGEBYSCORE", routeGroupBucketIndexKey(scope), strconv.FormatInt(minBucket, 10), strconv.FormatInt(maxBucket, 10))
	if err != nil {
		return nil, err
	}
	keys := stringSlice(keysValue)
	filteredKeys := make([]string, 0, len(keys))
	for _, key := range keys {
		bucketUnix, ok := bucketUnixFromKey(key)
		if !ok || bucketUnix < minBucket || bucketUnix > maxBucket {
			continue
		}
		filteredKeys = append(filteredKeys, key)
	}
	metrics := make(map[string]model.RouteGroupMetric)
	err = s.forEachHGETALLBatch(ctx, filteredKeys, func(batchKeys []string, values []interface{}) error {
		for index := range batchKeys {
			metric := metricFromHash(values[index])
			if metric.ComponentID == "" {
				continue
			}
			current := metrics[metric.ComponentID]
			current.ComponentID = metric.ComponentID
			current.ServiceAlias = firstNonEmpty(current.ServiceAlias, metric.ServiceAlias)
			current.ComponentName = firstNonEmpty(current.ComponentName, metric.ComponentName)
			current.RequestCount += metric.RequestCount
			current.ErrorCount += metric.ErrorCount
			current.UpstreamErrorCount += metric.UpstreamErrorCount
			current.LatencySumMs += metric.LatencySumMs
			current.LatencyCount += metric.LatencyCount
			current.EgressBytes += metric.EgressBytes
			current.TeamID = firstNonEmpty(current.TeamID, metric.TeamID)
			current.AppID = firstNonEmpty(current.AppID, metric.AppID)
			current.TeamName = firstNonEmpty(current.TeamName, metric.TeamName)
			current.TeamAlias = firstNonEmpty(current.TeamAlias, metric.TeamAlias)
			current.Namespace = firstNonEmpty(current.Namespace, metric.Namespace)
			current.RegionAppID = firstNonEmpty(current.RegionAppID, metric.RegionAppID)
			current.AppName = firstNonEmpty(current.AppName, metric.AppName)
			current.RegionName = firstNonEmpty(current.RegionName, metric.RegionName)
			metrics[metric.ComponentID] = current
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return metrics, nil
}

func (s *RedisStore) aggregateComponentMetricsForApp(ctx context.Context, appID string, window model.Window) (map[string]model.RouteGroupMetric, error) {
	return s.aggregateComponentMetricsForAppAt(ctx, appID, window, s.now())
}

func (s *RedisStore) aggregateComponentMetricsForAppAt(ctx context.Context, appID string, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, error) {
	key := componentAggregateCacheKey(appID, window, endTime)
	if metrics, ok := s.readComponentAggregateCache(key); ok {
		return metrics, nil
	}
	call, owner := s.beginComponentAggregateCall(key)
	if !owner {
		call.wg.Wait()
		if call.err != nil {
			return nil, call.err
		}
		return cloneRouteGroupMetricMap(call.metrics), nil
	}
	metrics, err := s.aggregateComponentMetricsForAppAtUncached(ctx, appID, window, endTime)
	s.finishComponentAggregateCall(key, call, metrics, err)
	if err != nil {
		return nil, err
	}
	return metrics, nil
}

func (s *RedisStore) aggregateComponentMetricsForAppAtUncached(ctx context.Context, appID string, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, error) {
	started := time.Now()
	scopes, err := s.appScopes(ctx, appID)
	if err != nil {
		return nil, err
	}
	appScopeIDs := appScopeIDSet(scopes)
	indexedMetrics, indexedCount, err := s.aggregateComponentMetricsFromIndexedScopesForAppAt(ctx, appID, scopes, appScopeIDs, window, endTime)
	if err != nil {
		return nil, err
	}
	if len(indexedMetrics) > 0 {
		s.logComponentSummaryAggregation(appID, window, endTime, "indexed_component_scopes", indexedCount, len(indexedMetrics), time.Since(started))
		return indexedMetrics, nil
	}

	componentScopeMetrics, scannedCount, err := s.aggregateComponentMetricsFromRegisteredScopesForAppAt(ctx, appID, appScopeIDs, window, endTime)
	if err != nil {
		return nil, err
	}
	if len(componentScopeMetrics) > 0 {
		s.logComponentSummaryAggregation(appID, window, endTime, "registry_fallback", scannedCount, len(componentScopeMetrics), time.Since(started))
		return componentScopeMetrics, nil
	}

	s.logComponentSummaryAggregation(appID, window, endTime, "registry_fallback", scannedCount, len(componentScopeMetrics), time.Since(started))
	return componentScopeMetrics, nil
}

func (s *RedisStore) aggregateComponentMetricsFromIndexedScopesForAppAt(ctx context.Context, appID string, scopes []model.AggregateScope, appScopeIDs map[string]struct{}, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, int, error) {
	seenComponents := map[string]struct{}{}
	componentIDs := make([]string, 0)
	for _, appScope := range scopes {
		componentsValue, err := s.client.Do(ctx, "SMEMBERS", appComponentsKey(appScope.ID))
		if err != nil {
			return nil, 0, err
		}
		for _, componentID := range stringSlice(componentsValue) {
			componentID = strings.TrimSpace(componentID)
			if componentID == "" {
				continue
			}
			if _, ok := seenComponents[componentID]; ok {
				continue
			}
			seenComponents[componentID] = struct{}{}
			componentIDs = append(componentIDs, componentID)
		}
	}
	metrics := make(map[string]model.RouteGroupMetric)
	for _, componentID := range componentIDs {
		scopeMetrics, err := s.aggregateComponentMetricsForComponentScopeAndAppAt(ctx, componentID, appID, appScopeIDs, window, endTime)
		if err != nil {
			return nil, 0, err
		}
		mergeComponentMetricMaps(metrics, scopeMetrics)
	}
	return metrics, len(componentIDs), nil
}

func (s *RedisStore) aggregateComponentMetricsFromRegisteredScopesForAppAt(ctx context.Context, appID string, appScopeIDs map[string]struct{}, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, int, error) {
	scopesValue, err := s.client.Do(ctx, "SMEMBERS", scopeRegistryKey)
	if err != nil {
		return nil, 0, err
	}
	metrics := make(map[string]model.RouteGroupMetric)
	scannedCount := 0
	for _, scopePart := range stringSlice(scopesValue) {
		scope := scopeFromRedisPart(scopePart)
		if scope.Kind != model.ScopeComponent || scope.ID == "" {
			continue
		}
		scannedCount++
		scopeMetrics, err := s.aggregateComponentMetricsForComponentScopeAndAppAt(ctx, scope.ID, appID, appScopeIDs, window, endTime)
		if err != nil {
			return nil, 0, err
		}
		mergeComponentMetricMaps(metrics, scopeMetrics)
	}
	return metrics, scannedCount, nil
}

func (s *RedisStore) aggregateComponentMetricsForComponentScopeAndAppAt(ctx context.Context, componentScopeID, appID string, appScopeIDs map[string]struct{}, window model.Window, endTime time.Time) (map[string]model.RouteGroupMetric, error) {
	bucketMetrics, err := s.listRouteGroupBucketMetricsForScopeAt(ctx, model.AggregateScope{Kind: model.ScopeComponent, ID: componentScopeID}, window, endTime)
	if err != nil {
		return nil, err
	}
	metrics := make(map[string]model.RouteGroupMetric)
	for _, bucketMetric := range bucketMetrics {
		metric := bucketMetric.metric
		if !routeGroupMetricBelongsToAppScopeIDs(metric, appScopeIDs) {
			continue
		}
		componentID := firstNonEmpty(metric.ServiceAlias, metric.ComponentID, componentScopeID)
		if componentID == "" {
			continue
		}
		current := metrics[componentID]
		mergeRouteGroupMetric(&current, metric)
		current.ComponentID = componentID
		current.ServiceAlias = firstNonEmpty(current.ServiceAlias, metric.ServiceAlias)
		current.ComponentName = firstNonEmpty(current.ComponentName, metric.ComponentName)
		current.TeamID = firstNonEmpty(current.TeamID, metric.TeamID)
		current.AppID = firstNonEmpty(current.AppID, appID, metric.AppID)
		current.TeamName = firstNonEmpty(current.TeamName, metric.TeamName)
		current.TeamAlias = firstNonEmpty(current.TeamAlias, metric.TeamAlias)
		current.Namespace = firstNonEmpty(current.Namespace, metric.Namespace)
		current.RegionAppID = firstNonEmpty(current.RegionAppID, metric.RegionAppID, alternateRegionAppID(metric, appID))
		current.AppName = firstNonEmpty(current.AppName, metric.AppName)
		current.RegionName = firstNonEmpty(current.RegionName, metric.RegionName)
		metrics[componentID] = current
	}
	return metrics, nil
}

func mergeComponentMetricMaps(target, source map[string]model.RouteGroupMetric) {
	for componentID, metric := range source {
		current := target[componentID]
		mergeRouteGroupMetric(&current, metric)
		current.ComponentID = firstNonEmpty(current.ComponentID, metric.ComponentID, componentID)
		current.ServiceAlias = firstNonEmpty(current.ServiceAlias, metric.ServiceAlias)
		current.ComponentName = firstNonEmpty(current.ComponentName, metric.ComponentName)
		current.TeamID = firstNonEmpty(current.TeamID, metric.TeamID)
		current.AppID = firstNonEmpty(current.AppID, metric.AppID)
		current.TeamName = firstNonEmpty(current.TeamName, metric.TeamName)
		current.TeamAlias = firstNonEmpty(current.TeamAlias, metric.TeamAlias)
		current.Namespace = firstNonEmpty(current.Namespace, metric.Namespace)
		current.RegionAppID = firstNonEmpty(current.RegionAppID, metric.RegionAppID)
		current.AppName = firstNonEmpty(current.AppName, metric.AppName)
		current.RegionName = firstNonEmpty(current.RegionName, metric.RegionName)
		target[componentID] = current
	}
}

func (s *RedisStore) mergeComponentMetricsForApp(ctx context.Context, target map[string]model.RouteGroupMetric, appID string, source map[string]model.RouteGroupMetric) error {
	for componentID, metric := range source {
		metricAppID, err := s.canonicalAppID(ctx, metric)
		if err != nil {
			return err
		}
		if metricAppID != appID {
			continue
		}
		current := target[componentID]
		mergeRouteGroupMetric(&current, metric)
		current.ComponentID = componentID
		current.ServiceAlias = firstNonEmpty(current.ServiceAlias, metric.ServiceAlias)
		current.ComponentName = firstNonEmpty(current.ComponentName, metric.ComponentName)
		current.TeamID = firstNonEmpty(current.TeamID, metric.TeamID)
		current.AppID = firstNonEmpty(current.AppID, appID, metric.AppID)
		current.TeamName = firstNonEmpty(current.TeamName, metric.TeamName)
		current.TeamAlias = firstNonEmpty(current.TeamAlias, metric.TeamAlias)
		current.Namespace = firstNonEmpty(current.Namespace, metric.Namespace)
		current.RegionAppID = firstNonEmpty(current.RegionAppID, metric.RegionAppID, alternateRegionAppID(metric, appID))
		current.AppName = firstNonEmpty(current.AppName, metric.AppName)
		current.RegionName = firstNonEmpty(current.RegionName, metric.RegionName)
		target[componentID] = current
	}
	return nil
}

func (s *RedisStore) saveSnapshot(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string, items []model.RouteGroupItem) error {
	if items == nil {
		items = []model.RouteGroupItem{}
	}
	payload, err := json.Marshal(items)
	if err != nil {
		return err
	}
	return s.saveSnapshotPayload(ctx, routeGroupSnapshotKey(scope, window, sortBy), routeGroupSnapshotMetaKey(scope, window, sortBy), payload)
}

func (s *RedisStore) readAppTrafficSnapshot(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string) ([]model.AppTrafficItem, bool, error) {
	value, err := s.client.Do(ctx, "GET", appTrafficSnapshotKey(scope, window, sortBy))
	if err != nil {
		return nil, false, err
	}
	raw, ok := value.(string)
	if !ok || raw == "" {
		return nil, false, nil
	}
	var items []model.AppTrafficItem
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		return nil, false, err
	}
	if items == nil {
		items = []model.AppTrafficItem{}
	}
	items = s.filterUnresolvedAppTrafficSnapshotItems(scope, window, sortBy, items)
	return items, true, nil
}

func (s *RedisStore) saveAppTrafficSnapshot(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string, items []model.AppTrafficItem) error {
	if items == nil {
		items = []model.AppTrafficItem{}
	}
	payload, err := json.Marshal(items)
	if err != nil {
		return err
	}
	return s.saveSnapshotPayload(ctx, appTrafficSnapshotKey(scope, window, sortBy), appTrafficSnapshotMetaKey(scope, window, sortBy), payload)
}

func (s *RedisStore) saveSnapshotPayload(ctx context.Context, key, metaKey string, payload []byte) error {
	meta := map[string]int64{"updated_unix": s.now().Unix()}
	metaPayload, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	commands := [][]string{
		{"SET", key, string(payload), "EX", strconv.Itoa(snapshotTTLSeconds)},
		{"SET", metaKey, string(metaPayload), "EX", strconv.Itoa(snapshotTTLSeconds)},
	}
	return s.runRedisCommands(ctx, commands)
}

func (s *RedisStore) GetRouteGroupSnapshotMeta(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string) (model.QueryMeta, error) {
	meta := model.QueryMeta{Window: window}
	return s.getSnapshotMeta(ctx, routeGroupSnapshotMetaKey(scope, window, sortBy), meta)
}

func (s *RedisStore) GetAppTrafficSnapshotMeta(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string) (model.QueryMeta, error) {
	meta := model.QueryMeta{Window: window}
	return s.getSnapshotMeta(ctx, appTrafficSnapshotMetaKey(scope, window, sortBy), meta)
}

func (s *RedisStore) getSnapshotMeta(ctx context.Context, key string, meta model.QueryMeta) (model.QueryMeta, error) {
	value, err := s.client.Do(ctx, "GET", key)
	if err != nil {
		return meta, err
	}
	raw, ok := value.(string)
	if !ok || raw == "" {
		meta.Partial = true
		meta.Stale = true
		return meta, nil
	}
	var payload struct {
		UpdatedUnix int64 `json:"updated_unix"`
	}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return meta, err
	}
	if payload.UpdatedUnix <= 0 {
		meta.Partial = true
		meta.Stale = true
		return meta, nil
	}
	meta.FreshnessSeconds = s.now().Unix() - payload.UpdatedUnix
	if meta.FreshnessSeconds < 0 {
		meta.FreshnessSeconds = 0
	}
	if meta.FreshnessSeconds > 15 {
		meta.Stale = true
	}
	return meta, nil
}

func (s *RedisStore) SaveRouteMapping(ctx context.Context, mapping model.RouteMapping, ttl time.Duration) error {
	if mapping.RouteID == "" {
		return fmt.Errorf("route_id is required")
	}
	var previousCanonical string
	if mapping.AppID != "" && mapping.RegionAppID != "" && mapping.AppID != mapping.RegionAppID {
		existingCanonical, err := s.canonicalAppIDForID(ctx, mapping.RegionAppID)
		if err != nil {
			return err
		}
		if existingCanonical != "" && existingCanonical != mapping.RegionAppID && existingCanonical != mapping.AppID {
			previousCanonical = existingCanonical
		}
	}
	payload, err := json.Marshal(mapping)
	if err != nil {
		return err
	}
	key := routeMappingKey(mapping.RouteID)
	if _, err := s.client.Do(ctx, "SET", key, string(payload)); err != nil {
		return err
	}
	if ttl > 0 {
		_, err = s.client.Do(ctx, "EXPIRE", key, strconv.Itoa(int(ttl.Seconds())))
		if err != nil {
			return err
		}
	}
	if mapping.AppID != "" && mapping.PrometheusRoute != "" {
		if _, err := s.client.Do(ctx, "SADD", appPrometheusRoutesKey(mapping.AppID), mapping.PrometheusRoute); err != nil {
			return err
		}
	}
	if mapping.PrometheusRoute != "" {
		if _, err := s.client.Do(ctx, "SADD", platformPrometheusRoutesKey(), mapping.PrometheusRoute); err != nil {
			return err
		}
	}
	if mapping.AppID != "" && mapping.RegionAppID != "" && mapping.AppID != mapping.RegionAppID {
		if previousCanonical != "" {
			if _, err := s.client.Do(ctx, "SREM", appAliasesKey(previousCanonical), mapping.RegionAppID); err != nil {
				return err
			}
		}
		if _, err := s.client.Do(ctx, "SADD", appAliasesKey(mapping.AppID), mapping.RegionAppID); err != nil {
			return err
		}
		if _, err := s.client.Do(ctx, "SET", appCanonicalKey(mapping.RegionAppID), mapping.AppID); err != nil {
			return err
		}
		s.cacheCanonicalAppID(mapping.RegionAppID, mapping.AppID)
	}
	return nil
}

func (s *RedisStore) cacheCanonicalAppID(appID, canonical string) {
	appID = strings.TrimSpace(appID)
	canonical = strings.TrimSpace(canonical)
	if appID == "" || canonical == "" {
		return
	}
	s.aggregateMu.Lock()
	if s.canonicalCache == nil {
		s.canonicalCache = make(map[string]canonicalAppCacheEntry)
	}
	s.canonicalCache[appID] = canonicalAppCacheEntry{
		canonical: canonical,
		expiresAt: time.Now().Add(canonicalAppCacheTTL),
	}
	s.aggregateMu.Unlock()
}

func (s *RedisStore) ResolveRoute(ctx context.Context, routeID, serviceID string) (model.RouteMapping, error) {
	if routeID == "" {
		return model.RouteMapping{ComponentID: serviceID}, nil
	}
	value, err := s.client.Do(ctx, "GET", routeMappingKey(routeID))
	if err != nil {
		return model.RouteMapping{}, err
	}
	raw, ok := value.(string)
	if !ok || raw == "" {
		return model.RouteMapping{}, fmt.Errorf("route mapping %s not found", routeID)
	}
	var mapping model.RouteMapping
	if err := json.Unmarshal([]byte(raw), &mapping); err != nil {
		return model.RouteMapping{}, err
	}
	if mapping.ComponentID == "" {
		mapping.ComponentID = serviceID
	}
	return mapping, nil
}

func (s *RedisStore) SaveSLAConfig(ctx context.Context, cfg model.SLAConfig) error {
	if cfg.AppID == "" {
		return fmt.Errorf("app_id is required")
	}
	cfg = normalizeSLAHealthConfig(cfg, s.now())
	payload, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	if _, err = s.client.Do(ctx, "SET", slaConfigKey(cfg.AppID), string(payload)); err != nil {
		return err
	}
	if cfg.Enabled && strings.TrimSpace(cfg.URL) != "" {
		_, err = s.client.Do(ctx, "SADD", slaHealthAppsKey(), cfg.AppID)
	} else {
		_, err = s.client.Do(ctx, "SREM", slaHealthAppsKey(), cfg.AppID)
	}
	return err
}

func (s *RedisStore) GetSLAConfig(ctx context.Context, appID string, defaultTarget float64) (model.SLAConfig, error) {
	value, err := s.client.Do(ctx, "GET", slaConfigKey(appID))
	if err != nil {
		return model.SLAConfig{}, err
	}
	raw, ok := value.(string)
	if !ok || raw == "" {
		return defaultSLAHealthConfig(appID, defaultTarget, s.now()), nil
	}
	var cfg model.SLAConfig
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return model.SLAConfig{}, err
	}
	cfg.AppID = firstNonEmpty(cfg.AppID, appID)
	if cfg.Target <= 0 {
		cfg.Target = defaultTarget
	}
	return normalizeSLAHealthConfig(cfg, s.now()), nil
}

func (s *RedisStore) DeleteSLAConfig(ctx context.Context, appID string) error {
	if appID == "" {
		return fmt.Errorf("app_id is required")
	}
	if _, err := s.client.Do(ctx, "DEL", slaConfigKey(appID)); err != nil {
		return err
	}
	_, err := s.client.Do(ctx, "SREM", slaHealthAppsKey(), appID)
	return err
}

func (s *RedisStore) ListSLAHealthConfigs(ctx context.Context) ([]model.SLAConfig, error) {
	value, err := s.client.Do(ctx, "SMEMBERS", slaHealthAppsKey())
	if err != nil {
		return nil, err
	}
	appIDs := stringSlice(value)
	configs := make([]model.SLAConfig, 0, len(appIDs))
	for _, appID := range appIDs {
		cfg, err := s.GetSLAConfig(ctx, appID, 0.99)
		if err != nil {
			return nil, err
		}
		if cfg.Enabled && strings.TrimSpace(cfg.URL) != "" {
			configs = append(configs, cfg)
		}
	}
	return configs, nil
}

func (s *RedisStore) RecordSLAHealthCheck(ctx context.Context, sample model.SLAHealthSample) error {
	if sample.AppID == "" {
		return fmt.Errorf("app_id is required")
	}
	if sample.CheckedAt <= 0 {
		sample.CheckedAt = s.now().Unix()
	}
	minute := sample.CheckedAt - sample.CheckedAt%60
	bucketKey := slaHealthBucketKey(sample.AppID, minute)
	indexKey := slaHealthIndexKey(sample.AppID)
	successCount := "0"
	failureCount := "0"
	if sample.Success {
		successCount = "1"
	} else {
		failureCount = "1"
	}
	commands := [][]string{
		{"ZADD", indexKey, strconv.FormatInt(minute, 10), strconv.FormatInt(minute, 10)},
		{"EXPIRE", indexKey, strconv.Itoa(slaHealthTTLSeconds)},
		{"HINCRBY", bucketKey, "success_count", successCount},
		{"HINCRBY", bucketKey, "failure_count", failureCount},
		{"HINCRBYFLOAT", bucketKey, "latency_sum_ms", strconv.FormatFloat(sample.LatencyMs, 'f', -1, 64)},
		{"HSET", bucketKey,
			"last_status_code", strconv.Itoa(sample.StatusCode),
			"last_error_type", sample.ErrorType,
			"last_checked_at", strconv.FormatInt(sample.CheckedAt, 10),
		},
		{"EXPIRE", bucketKey, strconv.Itoa(slaHealthTTLSeconds)},
	}
	if !sample.Success {
		payload, err := json.Marshal(sample)
		if err != nil {
			return err
		}
		recentKey := slaHealthRecentFailuresKey(sample.AppID)
		commands = append(commands,
			[]string{"LPUSH", recentKey, string(payload)},
			[]string{"LTRIM", recentKey, "0", "19"},
			[]string{"EXPIRE", recentKey, strconv.Itoa(slaHealthTTLSeconds)},
		)
	}
	if batch, ok := s.client.(BatchCommandClient); ok {
		_, err := batch.DoBatch(ctx, commands...)
		return err
	}
	for _, command := range commands {
		if _, err := s.client.Do(ctx, command...); err != nil {
			return err
		}
	}
	return nil
}

func (s *RedisStore) GetSLAHealthAggregate(ctx context.Context, appID string, since, until time.Time) (model.SLAHealthAggregate, error) {
	minMinute := since.Unix() - since.Unix()%60
	maxMinute := until.Unix() - until.Unix()%60
	value, err := s.client.Do(ctx, "ZRANGEBYSCORE", slaHealthIndexKey(appID), strconv.FormatInt(minMinute, 10), strconv.FormatInt(maxMinute, 10))
	if err != nil {
		return model.SLAHealthAggregate{}, err
	}
	minutes := stringSlice(value)
	keys := make([]string, 0, len(minutes))
	for _, minute := range minutes {
		keys = append(keys, slaHealthBucketKey(appID, parseInt(minute)))
	}
	var aggregate model.SLAHealthAggregate
	err = s.forEachHGETALLBatch(ctx, keys, func(batchKeys []string, values []interface{}) error {
		for index := range batchKeys {
			bucket := slaHealthBucketFromHash(values[index])
			aggregate.SuccessChecks += bucket.SuccessChecks
			aggregate.FailureChecks += bucket.FailureChecks
			aggregate.LatencySumMs += bucket.LatencySumMs
			if bucket.LastCheckedAt >= aggregate.LastCheckedAt {
				aggregate.LastCheckedAt = bucket.LastCheckedAt
				aggregate.LastStatusCode = bucket.LastStatusCode
				aggregate.LastErrorType = bucket.LastErrorType
			}
		}
		return nil
	})
	if err != nil {
		return model.SLAHealthAggregate{}, err
	}
	aggregate.TotalChecks = aggregate.SuccessChecks + aggregate.FailureChecks
	if recent, err := s.latestSLAHealthFailure(ctx, appID); err != nil {
		return model.SLAHealthAggregate{}, err
	} else if recent.CheckedAt > 0 {
		aggregate.LastUnavailableAt = recent.CheckedAt
	}
	return aggregate, nil
}

func (s *RedisStore) latestSLAHealthFailure(ctx context.Context, appID string) (model.SLAHealthSample, error) {
	value, err := s.client.Do(ctx, "LRANGE", slaHealthRecentFailuresKey(appID), "0", "0")
	if err != nil {
		return model.SLAHealthSample{}, err
	}
	items := stringSlice(value)
	if len(items) == 0 || strings.TrimSpace(items[0]) == "" {
		return model.SLAHealthSample{}, nil
	}
	var sample model.SLAHealthSample
	if err := json.Unmarshal([]byte(items[0]), &sample); err != nil {
		return model.SLAHealthSample{}, nil
	}
	return sample, nil
}

func (s *RedisStore) SaveRouteGroupRules(ctx context.Context, appID string, rules []model.RouteGroupRule) error {
	if appID == "" {
		return fmt.Errorf("app_id is required")
	}
	payload, err := json.Marshal(rules)
	if err != nil {
		return err
	}
	_, err = s.client.Do(ctx, "SET", routeGroupRulesKey(appID), string(payload))
	return err
}

func (s *RedisStore) GetRouteGroupRules(ctx context.Context, appID string) ([]model.RouteGroupRule, error) {
	value, err := s.client.Do(ctx, "GET", routeGroupRulesKey(appID))
	if err != nil {
		return nil, err
	}
	raw, ok := value.(string)
	if !ok || raw == "" {
		return nil, nil
	}
	var rules []model.RouteGroupRule
	if err := json.Unmarshal([]byte(raw), &rules); err != nil {
		return nil, err
	}
	return rules, nil
}

func (s *RedisStore) GetAppPrometheusRoutes(ctx context.Context, appID string) ([]string, error) {
	value, err := s.client.Do(ctx, "SMEMBERS", appPrometheusRoutesKey(appID))
	if err != nil {
		return nil, err
	}
	return stringSlice(value), nil
}

func (s *RedisStore) GetPlatformPrometheusRoutes(ctx context.Context) ([]string, error) {
	value, err := s.client.Do(ctx, "SMEMBERS", platformPrometheusRoutesKey())
	if err != nil {
		return nil, err
	}
	return stringSlice(value), nil
}

func (s *RedisStore) ReplaceAppPrometheusRoutes(ctx context.Context, appID string, routes []string) error {
	if appID == "" {
		return fmt.Errorf("app_id is required")
	}
	key := appPrometheusRoutesKey(appID)
	if _, err := s.client.Do(ctx, "DEL", key); err != nil {
		return err
	}
	if len(routes) == 0 {
		return nil
	}
	args := append([]string{"SADD", key}, routes...)
	if _, err := s.client.Do(ctx, args...); err != nil {
		return err
	}
	platformArgs := append([]string{"SADD", platformPrometheusRoutesKey()}, routes...)
	_, err := s.client.Do(ctx, platformArgs...)
	return err
}

func routeGroupBucketKey(scope model.AggregateScope, window model.Window, metric model.RouteGroupMetric, bucketUnix int64) string {
	return fmt.Sprintf("nm:%s:%s:route-group:%s:bucket:%d", scope.RedisPart(), routeGroupBucketStorageWindow(window), sanitizeKeyPart(metric.RouteGroup), bucketUnix)
}

func routeGroupBucketIndexKey(scope model.AggregateScope) string {
	return fmt.Sprintf("nm:%s:route-group-buckets", scope.RedisPart())
}

func routeGroupBucketStorageWindow(_ model.Window) model.Window {
	return model.Window5m
}

func routeGroupSnapshotKey(scope model.AggregateScope, window model.Window, sortBy string) string {
	switch sortBy {
	case "errors":
		return fmt.Sprintf("nm:%s:%s:route-groups:error-top", scope.RedisPart(), window)
	case "latency":
		return fmt.Sprintf("nm:%s:%s:route-groups:latency-top", scope.RedisPart(), window)
	case "summary":
		return fmt.Sprintf("nm:%s:%s:route-groups:summary", scope.RedisPart(), window)
	default:
		return fmt.Sprintf("nm:%s:%s:route-groups:request-top", scope.RedisPart(), window)
	}
}

func routeGroupSnapshotMetaKey(scope model.AggregateScope, window model.Window, sortBy string) string {
	return routeGroupSnapshotKey(scope, window, sortBy) + ":meta"
}

func appTrafficSnapshotKey(scope model.AggregateScope, window model.Window, sortBy string) string {
	switch sortBy {
	case "errors":
		return fmt.Sprintf("nm:%s:%s:apps:error-top", scope.RedisPart(), window)
	case "latency":
		return fmt.Sprintf("nm:%s:%s:apps:latency-top", scope.RedisPart(), window)
	default:
		return fmt.Sprintf("nm:%s:%s:apps:throughput-top", scope.RedisPart(), window)
	}
}

func appTrafficSnapshotMetaKey(scope model.AggregateScope, window model.Window, sortBy string) string {
	return appTrafficSnapshotKey(scope, window, sortBy) + ":meta"
}

func scopeFromRedisPart(value string) model.AggregateScope {
	if value == "platform" {
		return model.AggregateScope{Kind: model.ScopePlatform}
	}
	parts := strings.SplitN(value, ":", 2)
	if len(parts) != 2 {
		return model.AggregateScope{Kind: model.ScopePlatform}
	}
	return model.AggregateScope{Kind: model.ScopeKind(parts[0]), ID: parts[1]}
}

func bucketUnixFromKey(key string) (int64, bool) {
	parts := strings.Split(key, ":bucket:")
	if len(parts) != 2 {
		return 0, false
	}
	value, err := strconv.ParseInt(parts[1], 10, 64)
	return value, err == nil
}

func bucketWindowBounds(now time.Time, window model.Window) (int64, int64) {
	minBucket := model.AlignBucket(now.Add(-window.Duration() + model.BucketSize))
	maxBucket := model.AlignBucket(now)
	return minBucket, maxBucket
}

func routeMappingKey(routeID string) string {
	return "nm:route:" + sanitizeKeyPart(routeID) + ":mapping"
}

func appAliasesKey(appID string) string {
	return "nm:app:" + sanitizeKeyPart(appID) + ":aliases"
}

func appCanonicalKey(appID string) string {
	return "nm:app:" + sanitizeKeyPart(appID) + ":canonical"
}

func appComponentsKey(appID string) string {
	return "nm:app:" + sanitizeKeyPart(appID) + ":components"
}

func slaConfigKey(appID string) string {
	return "nm:app:" + sanitizeKeyPart(appID) + ":sla-config"
}

func slaHealthAppsKey() string {
	return "nm:sla-health:apps"
}

func slaHealthIndexKey(appID string) string {
	return "nm:app:" + sanitizeKeyPart(appID) + ":sla-health:index"
}

func slaHealthBucketKey(appID string, unixMinute int64) string {
	return fmt.Sprintf("nm:app:%s:sla-health:bucket:%d", sanitizeKeyPart(appID), unixMinute)
}

func slaHealthRecentFailuresKey(appID string) string {
	return "nm:app:" + sanitizeKeyPart(appID) + ":sla-health:recent-failures"
}

func routeGroupRulesKey(appID string) string {
	return "nm:app:" + sanitizeKeyPart(appID) + ":route-group-rules"
}

func appPrometheusRoutesKey(appID string) string {
	return "nm:app:" + sanitizeKeyPart(appID) + ":prometheus-routes"
}

func platformPrometheusRoutesKey() string {
	return "nm:platform:prometheus-routes"
}

func sanitizeKeyPart(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "unknown"
	}
	replacer := strings.NewReplacer(" ", "_", "\n", "_", "\r", "_", ":", "_")
	return replacer.Replace(value)
}

func stringSlice(value interface{}) []string {
	values, ok := value.([]interface{})
	if !ok {
		return nil
	}
	result := make([]string, 0, len(values))
	for _, item := range values {
		if str, ok := item.(string); ok {
			result = append(result, str)
		}
	}
	return result
}

func metricFromHash(value interface{}) model.RouteGroupMetric {
	values, ok := value.([]interface{})
	if !ok {
		return model.RouteGroupMetric{}
	}
	fields := make(map[string]string)
	for i := 0; i+1 < len(values); i += 2 {
		key, _ := values[i].(string)
		val, _ := values[i+1].(string)
		fields[key] = val
	}
	return model.RouteGroupMetric{
		RouteGroup:         fields["route_group"],
		RequestCount:       parseInt(fields["request_count"]),
		ErrorCount:         parseInt(fields["error_count"]),
		UpstreamErrorCount: parseInt(fields["upstream_error_count"]),
		LatencySumMs:       parseFloat(fields["latency_sum_ms"]),
		LatencyCount:       parseInt(fields["latency_count"]),
		EgressBytes:        parseInt(fields["egress_bytes"]),
		TeamID:             fields["team_id"],
		TeamName:           fields["team_name"],
		TeamAlias:          fields["team_alias"],
		AppID:              fields["app_id"],
		Namespace:          fields["namespace"],
		RegionAppID:        fields["region_app_id"],
		AppName:            fields["app_name"],
		RegionName:         fields["region_name"],
		ComponentID:        fields["component_id"],
		ServiceAlias:       fields["service_alias"],
		ComponentName:      fields["component_name"],
	}
}

func slaHealthBucketFromHash(value interface{}) model.SLAHealthAggregate {
	values, ok := value.([]interface{})
	if !ok {
		return model.SLAHealthAggregate{}
	}
	fields := make(map[string]string)
	for i := 0; i+1 < len(values); i += 2 {
		key, _ := values[i].(string)
		val, _ := values[i+1].(string)
		fields[key] = val
	}
	return model.SLAHealthAggregate{
		SuccessChecks:  parseInt(fields["success_count"]),
		FailureChecks:  parseInt(fields["failure_count"]),
		LatencySumMs:   parseFloat(fields["latency_sum_ms"]),
		LastStatusCode: int(parseInt(fields["last_status_code"])),
		LastErrorType:  fields["last_error_type"],
		LastCheckedAt:  parseInt(fields["last_checked_at"]),
	}
}

func defaultSLAHealthConfig(appID string, target float64, now time.Time) model.SLAConfig {
	if target <= 0 {
		target = 0.99
	}
	return normalizeSLAHealthConfig(model.SLAConfig{
		AppID:  appID,
		Target: target,
	}, now)
}

func normalizeSLAHealthConfig(cfg model.SLAConfig, now time.Time) model.SLAConfig {
	cfg.URL = strings.TrimSpace(cfg.URL)
	cfg.Domain = strings.TrimSpace(cfg.Domain)
	cfg.Scheme = strings.ToLower(strings.TrimSpace(cfg.Scheme))
	cfg.Source = strings.TrimSpace(cfg.Source)
	if cfg.Target <= 0 {
		cfg.Target = 0.99
	}
	if cfg.IntervalSeconds <= 0 {
		cfg.IntervalSeconds = 10
	}
	if cfg.TimeoutSeconds <= 0 {
		cfg.TimeoutSeconds = 3
	}
	if cfg.SuccessStatusMin <= 0 {
		cfg.SuccessStatusMin = 200
	}
	if cfg.SuccessStatusMax <= 0 {
		cfg.SuccessStatusMax = 399
	}
	if cfg.UpdatedAt <= 0 {
		cfg.UpdatedAt = now.Unix()
	}
	cfg.Enabled = cfg.Enabled && cfg.URL != ""
	return cfg
}

func parseInt(value string) int64 {
	if value == "" {
		return 0
	}
	if strings.Contains(value, ".") {
		return int64(parseFloat(value))
	}
	parsed, _ := strconv.ParseInt(value, 10, 64)
	return parsed
}

func parseFloat(value string) float64 {
	parsed, _ := strconv.ParseFloat(value, 64)
	return parsed
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func mergeRouteGroupMetric(target *model.RouteGroupMetric, source model.RouteGroupMetric) {
	target.RequestCount += source.RequestCount
	target.ErrorCount += source.ErrorCount
	target.UpstreamErrorCount += source.UpstreamErrorCount
	target.LatencySumMs += source.LatencySumMs
	target.LatencyCount += source.LatencyCount
	target.EgressBytes += source.EgressBytes
	target.TeamID = firstNonEmpty(target.TeamID, source.TeamID)
	target.TeamName = firstNonEmpty(target.TeamName, source.TeamName)
	target.TeamAlias = firstNonEmpty(target.TeamAlias, source.TeamAlias)
	target.Namespace = firstNonEmpty(target.Namespace, source.Namespace)
	target.AppID = firstNonEmpty(target.AppID, source.AppID)
	target.RegionAppID = firstNonEmpty(target.RegionAppID, source.RegionAppID)
	target.AppName = firstNonEmpty(target.AppName, source.AppName)
	target.RegionName = firstNonEmpty(target.RegionName, source.RegionName)
	target.ComponentID = firstNonEmpty(target.ComponentID, source.ComponentID)
	target.ServiceAlias = firstNonEmpty(target.ServiceAlias, source.ServiceAlias)
	target.ComponentName = firstNonEmpty(target.ComponentName, source.ComponentName)
	target.RouteGroup = firstNonEmpty(target.RouteGroup, source.RouteGroup)
}

func appMetricBelongsToTeam(metric model.RouteGroupMetric, teamID string) bool {
	if teamID == "" {
		return true
	}
	return metric.TeamID == teamID || metric.TeamName == teamID || metric.Namespace == teamID
}

func appAggregateCacheKey(scope model.AggregateScope, window model.Window, endTime time.Time) string {
	return string(scope.Kind) + ":" + scope.ID + ":" + string(window) + ":" + strconv.FormatInt(endTime.Unix(), 10)
}

func truncateTime(value time.Time, interval time.Duration) time.Time {
	seconds := int64(interval / time.Second)
	if seconds <= 0 {
		return value
	}
	unix := value.Unix()
	return time.Unix(unix-unix%seconds, 0)
}

func componentAggregateCacheKey(appID string, window model.Window, endTime time.Time) string {
	return "component:" + appID + ":" + string(window) + ":" + strconv.FormatInt(endTime.Unix(), 10)
}

func (s *RedisStore) readAppAggregateCache(key string) (map[string]model.RouteGroupMetric, map[string]map[string]model.RouteGroupMetric, bool) {
	now := time.Now()
	s.aggregateMu.Lock()
	defer s.aggregateMu.Unlock()
	if s.appAggregateCache == nil {
		return nil, nil, false
	}
	entry, ok := s.appAggregateCache[key]
	if !ok || now.After(entry.expiresAt) {
		if ok {
			delete(s.appAggregateCache, key)
		}
		return nil, nil, false
	}
	return cloneRouteGroupMetricMap(entry.metrics), cloneNestedRouteGroupMetricMap(entry.routeMetrics), true
}

func (s *RedisStore) readComponentAggregateCache(key string) (map[string]model.RouteGroupMetric, bool) {
	now := time.Now()
	s.aggregateMu.Lock()
	defer s.aggregateMu.Unlock()
	if s.componentCache == nil {
		return nil, false
	}
	entry, ok := s.componentCache[key]
	if !ok || now.After(entry.expiresAt) {
		if ok {
			delete(s.componentCache, key)
		}
		return nil, false
	}
	return cloneRouteGroupMetricMap(entry.metrics), true
}

func (s *RedisStore) beginAppAggregateCall(key string) (*appAggregateCall, bool) {
	s.aggregateMu.Lock()
	defer s.aggregateMu.Unlock()
	if s.appAggregateInflight == nil {
		s.appAggregateInflight = make(map[string]*appAggregateCall)
	}
	if call := s.appAggregateInflight[key]; call != nil {
		return call, false
	}
	call := &appAggregateCall{}
	call.wg.Add(1)
	s.appAggregateInflight[key] = call
	return call, true
}

func (s *RedisStore) beginComponentAggregateCall(key string) (*componentAggregateCall, bool) {
	s.aggregateMu.Lock()
	defer s.aggregateMu.Unlock()
	if s.componentInflight == nil {
		s.componentInflight = make(map[string]*componentAggregateCall)
	}
	if call := s.componentInflight[key]; call != nil {
		return call, false
	}
	call := &componentAggregateCall{}
	call.wg.Add(1)
	s.componentInflight[key] = call
	return call, true
}

func (s *RedisStore) finishAppAggregateCall(key string, call *appAggregateCall, metrics map[string]model.RouteGroupMetric, routeMetrics map[string]map[string]model.RouteGroupMetric, err error) {
	call.metrics = cloneRouteGroupMetricMap(metrics)
	call.routeMetrics = cloneNestedRouteGroupMetricMap(routeMetrics)
	call.err = err
	s.aggregateMu.Lock()
	if s.appAggregateInflight != nil {
		delete(s.appAggregateInflight, key)
	}
	if err == nil {
		now := time.Now()
		s.pruneAggregateCachesLocked(now)
		if s.appAggregateCache == nil {
			s.appAggregateCache = make(map[string]appAggregateCacheEntry)
		}
		s.appAggregateCache[key] = appAggregateCacheEntry{
			expiresAt:    now.Add(appTrafficAggregationCacheTTL),
			metrics:      cloneRouteGroupMetricMap(metrics),
			routeMetrics: cloneNestedRouteGroupMetricMap(routeMetrics),
		}
	}
	s.aggregateMu.Unlock()
	call.wg.Done()
}

func (s *RedisStore) finishComponentAggregateCall(key string, call *componentAggregateCall, metrics map[string]model.RouteGroupMetric, err error) {
	call.metrics = cloneRouteGroupMetricMap(metrics)
	call.err = err
	s.aggregateMu.Lock()
	if s.componentInflight != nil {
		delete(s.componentInflight, key)
	}
	if err == nil {
		now := time.Now()
		s.pruneAggregateCachesLocked(now)
		if s.componentCache == nil {
			s.componentCache = make(map[string]componentAggregateCacheEntry)
		}
		s.componentCache[key] = componentAggregateCacheEntry{
			expiresAt: now.Add(appTrafficAggregationCacheTTL),
			metrics:   cloneRouteGroupMetricMap(metrics),
		}
	}
	s.aggregateMu.Unlock()
	call.wg.Done()
}

func (s *RedisStore) pruneAggregateCachesLocked(now time.Time) {
	for key, entry := range s.appAggregateCache {
		if now.After(entry.expiresAt) {
			delete(s.appAggregateCache, key)
		}
	}
	for key, entry := range s.componentCache {
		if now.After(entry.expiresAt) {
			delete(s.componentCache, key)
		}
	}
}

func cloneRouteGroupMetricMap(source map[string]model.RouteGroupMetric) map[string]model.RouteGroupMetric {
	if len(source) == 0 {
		return map[string]model.RouteGroupMetric{}
	}
	cloned := make(map[string]model.RouteGroupMetric, len(source))
	for key, value := range source {
		cloned[key] = value
	}
	return cloned
}

func cloneNestedRouteGroupMetricMap(source map[string]map[string]model.RouteGroupMetric) map[string]map[string]model.RouteGroupMetric {
	if len(source) == 0 {
		return map[string]map[string]model.RouteGroupMetric{}
	}
	cloned := make(map[string]map[string]model.RouteGroupMetric, len(source))
	for appID, routes := range source {
		cloned[appID] = cloneRouteGroupMetricMap(routes)
	}
	return cloned
}

func (s *RedisStore) appScopes(ctx context.Context, appID string) ([]model.AggregateScope, error) {
	seen := map[string]struct{}{}
	ids := make([]string, 0, 2)
	add := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" {
			return
		}
		if _, ok := seen[value]; ok {
			return
		}
		seen[value] = struct{}{}
		ids = append(ids, value)
	}
	add(appID)
	canonicalValue, err := s.client.Do(ctx, "GET", appCanonicalKey(appID))
	if err != nil {
		return nil, err
	}
	canonicalAppID := appID
	if canonical, ok := canonicalValue.(string); ok {
		canonical = strings.TrimSpace(canonical)
		if canonical != "" {
			canonicalAppID = canonical
			add(canonical)
		}
	}
	aliasOwners := []string{appID}
	if canonicalAppID != appID {
		aliasOwners = append(aliasOwners, canonicalAppID)
	}
	for _, owner := range aliasOwners {
		aliasesValue, err := s.client.Do(ctx, "SMEMBERS", appAliasesKey(owner))
		if err != nil {
			return nil, err
		}
		for _, alias := range stringSlice(aliasesValue) {
			alias = strings.TrimSpace(alias)
			if alias == "" {
				continue
			}
			aliasCanonical, err := s.canonicalAppIDForID(ctx, alias)
			if err != nil {
				return nil, err
			}
			if aliasCanonical != alias && aliasCanonical != canonicalAppID {
				continue
			}
			add(alias)
		}
	}
	scopes := make([]model.AggregateScope, 0, len(ids))
	for _, id := range ids {
		scopes = append(scopes, model.AggregateScope{Kind: model.ScopeApp, ID: id})
	}
	return scopes, nil
}

func appScopeIDSet(scopes []model.AggregateScope) map[string]struct{} {
	ids := make(map[string]struct{}, len(scopes))
	for _, scope := range scopes {
		id := strings.TrimSpace(scope.ID)
		if id == "" {
			continue
		}
		ids[id] = struct{}{}
	}
	return ids
}

func routeGroupMetricBelongsToAppScopeIDs(metric model.RouteGroupMetric, appScopeIDs map[string]struct{}) bool {
	regionAppID := strings.TrimSpace(metric.RegionAppID)
	if regionAppID != "" && regionAppID != "unknown_app" {
		if _, ok := appScopeIDs[regionAppID]; ok {
			return true
		}
		if isLikelyRegionAppID(regionAppID) {
			return false
		}
	}
	appID := strings.TrimSpace(metric.AppID)
	if appID == "" || appID == "unknown_app" {
		return false
	}
	_, ok := appScopeIDs[appID]
	return ok
}

func (s *RedisStore) canonicalAppID(ctx context.Context, metric model.RouteGroupMetric) (string, error) {
	regionAppID := strings.TrimSpace(metric.RegionAppID)
	appID := strings.TrimSpace(metric.AppID)
	if regionAppID != "" {
		canonicalRegionAppID, err := s.canonicalAppIDForID(ctx, regionAppID)
		if err != nil {
			return "", err
		}
		if canonicalRegionAppID != "" && canonicalRegionAppID != regionAppID {
			return canonicalRegionAppID, nil
		}
		if appID != "" && appID != regionAppID {
			return appID, nil
		}
	}
	return s.canonicalAppIDForID(ctx, appID)
}

func (s *RedisStore) logAppTrafficSnapshotMiss(scope model.AggregateScope, window model.Window, sortBy string, limit int, hasEndTime bool, elapsed time.Duration) {
	if s.logger == nil {
		return
	}
	s.logger.WithFields(logrus.Fields{
		"scope_kind":         scope.Kind,
		"scope_id":           scope.ID,
		"window":             window,
		"sort_by":            sortBy,
		"limit":              limit,
		"has_end_time":       hasEndTime,
		"snapshot_lookup_ms": durationMillis(elapsed),
	}).Warn("app traffic snapshot missed, using live aggregation")
}

func (s *RedisStore) logComponentSummaryAggregation(appID string, window model.Window, endTime time.Time, path string, scannedComponentScopes, itemCount int, elapsed time.Duration) {
	if s.logger == nil || elapsed < componentSummaryAggregationSlowThreshold {
		return
	}
	s.logger.WithFields(logrus.Fields{
		"app_id":                   appID,
		"window":                   window,
		"end_time_unix":            endTime.Unix(),
		"path":                     path,
		"scanned_component_scopes": scannedComponentScopes,
		"item_count":               itemCount,
		"elapsed_ms":               durationMillis(elapsed),
	}).Warn("redis app component summary diagnostics")
}

func (s *RedisStore) logAppTrafficAggregationDiagnostics(d appTrafficAggregationDiagnostic) {
	if s.logger == nil {
		return
	}
	if d.aggregateElapsed < appTrafficAggregationSlowThreshold && d.filteredKeyCount < 1000 && len(d.unresolvedAppIDs) == 0 {
		return
	}
	fields := logrus.Fields{
		"scope_kind":             d.scope.Kind,
		"scope_id":               d.scope.ID,
		"window":                 d.window,
		"end_time_unix":          d.endTime.Unix(),
		"min_bucket":             d.minBucket,
		"max_bucket":             d.maxBucket,
		"raw_bucket_key_count":   d.rawKeyCount,
		"filtered_bucket_count":  d.filteredKeyCount,
		"app_count":              d.appCount,
		"route_count":            d.routeCount,
		"zrange_ms":              durationMillis(d.zrangeElapsed),
		"hgetall_ms":             durationMillis(d.hgetallElapsed),
		"canonical_lookup_count": d.canonicalCalls,
		"canonical_lookup_ms":    durationMillis(d.canonicalElapsed),
		"aggregate_ms":           durationMillis(d.aggregateElapsed),
	}
	if len(d.unresolvedAppIDs) > 0 {
		fields["unresolved_region_app_id_count"] = len(d.unresolvedAppIDs)
		fields["unresolved_region_app_ids"] = strings.Join(sampleStringSet(d.unresolvedAppIDs, 5), ",")
	}
	s.logger.WithFields(fields).Warn("redis app traffic aggregation diagnostics")
}

func (s *RedisStore) logUnresolvedRegionAppIDs(scope model.AggregateScope, window model.Window, endTime time.Time, appIDs map[string]struct{}) {
	if s.logger == nil || len(appIDs) == 0 {
		return
	}
	s.logger.WithFields(logrus.Fields{
		"scope_kind":                     scope.Kind,
		"scope_id":                       scope.ID,
		"window":                         window,
		"end_time_unix":                  endTime.Unix(),
		"unresolved_region_app_id_count": len(appIDs),
		"unresolved_region_app_ids":      strings.Join(sampleStringSet(appIDs, 5), ","),
	}).Warn("skipped unresolved region app ids in app traffic aggregation")
}

func (s *RedisStore) filterUnresolvedAppTrafficSnapshotItems(scope model.AggregateScope, window model.Window, sortBy string, items []model.AppTrafficItem) []model.AppTrafficItem {
	if len(items) == 0 {
		return items
	}
	filtered := make([]model.AppTrafficItem, 0, len(items))
	unresolved := make(map[string]struct{})
	for _, item := range items {
		if isLikelyRegionAppID(item.AppID) && (item.RegionAppID == "" || item.RegionAppID == item.AppID) {
			addUnresolvedAppID(unresolved, item.AppID, item.RegionAppID)
			continue
		}
		filtered = append(filtered, item)
	}
	if s.logger != nil && len(unresolved) > 0 {
		s.logger.WithFields(logrus.Fields{
			"scope_kind":                     scope.Kind,
			"scope_id":                       scope.ID,
			"window":                         window,
			"sort_by":                        sortBy,
			"unresolved_region_app_id_count": len(unresolved),
			"unresolved_region_app_ids":      strings.Join(sampleStringSet(unresolved, 5), ","),
		}).Warn("filtered unresolved region app ids from app traffic snapshot")
	}
	return filtered
}

func countAppRouteMetrics(routeMetrics map[string]map[string]model.RouteGroupMetric) int {
	count := 0
	for _, routes := range routeMetrics {
		count += len(routes)
	}
	return count
}

func durationMillis(value time.Duration) int64 {
	return value.Milliseconds()
}

func isUnresolvedRegionAppID(metric model.RouteGroupMetric, canonicalAppID string) bool {
	if !isLikelyRegionAppID(canonicalAppID) {
		return false
	}
	regionAppID := firstNonEmpty(metric.RegionAppID, metric.AppID)
	return regionAppID == "" || regionAppID == canonicalAppID
}

func isLikelyRegionAppID(value string) bool {
	value = strings.TrimSpace(value)
	if len(value) != 32 {
		return false
	}
	for _, ch := range value {
		if (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F') {
			continue
		}
		return false
	}
	return true
}

func addUnresolvedAppID(target map[string]struct{}, values ...string) {
	for _, value := range values {
		value = strings.TrimSpace(value)
		if isLikelyRegionAppID(value) {
			target[value] = struct{}{}
		}
	}
}

func sampleStringSet(values map[string]struct{}, limit int) []string {
	if limit <= 0 {
		limit = len(values)
	}
	result := make([]string, 0, len(values))
	for value := range values {
		result = append(result, value)
	}
	sort.Strings(result)
	if len(result) > limit {
		result = result[:limit]
	}
	return result
}

func (s *RedisStore) canonicalAppIDForID(ctx context.Context, appID string) (string, error) {
	appID = strings.TrimSpace(appID)
	if appID == "" {
		return "", nil
	}
	mappings, err := s.resolveCanonicalAppIDs(ctx, []string{appID})
	if err != nil {
		return "", err
	}
	return firstNonEmpty(mappings[appID], appID), nil
}

func (s *RedisStore) resolveCanonicalAppIDs(ctx context.Context, appIDs []string) (map[string]string, error) {
	resolved := make(map[string]string, len(appIDs))
	missing := make([]string, 0, len(appIDs))
	now := time.Now()
	s.aggregateMu.Lock()
	if s.canonicalCache == nil {
		s.canonicalCache = make(map[string]canonicalAppCacheEntry)
	}
	for _, appID := range appIDs {
		appID = strings.TrimSpace(appID)
		if appID == "" {
			continue
		}
		entry, ok := s.canonicalCache[appID]
		if ok && now.Before(entry.expiresAt) {
			resolved[appID] = entry.canonical
			continue
		}
		if ok {
			delete(s.canonicalCache, appID)
		}
		missing = append(missing, appID)
	}
	s.aggregateMu.Unlock()
	if len(missing) == 0 {
		return resolved, nil
	}

	args := make([]string, 1, len(missing)+1)
	args[0] = "MGET"
	for _, appID := range missing {
		args = append(args, appCanonicalKey(appID))
	}
	value, err := s.client.Do(ctx, args...)
	if err != nil {
		return nil, err
	}
	values := interfaceSlice(value)
	expiresAt := now.Add(canonicalAppCacheTTL)
	s.aggregateMu.Lock()
	for index, appID := range missing {
		canonical := appID
		if index < len(values) {
			if candidate, ok := values[index].(string); ok && strings.TrimSpace(candidate) != "" {
				canonical = strings.TrimSpace(candidate)
			}
		}
		resolved[appID] = canonical
		s.canonicalCache[appID] = canonicalAppCacheEntry{canonical: canonical, expiresAt: expiresAt}
	}
	s.aggregateMu.Unlock()
	return resolved, nil
}

func canonicalAppIDFromMappings(metric model.RouteGroupMetric, mappings map[string]string) string {
	regionAppID := strings.TrimSpace(metric.RegionAppID)
	appID := strings.TrimSpace(metric.AppID)
	if regionAppID != "" {
		canonicalRegionAppID := firstNonEmpty(mappings[regionAppID], regionAppID)
		if canonicalRegionAppID != regionAppID {
			return canonicalRegionAppID
		}
		if appID != "" && appID != regionAppID {
			return appID
		}
	}
	return firstNonEmpty(mappings[appID], appID)
}

func interfaceSlice(value interface{}) []interface{} {
	if values, ok := value.([]interface{}); ok {
		return values
	}
	return nil
}

func alternateRegionAppID(metric model.RouteGroupMetric, appID string) string {
	if metric.RegionAppID != "" {
		return metric.RegionAppID
	}
	if metric.AppID != "" && metric.AppID != appID {
		return metric.AppID
	}
	return ""
}

func alternateRegionAppIDFromItem(item model.RouteGroupItem, appID string) string {
	if item.RegionAppID != "" {
		return item.RegionAppID
	}
	if item.AppID != "" && item.AppID != appID {
		return item.AppID
	}
	return ""
}

func sortRouteGroupItems(items []model.RouteGroupItem, sortBy string) {
	sort.Slice(items, func(i, j int) bool {
		switch sortBy {
		case "latency":
			return items[i].AvgLatencyMs > items[j].AvgLatencyMs
		case "errors":
			if items[i].ErrorCount == items[j].ErrorCount {
				return items[i].ErrorRate > items[j].ErrorRate
			}
			return items[i].ErrorCount > items[j].ErrorCount
		default:
			return items[i].RequestCount > items[j].RequestCount
		}
	})
}

func sortAppTrafficItems(items []model.AppTrafficItem, sortBy string) {
	sort.Slice(items, func(i, j int) bool {
		switch sortBy {
		case "latency":
			return items[i].AvgLatencyMs > items[j].AvgLatencyMs
		case "errors":
			if items[i].ErrorCount == items[j].ErrorCount {
				return items[i].ErrorRate > items[j].ErrorRate
			}
			return items[i].ErrorCount > items[j].ErrorCount
		default:
			return items[i].ThroughputPerSecond > items[j].ThroughputPerSecond
		}
	})
}

func topErrorRouteGroup(routes map[string]model.RouteGroupMetric) model.RouteGroupMetric {
	var top model.RouteGroupMetric
	for _, route := range routes {
		if route.ErrorCount > top.ErrorCount {
			top = route
			continue
		}
		if route.ErrorCount == top.ErrorCount && route.ErrorRate() > top.ErrorRate() {
			top = route
		}
	}
	return top
}

func topLatencyRouteGroup(routes map[string]model.RouteGroupMetric) model.RouteGroupMetric {
	var top model.RouteGroupMetric
	for _, route := range routes {
		if route.AvgLatencyMs() > top.AvgLatencyMs() {
			top = route
			continue
		}
		if route.AvgLatencyMs() == top.AvgLatencyMs() && route.RequestCount > top.RequestCount {
			top = route
		}
	}
	return top
}
