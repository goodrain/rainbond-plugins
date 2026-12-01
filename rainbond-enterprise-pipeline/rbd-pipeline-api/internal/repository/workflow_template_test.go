package repository

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestFindByTriggerTemplateIDWorksOnSQLiteAndMatchesOnlyEnabledVersionTriggers(t *testing.T) {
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
	repo := NewWorkflowTemplateRepository(db)
	ctx := context.Background()
	target := "model'with-quote"
	rows := []model.WorkflowTemplate{
		{UUID: "match", Name: "match", Stages: model.StagesJSON{}, Triggers: model.TriggersJSON{{Type: "template_version", Enabled: true, Config: map[string]interface{}{"templateId": target}}}},
		{UUID: "disabled", Name: "disabled", Stages: model.StagesJSON{}, Triggers: model.TriggersJSON{{Type: "template_version", Enabled: false, Config: map[string]interface{}{"templateId": target}}}},
		{UUID: "different-type", Name: "different-type", Stages: model.StagesJSON{}, Triggers: model.TriggersJSON{{Type: "schedule", Enabled: true, Config: map[string]interface{}{"templateId": target}}}},
		{UUID: "mixed", Name: "mixed", Stages: model.StagesJSON{}, Triggers: model.TriggersJSON{{Type: "schedule", Enabled: true, Config: map[string]interface{}{"templateId": target}}, {Type: "template_version", Enabled: true, Config: map[string]interface{}{"templateId": "other"}}}},
		{UUID: "duplicate-matches", Name: "duplicate-matches", Stages: model.StagesJSON{}, Triggers: model.TriggersJSON{{Type: "template_version", Enabled: true, Config: map[string]interface{}{"templateId": target}}, {Type: "template_version", Enabled: true, Config: map[string]interface{}{"templateId": target}}}},
	}
	for i := range rows {
		if err := repo.Create(ctx, &rows[i]); err != nil {
			t.Fatal(err)
		}
	}
	matches, err := repo.FindByTriggerTemplateID(ctx, target)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, row := range matches {
		got[row.UUID] = true
	}
	if len(matches) != 2 || !got["match"] || !got["duplicate-matches"] {
		t.Fatalf("unexpected matches: %#v", matches)
	}
	none, err := repo.FindByTriggerTemplateID(ctx, "missing")
	if err != nil || len(none) != 0 {
		t.Fatalf("missing ID matched records: %#v %v", none, err)
	}
	if err := repo.Delete(ctx, "match"); err != nil {
		t.Fatal(err)
	}
	matches, err = repo.FindByTriggerTemplateID(ctx, target)
	if err != nil || len(matches) != 1 || matches[0].UUID != "duplicate-matches" {
		t.Fatalf("deleted record matched: %#v %v", matches, err)
	}
}
