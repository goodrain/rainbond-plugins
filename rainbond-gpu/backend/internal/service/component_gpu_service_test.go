package service

import (
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rainbond/rainbond-gpu/internal/database"
	"github.com/rainbond/rainbond-gpu/internal/models"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func newComponentGPUServiceTestDB(t *testing.T) *gorm.DB {
	t.Helper()

	dsn := fmt.Sprintf("file:%s-%d?mode=memory&cache=shared", t.Name(), time.Now().UnixNano())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open test database: %v", err)
	}
	if err := db.AutoMigrate(&models.ComponentGPUConfig{}); err != nil {
		t.Fatalf("migrate test database: %v", err)
	}

	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("get test database connection: %v", err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() {
		if err := sqlDB.Close(); err != nil {
			t.Errorf("close test database: %v", err)
		}
	})

	return db
}

func TestComponentGPUServiceLoadCache(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	seed := []models.ComponentGPUConfig{
		{ServiceID: "service-b", GPUCount: 2, GPUMemory: 8192, GPUType: "nvidia.com/vgpu"},
		{ServiceID: "service-a", GPUCount: 1, GPUMemory: 4096, GPUType: "nvidia.com/vgpu"},
	}
	if err := db.Create(&seed).Error; err != nil {
		t.Fatalf("seed configs: %v", err)
	}

	cache := NewComponentGPUConfigCache()
	componentService := NewComponentGPUServiceWithDB(db, cache)
	if componentService.Cache() != cache {
		t.Fatal("service must expose the injected cache")
	}
	if err := componentService.LoadCache(); err != nil {
		t.Fatalf("load cache: %v", err)
	}

	if !cache.Ready() {
		t.Fatal("cache must be ready after successful preload")
	}
	for _, expected := range seed {
		actual, found := cache.Get(expected.ServiceID)
		if !found {
			t.Fatalf("missing cached config for %s", expected.ServiceID)
		}
		if actual.GPUCount != expected.GPUCount || actual.GPUMemory != expected.GPUMemory {
			t.Fatalf("unexpected cached config for %s: %#v", expected.ServiceID, actual)
		}
	}
}

func TestComponentGPUServiceWritesThroughCache(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll(nil)
	componentService := NewComponentGPUServiceWithDB(db, cache)

	created, err := componentService.CreateConfig(&models.ComponentGPUConfigCreateRequest{
		ServiceID:   "service-a",
		GPUCount:    1,
		GPUMemory:   4096,
		GPUType:     "nvidia.com/vgpu",
		Description: "created",
	})
	if err != nil {
		t.Fatalf("create config: %v", err)
	}
	cached, found := cache.Get(created.ServiceID)
	if !found || cached.ID != created.ID || cached.GPUCount != created.GPUCount {
		t.Fatalf("created config was not written through: %#v, found=%v", cached, found)
	}

	updatedCount := 2
	updatedMemory := int64(8192)
	updatedDescription := "updated"
	updated, err := componentService.UpdateConfig(created.ServiceID, &models.ComponentGPUConfigUpdateRequest{
		GPUCount:    &updatedCount,
		GPUMemory:   &updatedMemory,
		Description: &updatedDescription,
	})
	if err != nil {
		t.Fatalf("update config: %v", err)
	}
	cached, found = cache.Get(created.ServiceID)
	if !found || cached.GPUCount != updated.GPUCount || cached.GPUMemory != updated.GPUMemory || cached.Description != updated.Description {
		t.Fatalf("updated config was not written through: %#v, found=%v", cached, found)
	}

	if err := componentService.DeleteConfig(created.ServiceID); err != nil {
		t.Fatalf("delete config: %v", err)
	}
	if _, found := cache.Get(created.ServiceID); found {
		t.Fatal("deleted config remains in cache")
	}
}

func TestComponentGPUServiceDoesNotCacheFailedWrite(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	existing := models.ComponentGPUConfig{
		ServiceID:   "service-a",
		GPUCount:    1,
		GPUType:     "nvidia.com/gpu",
		Description: "existing",
	}
	if err := db.Create(&existing).Error; err != nil {
		t.Fatalf("seed existing config: %v", err)
	}

	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll([]models.ComponentGPUConfig{existing})
	componentService := NewComponentGPUServiceWithDB(db, cache)

	_, err := componentService.CreateConfig(&models.ComponentGPUConfigCreateRequest{
		ServiceID:   existing.ServiceID,
		GPUCount:    99,
		GPUType:     "nvidia.com/gpu",
		Description: "must not be cached",
	})
	if err == nil {
		t.Fatal("expected duplicate service_id create to fail")
	}

	cached, found := cache.Get(existing.ServiceID)
	if !found {
		t.Fatal("failed create must not delete the existing cached config")
	}
	if cached.GPUCount != existing.GPUCount || cached.Description != existing.Description {
		t.Fatalf("failed create changed cache: %#v", cached)
	}
}

func TestComponentGPUServiceReadsConfigs(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	seed := []models.ComponentGPUConfig{
		{ServiceID: "service-b", GPUCount: 2},
		{ServiceID: "service-a", GPUCount: 1},
	}
	if err := db.Create(&seed).Error; err != nil {
		t.Fatalf("seed configs: %v", err)
	}

	componentService := NewComponentGPUServiceWithDB(db, nil)
	config, err := componentService.GetConfig("service-a")
	if err != nil {
		t.Fatalf("get config: %v", err)
	}
	if config.ServiceID != "service-a" || config.GPUCount != 1 {
		t.Fatalf("unexpected config: %#v", config)
	}
	if _, err := componentService.GetConfig("missing"); err == nil {
		t.Fatal("expected missing config lookup to fail")
	}

	configs, err := componentService.ListConfigs()
	if err != nil {
		t.Fatalf("list configs: %v", err)
	}
	if len(configs) != 2 || configs[0].ServiceID != "service-a" || configs[1].ServiceID != "service-b" {
		t.Fatalf("configs are not ordered by service_id: %#v", configs)
	}
}

func TestComponentGPUServiceUpdatesAllFieldsAndHandlesMissingConfigs(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	existing := models.ComponentGPUConfig{ServiceID: "service-a", GPUCount: 1}
	if err := db.Create(&existing).Error; err != nil {
		t.Fatalf("seed config: %v", err)
	}

	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll([]models.ComponentGPUConfig{existing})
	componentService := NewComponentGPUServiceWithDB(db, cache)

	gpuCount := 3
	gpuMemory := int64(12288)
	gpuType := "nvidia.com/gpu"
	exclusiveMode := true
	description := "all fields updated"
	updated, err := componentService.UpdateConfig(existing.ServiceID, &models.ComponentGPUConfigUpdateRequest{
		GPUCount:      &gpuCount,
		GPUMemory:     &gpuMemory,
		GPUType:       &gpuType,
		ExclusiveMode: &exclusiveMode,
		Description:   &description,
		UpdatedBy:     "tester",
	})
	if err != nil {
		t.Fatalf("update all fields: %v", err)
	}
	if updated.GPUCount != gpuCount || updated.GPUMemory != gpuMemory || updated.GPUType != gpuType || !updated.ExclusiveMode || updated.Description != description || updated.UpdatedBy != "tester" {
		t.Fatalf("unexpected updated config: %#v", updated)
	}
	cached, found := cache.Get(existing.ServiceID)
	if !found || cached.UpdatedBy != "tester" || cached.GPUType != gpuType {
		t.Fatalf("all-field update was not written through: %#v, found=%v", cached, found)
	}

	if _, err := componentService.UpdateConfig("missing", &models.ComponentGPUConfigUpdateRequest{}); err == nil {
		t.Fatal("expected missing config update to fail")
	}
	if err := componentService.DeleteConfig("missing"); err == nil {
		t.Fatal("expected missing config delete to fail")
	}
}

func TestComponentGPUServiceLoadCacheFailureDoesNotMarkReady(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("get database connection: %v", err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatalf("close database: %v", err)
	}

	cache := NewComponentGPUConfigCache()
	componentService := NewComponentGPUServiceWithDB(db, cache)
	if err := componentService.LoadCache(); err == nil {
		t.Fatal("expected preload from closed database to fail")
	}
	if cache.Ready() {
		t.Fatal("failed preload must not mark cache ready")
	}
}

func TestComponentGPUConfigValidate(t *testing.T) {
	tests := []struct {
		name   string
		config models.ComponentGPUConfig
		valid  bool
	}{
		{name: "zero config", config: models.ComponentGPUConfig{}, valid: true},
		{name: "negative count", config: models.ComponentGPUConfig{GPUCount: -1}},
		{name: "negative memory", config: models.ComponentGPUConfig{GPUMemory: -1}},
		{name: "count without type", config: models.ComponentGPUConfig{GPUCount: 1}},
		{name: "memory without type", config: models.ComponentGPUConfig{GPUMemory: 1}},
		{name: "unsupported type", config: models.ComponentGPUConfig{GPUType: "cpu", GPUCount: 1}},
	}
	for _, gpuType := range []string{
		"nvidia.com/gpu",
		"nvidia.com/vgpu",
		"cambricon.com/vmlu",
		"hygon.com/dcunum",
		"amd.com/gpu",
		"huawei.com/npu",
		"iluvatar.ai/vgpu",
	} {
		tests = append(tests, struct {
			name   string
			config models.ComponentGPUConfig
			valid  bool
		}{name: gpuType, config: models.ComponentGPUConfig{GPUType: gpuType, GPUCount: 1}, valid: true})
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := test.config.Validate()
			if test.valid && err != nil {
				t.Fatalf("Validate() error = %v", err)
			}
			if !test.valid && !errors.Is(err, models.ErrInvalidComponentGPUConfig) {
				t.Fatalf("Validate() error = %v, want validation error", err)
			}
		})
	}
}

func TestComponentGPUServiceRejectsInvalidCreateBeforeWriteAndCache(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll(nil)
	componentService := NewComponentGPUServiceWithDB(db, cache)

	_, err := componentService.CreateConfig(&models.ComponentGPUConfigCreateRequest{
		ServiceID: "service-a",
		GPUCount:  1,
	})
	if !errors.Is(err, models.ErrInvalidComponentGPUConfig) {
		t.Fatalf("CreateConfig() error = %v, want validation error", err)
	}
	var count int64
	if err := db.Model(&models.ComponentGPUConfig{}).Count(&count).Error; err != nil {
		t.Fatalf("count configs: %v", err)
	}
	if count != 0 {
		t.Fatalf("invalid create persisted %d configs", count)
	}
	if _, found := cache.Get("service-a"); found {
		t.Fatal("invalid create entered cache")
	}
}

func TestComponentGPUServiceInvalidUpdateRollsBackAndKeepsCache(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	existing := models.ComponentGPUConfig{
		ServiceID: "service-a",
		GPUCount:  1,
		GPUType:   "nvidia.com/gpu",
	}
	if err := db.Create(&existing).Error; err != nil {
		t.Fatalf("seed config: %v", err)
	}
	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll([]models.ComponentGPUConfig{existing})
	componentService := NewComponentGPUServiceWithDB(db, cache)

	unsupportedType := "cpu"
	_, err := componentService.UpdateConfig(existing.ServiceID, &models.ComponentGPUConfigUpdateRequest{
		GPUType: &unsupportedType,
	})
	if !errors.Is(err, models.ErrInvalidComponentGPUConfig) {
		t.Fatalf("UpdateConfig() error = %v, want validation error", err)
	}

	var persisted models.ComponentGPUConfig
	if err := db.Where("service_id = ?", existing.ServiceID).First(&persisted).Error; err != nil {
		t.Fatalf("read persisted config: %v", err)
	}
	if persisted.GPUType != existing.GPUType || persisted.GPUCount != existing.GPUCount {
		t.Fatalf("invalid update changed database: %#v", persisted)
	}
	cached, found := cache.Get(existing.ServiceID)
	if !found || cached.GPUType != existing.GPUType || cached.GPUCount != existing.GPUCount {
		t.Fatalf("invalid update changed cache: %#v, found=%v", cached, found)
	}
}

func TestComponentGPUServiceLoadCacheRejectsInvalidPersistedConfig(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	invalid := models.ComponentGPUConfig{ServiceID: "invalid", GPUCount: 1}
	if err := db.Create(&invalid).Error; err != nil {
		t.Fatalf("seed invalid config: %v", err)
	}
	existing := models.ComponentGPUConfig{ServiceID: "existing", GPUType: "nvidia.com/gpu", GPUCount: 1}
	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll([]models.ComponentGPUConfig{existing})
	componentService := NewComponentGPUServiceWithDB(db, cache)

	err := componentService.LoadCache()
	if !errors.Is(err, models.ErrInvalidComponentGPUConfig) {
		t.Fatalf("LoadCache() error = %v, want validation error", err)
	}
	if _, found := cache.Get(invalid.ServiceID); found {
		t.Fatal("invalid persisted config entered cache")
	}
	if cached, found := cache.Get(existing.ServiceID); !found || cached.GPUType != existing.GPUType {
		t.Fatalf("failed preload changed existing cache: %#v, found=%v", cached, found)
	}
}

func TestNewComponentGPUServiceRemainsBackwardCompatible(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	previousDB := database.DB
	database.DB = db
	t.Cleanup(func() {
		database.DB = previousDB
	})

	componentService := NewComponentGPUService()
	if componentService == nil || componentService.Cache() == nil {
		t.Fatal("legacy constructor must return a service with a cache")
	}
	if componentService.Cache().Ready() {
		t.Fatal("legacy constructor must not mark cache ready before preload")
	}
}

type componentGPUUpdateResult struct {
	config *models.ComponentGPUConfig
	err    error
}

func TestComponentGPUServiceConcurrentUpdatesKeepCacheConsistent(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	allowConcurrentComponentGPUServiceTestConnections(t, db)
	existing := models.ComponentGPUConfig{ServiceID: "service-a", GPUCount: 1, GPUType: "nvidia.com/gpu"}
	if err := db.Create(&existing).Error; err != nil {
		t.Fatalf("seed config: %v", err)
	}

	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll([]models.ComponentGPUConfig{existing})
	componentService := NewComponentGPUServiceWithDB(db, cache)

	firstReloaded := make(chan struct{})
	releaseFirst := make(chan struct{})
	secondReloaded := make(chan struct{})
	releaseSecond := make(chan struct{})
	var queryCount atomic.Int32
	callbackName := "test:block_concurrent_update_reloads"
	if err := db.Callback().Query().After("gorm:query").Register(callbackName, func(_ *gorm.DB) {
		switch queryCount.Add(1) {
		case 2:
			close(firstReloaded)
			<-releaseFirst
		case 4:
			close(secondReloaded)
			<-releaseSecond
		}
	}); err != nil {
		t.Fatalf("register query callback: %v", err)
	}

	firstCount := 2
	firstResults := make(chan componentGPUUpdateResult, 1)
	go func() {
		config, err := componentService.UpdateConfig(existing.ServiceID, &models.ComponentGPUConfigUpdateRequest{
			GPUCount:  &firstCount,
			UpdatedBy: "first",
		})
		firstResults <- componentGPUUpdateResult{config: config, err: err}
	}()
	waitForComponentGPUServiceTestSignal(t, firstReloaded, "first update reload")

	secondCount := 3
	secondResults := make(chan componentGPUUpdateResult, 1)
	go func() {
		config, err := componentService.UpdateConfig(existing.ServiceID, &models.ComponentGPUConfigUpdateRequest{
			GPUCount:  &secondCount,
			UpdatedBy: "second",
		})
		secondResults <- componentGPUUpdateResult{config: config, err: err}
	}()

	select {
	case <-secondReloaded:
		close(releaseSecond)
		assertComponentGPUUpdateSucceeded(t, secondResults, "second update")
		close(releaseFirst)
		assertComponentGPUUpdateSucceeded(t, firstResults, "first update")
	case <-time.After(300 * time.Millisecond):
		close(releaseFirst)
		assertComponentGPUUpdateSucceeded(t, firstResults, "first update")
		waitForComponentGPUServiceTestSignal(t, secondReloaded, "second update reload")
		close(releaseSecond)
		assertComponentGPUUpdateSucceeded(t, secondResults, "second update")
	}

	var persisted models.ComponentGPUConfig
	if err := db.Where("service_id = ?", existing.ServiceID).First(&persisted).Error; err != nil {
		t.Fatalf("read persisted config: %v", err)
	}
	cached, found := cache.Get(existing.ServiceID)
	if !found {
		t.Fatal("updated config missing from cache")
	}
	if cached.GPUCount != persisted.GPUCount || cached.UpdatedBy != persisted.UpdatedBy {
		t.Fatalf("cache and database diverged: cached=%#v persisted=%#v", cached, persisted)
	}
	if persisted.GPUCount != secondCount || persisted.UpdatedBy != "second" {
		t.Fatalf("updates were not serialized in call order: %#v", persisted)
	}
}

func TestComponentGPUServiceConcurrentUpdateDeleteDoesNotResurrectCache(t *testing.T) {
	db := newComponentGPUServiceTestDB(t)
	allowConcurrentComponentGPUServiceTestConnections(t, db)
	existing := models.ComponentGPUConfig{ServiceID: "service-a", GPUCount: 1, GPUType: "nvidia.com/gpu"}
	if err := db.Create(&existing).Error; err != nil {
		t.Fatalf("seed config: %v", err)
	}

	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll([]models.ComponentGPUConfig{existing})
	componentService := NewComponentGPUServiceWithDB(db, cache)

	updateReloaded := make(chan struct{})
	releaseUpdate := make(chan struct{})
	var queryCount atomic.Int32
	callbackName := "test:block_update_before_delete"
	if err := db.Callback().Query().After("gorm:query").Register(callbackName, func(_ *gorm.DB) {
		if queryCount.Add(1) == 2 {
			close(updateReloaded)
			<-releaseUpdate
		}
	}); err != nil {
		t.Fatalf("register query callback: %v", err)
	}

	updatedCount := 2
	updateResults := make(chan componentGPUUpdateResult, 1)
	go func() {
		config, err := componentService.UpdateConfig(existing.ServiceID, &models.ComponentGPUConfigUpdateRequest{
			GPUCount: &updatedCount,
		})
		updateResults <- componentGPUUpdateResult{config: config, err: err}
	}()
	waitForComponentGPUServiceTestSignal(t, updateReloaded, "update reload")

	deleteResults := make(chan error, 1)
	go func() {
		deleteResults <- componentService.DeleteConfig(existing.ServiceID)
	}()

	select {
	case err := <-deleteResults:
		if err != nil {
			t.Fatalf("delete config: %v", err)
		}
		close(releaseUpdate)
		assertComponentGPUUpdateSucceeded(t, updateResults, "concurrent update")
	case <-time.After(300 * time.Millisecond):
		close(releaseUpdate)
		assertComponentGPUUpdateSucceeded(t, updateResults, "concurrent update")
		if err := waitForComponentGPUServiceTestError(t, deleteResults, "delete config"); err != nil {
			t.Fatalf("delete config: %v", err)
		}
	}

	var persisted models.ComponentGPUConfig
	err := db.Where("service_id = ?", existing.ServiceID).First(&persisted).Error
	if err != gorm.ErrRecordNotFound {
		t.Fatalf("expected config to remain deleted, got config=%#v err=%v", persisted, err)
	}
	if cached, found := cache.Get(existing.ServiceID); found {
		t.Fatalf("concurrent update resurrected deleted cache entry: %#v", cached)
	}
}

func allowConcurrentComponentGPUServiceTestConnections(t *testing.T, db *gorm.DB) {
	t.Helper()
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatalf("get database connection: %v", err)
	}
	sqlDB.SetMaxOpenConns(4)
}

func waitForComponentGPUServiceTestSignal(t *testing.T, signal <-chan struct{}, operation string) {
	t.Helper()
	select {
	case <-signal:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", operation)
	}
}

func assertComponentGPUUpdateSucceeded(t *testing.T, results <-chan componentGPUUpdateResult, operation string) {
	t.Helper()
	select {
	case result := <-results:
		if result.err != nil {
			t.Fatalf("%s failed: %v", operation, result.err)
		}
		if result.config == nil {
			t.Fatalf("%s returned a nil config", operation)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", operation)
	}
}

func waitForComponentGPUServiceTestError(t *testing.T, results <-chan error, operation string) error {
	t.Helper()
	select {
	case err := <-results:
		return err
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", operation)
		return nil
	}
}
