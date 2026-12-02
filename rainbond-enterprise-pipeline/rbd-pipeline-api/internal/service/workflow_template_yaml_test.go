package service

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/repository"
	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestTemplateYAMLRoundTripPreservesParallelLayoutAndDisabledTriggers(t *testing.T) {
	utils.InitLogger(&utils.Config{})
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "templates.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.WorkflowTemplate{}); err != nil {
		t.Fatal(err)
	}
	svc := NewWorkflowTemplateService(repository.NewWorkflowTemplateRepository(db), nil)
	ctx := context.Background()
	input := []byte(`name: yaml-round-trip
description: editor export
stages:
  - name: parallel-stage
    taskLayout: parallel
    tasks:
      - type: deploy
        name: deploy-app
        config:
          team_name: test-team
          application_id: app-1
triggers:
  - type: schedule
    name: disabled-schedule
    enabled: false
    config:
      cron: "0 2 * * *"
`)
	created, err := svc.ImportFromYAML(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := svc.GetTemplate(ctx, created.UUID)
	if err != nil {
		t.Fatal(err)
	}
	if len(stored.Stages) != 1 || stored.Stages[0].TaskLayout != "parallel" {
		t.Fatalf("parallel layout was lost: %#v", stored.Stages)
	}
	exported, err := svc.ExportToYAML(ctx, created.UUID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(exported), "taskLayout: parallel") {
		t.Fatalf("export does not use the editor's taskLayout field: %s", exported)
	}
	copy, err := svc.ImportFromYAML(ctx, exported)
	if err != nil {
		t.Fatal(err)
	}
	if copy.Stages[0].TaskLayout != "parallel" || len(copy.Triggers) != 1 || copy.Triggers[0].Enabled ||
		copy.Triggers[0].Config["cron"] != "0 2 * * *" || copy.Stages[0].Tasks[0].Config["application_id"] != "app-1" {
		t.Fatalf("import/export changed workflow configuration: %#v", copy)
	}
}
