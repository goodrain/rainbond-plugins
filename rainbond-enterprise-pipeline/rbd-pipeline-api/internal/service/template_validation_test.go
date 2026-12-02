package service

import (
	"context"
	"errors"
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

func validationService(t *testing.T) *WorkflowTemplateService {
	t.Helper()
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
	return NewWorkflowTemplateService(repository.NewWorkflowTemplateRepository(db), nil)
}

func validTemplateInput() *CreateTemplateRequest {
	return &CreateTemplateRequest{Name: " workflow ", Stages: []model.Stage{{Name: "stage", TaskLayout: "parallel", Tasks: []model.Task{
		{Name: " task ", Type: "deploy", Config: map[string]interface{}{"extension": map[string]interface{}{"preserve": true}}},
	}}}, Triggers: []model.Trigger{{Type: "schedule", Enabled: false}}}
}

func TestTemplateValidationRejectsInvalidInputsBeforePersistence(t *testing.T) {
	cases := []struct {
		name   string
		change func(*CreateTemplateRequest)
	}{
		{"blank name", func(r *CreateTemplateRequest) { r.Name = " \t " }},
		{"long unicode name", func(r *CreateTemplateRequest) { r.Name = strings.Repeat("流", 256) }},
		{"unknown layout", func(r *CreateTemplateRequest) { r.Stages[0].TaskLayout = "other" }},
		{"missing layout", func(r *CreateTemplateRequest) { r.Stages[0].TaskLayout = "" }},
		{"unknown task type", func(r *CreateTemplateRequest) { r.Stages[0].Tasks[0].Type = "shell" }},
		{"blank task", func(r *CreateTemplateRequest) { r.Stages[0].Tasks[0].Name = " " }},
		{"duplicate task", func(r *CreateTemplateRequest) {
			r.Stages[0].Tasks = append(r.Stages[0].Tasks, model.Task{Name: "task", Type: "approval"})
		}},
		{"bad cron", func(r *CreateTemplateRequest) {
			r.Triggers = []model.Trigger{{Type: "schedule", Enabled: true, Config: map[string]interface{}{"cron": "not cron"}}}
		}},
		{"empty enabled cron", func(r *CreateTemplateRequest) { r.Triggers[0].Enabled = true }},
		{"missing template ID", func(r *CreateTemplateRequest) {
			r.Triggers = []model.Trigger{{Type: "template_version", Enabled: true}}
		}},
		{"unknown trigger", func(r *CreateTemplateRequest) { r.Triggers = []model.Trigger{{Type: "future-trigger", Enabled: false}} }},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			svc := validationService(t)
			req := validTemplateInput()
			tt.change(req)
			_, err := svc.CreateTemplate(context.Background(), req)
			if !errors.Is(err, ErrInvalidTemplate) {
				t.Fatalf("expected validation error, got %v", err)
			}
			_, total, err := svc.ListTemplates(context.Background(), 1, 20, "")
			if err != nil || total != 0 {
				t.Fatalf("invalid template persisted: total=%d err=%v", total, err)
			}
		})
	}
}

func TestTemplateValidationPreservesDraftsAndUnknownConfig(t *testing.T) {
	svc := validationService(t)
	ctx := context.Background()
	req := validTemplateInput()
	req.Name = " " + strings.Repeat("流", 255) + " "
	created, err := svc.CreateTemplate(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	if created.Name != strings.Repeat("流", 255) || created.Stages[0].Tasks[0].Name != "task" {
		t.Fatal("names were not normalized")
	}
	draft, err := svc.CreateTemplate(ctx, &CreateTemplateRequest{Name: "draft"})
	if err != nil {
		t.Fatal(err)
	}
	if len(draft.Stages) != 0 {
		t.Fatal("draft acquired invented stages")
	}
	_, err = svc.CreateTemplate(ctx, &CreateTemplateRequest{Name: "noop", Stages: []model.Stage{{Name: "noop", TaskLayout: "serial", Tasks: []model.Task{}}}, Triggers: []model.Trigger{{Type: "template_version", Enabled: false}}})
	if err != nil {
		t.Fatal(err)
	}
	description := "updated"
	if err := svc.UpdateTemplate(ctx, created.UUID, &UpdateTemplateRequest{Description: &description}); err != nil {
		t.Fatal(err)
	}
	updated, err := svc.GetTemplate(ctx, created.UUID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Description != description || updated.Stages[0].Tasks[0].Config["extension"].(map[string]interface{})["preserve"] != true {
		t.Fatal("partial update discarded configuration")
	}
	empty := " "
	if err := svc.UpdateTemplate(ctx, created.UUID, &UpdateTemplateRequest{Name: &empty}); !errors.Is(err, ErrInvalidTemplate) {
		t.Fatalf("bad update not rejected: %v", err)
	}
	unchanged, err := svc.GetTemplate(ctx, created.UUID)
	if err != nil {
		t.Fatal(err)
	}
	if unchanged.Name != created.Name {
		t.Fatal("failed update changed persisted name")
	}
}

func TestTemplateYAMLLegacyLayoutAndInvalidDocuments(t *testing.T) {
	svc := validationService(t)
	ctx := context.Background()
	legacy := []byte("name: legacy\nstages:\n- name: stage\n  tasklayout: parallel\n  tasks: []\n")
	result, err := svc.ImportFromYAML(ctx, legacy)
	if err != nil {
		t.Fatal(err)
	}
	if result.Stages[0].TaskLayout != "parallel" {
		t.Fatal("legacy parallel layout was silently lost")
	}
	exported, err := svc.ExportToYAML(ctx, result.UUID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(exported), "taskLayout: parallel") {
		t.Fatalf("new exports must use canonical field: %s", exported)
	}
	for _, input := range []string{
		"name: conflict\nstages:\n- name: stage\n  taskLayout: serial\n  tasklayout: parallel\n  tasks: []\n",
		"name: invalid\nunknownField: true\nstages: []\n",
		"name: invalid\nstages:\n- name: stage\n  taskLayout: serial\n  tasks:\n  - name: task\n    type: deploy\n    params: {}\n",
		"name: first\nstages: []\n---\nname: ignored\nstages: []\n",
	} {
		if _, err := svc.ImportFromYAML(ctx, []byte(input)); !errors.Is(err, ErrInvalidTemplate) {
			t.Fatalf("invalid YAML accepted, err=%v", err)
		}
	}
}

func TestEmptyDraftCannotCreateExecutionCR(t *testing.T) {
	svc := validationService(t)
	ctx := context.Background()
	executionService := NewWorkflowExecutionService(nil, svc.templateRepo, nil)
	for _, input := range []*CreateTemplateRequest{
		{Name: "no stages"},
		{Name: "no tasks", Stages: []model.Stage{{Name: "empty", TaskLayout: "serial", Tasks: []model.Task{}}}},
		{Name: "blank stage", Stages: []model.Stage{{Name: " \t ", TaskLayout: "serial", Tasks: []model.Task{{Name: "valid-task", Type: "notification"}}}}},
	} {
		draft, err := svc.CreateTemplate(ctx, input)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := executionService.ExecuteWorkflow(ctx, draft.UUID); !errors.Is(err, ErrInvalidTemplate) {
			t.Fatalf("empty draft reached Kubernetes: %v", err)
		}
	}
}

func TestAcceptedScheduleExpressionsCanBeAddedToScheduler(t *testing.T) {
	for _, expression := range []string{"0 2 * * *", "30 0 2 * * *", "@daily"} {
		t.Run(expression, func(t *testing.T) {
			svc := validationService(t)
			template, err := svc.CreateTemplate(context.Background(), &CreateTemplateRequest{Name: "schedule", Triggers: []model.Trigger{{Type: "schedule", Enabled: true, Config: map[string]interface{}{"cron": expression}}}})
			if err != nil {
				t.Fatal(err)
			}
			scheduler := NewSchedulerService(svc.templateRepo, nil)
			t.Cleanup(scheduler.Stop)
			if err := scheduler.addScheduleJob(*template, expression, "test"); err != nil {
				t.Fatalf("validated cron cannot be scheduled: %v", err)
			}
			if len(scheduler.cron.Entries()) != 1 {
				t.Fatal("schedule missing")
			}
		})
	}
}

func TestSchedulerReloadRemovesEveryOldTriggerForTemplate(t *testing.T) {
	svc := validationService(t)
	ctx := context.Background()
	template, err := svc.CreateTemplate(ctx, &CreateTemplateRequest{Name: "multiple schedules", Triggers: []model.Trigger{
		{Type: "schedule", Name: "one", Enabled: true, Config: map[string]interface{}{"cron": "0 2 * * *"}},
		{Type: "schedule", Name: "two", Enabled: true, Config: map[string]interface{}{"cron": "0 3 * * *"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	scheduler := NewSchedulerService(svc.templateRepo, nil)
	t.Cleanup(scheduler.Stop)
	for i := 0; i < 3; i++ {
		if err := scheduler.LoadSchedules(); err != nil {
			t.Fatal(err)
		}
		if len(scheduler.cron.Entries()) != 2 {
			t.Fatalf("reload %d produced %d schedules, expected 2", i, len(scheduler.cron.Entries()))
		}
		if scheduler.GetScheduleStatus()["schedule_count"] != 2 {
			t.Fatal("schedule count does not match triggers")
		}
	}
	if err := svc.UpdateTemplate(ctx, template.UUID, &UpdateTemplateRequest{Triggers: []model.Trigger{}}); err != nil {
		t.Fatal(err)
	}
	if err := scheduler.LoadSchedules(); err != nil {
		t.Fatal(err)
	}
	if len(scheduler.cron.Entries()) != 0 {
		t.Fatal("removed triggers remain scheduled")
	}
}
