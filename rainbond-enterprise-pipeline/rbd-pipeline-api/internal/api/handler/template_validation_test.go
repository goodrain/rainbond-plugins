package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/repository"
	"github.com/goodrain/rbd-pipeline/api/internal/service"
	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/labstack/echo/v4"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestTemplateInputFailuresReturnHTTP400(t *testing.T) {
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
	repo := repository.NewWorkflowTemplateRepository(db)
	templates := service.NewWorkflowTemplateService(repo, nil)
	draft, err := templates.CreateTemplate(context.Background(), &service.CreateTemplateRequest{Name: "draft"})
	if err != nil {
		t.Fatal(err)
	}
	previous := GlobalHandler
	t.Cleanup(func() { GlobalHandler = previous })
	GlobalHandler = &Handler{TemplateService: templates, ExecutionService: service.NewWorkflowExecutionService(nil, repo, nil)}
	for _, tt := range []struct {
		name, method, body string
		handler            echo.HandlerFunc
	}{
		{"create", http.MethodPost, `{"name":" "}`, CreateWorkflowTemplate},
		{"update", http.MethodPut, `{"name":" "}`, UpdateWorkflowTemplate},
		{"execute empty draft", http.MethodPost, "", ExecuteWorkflow},
		{"import invalid task", http.MethodPost, "name: invalid\nstages:\n- name: stage\n  taskLayout: serial\n  tasks:\n  - type: unsupported\n    name: task\n", ImportWorkflowTemplate},
	} {
		t.Run(tt.name, func(t *testing.T) {
			request := httptest.NewRequest(tt.method, "/", strings.NewReader(tt.body))
			request.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
			response := httptest.NewRecorder()
			c := echo.New().NewContext(request, response)
			c.SetParamNames("uuid")
			c.SetParamValues(draft.UUID)
			if err := tt.handler(c); err != nil {
				t.Fatal(err)
			}
			if response.Code != http.StatusBadRequest {
				t.Fatalf("expected 400, got %d: %s", response.Code, response.Body.String())
			}
		})
	}
}
