package service

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/goodrain/rainbond-hub/backend/internal/model"
	_ "modernc.org/sqlite"
)

const defaultTaskDBFile = "/var/lib/rainbond-hub/rainbond-hub.db"

type exportTaskStore struct {
	db *sql.DB
}

type importTaskStore struct {
	db *sql.DB
}

type importPreviewStore struct {
	db *sql.DB
}

func defaultTaskDBPath() string {
	if path := strings.TrimSpace(os.Getenv("RAINBOND_HUB_DB_PATH")); path != "" {
		return path
	}
	return defaultTaskDBFile
}

func openTaskDB(path string) (*sql.DB, error) {
	if shouldEnsureDBDir(path) {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return nil, err
		}
	}

	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)

	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := initTaskSchema(db); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func shouldEnsureDBDir(path string) bool {
	return path != "" && !strings.HasPrefix(path, "file:") && path != ":memory:"
}

func initTaskSchema(db *sql.DB) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS export_tasks (
			id TEXT PRIMARY KEY,
			status TEXT NOT NULL,
			progress INTEGER NOT NULL,
			completed_items INTEGER NOT NULL,
			total_items INTEGER NOT NULL,
			filename TEXT,
			error TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			file_path TEXT,
			content_length INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS import_tasks (
			id TEXT PRIMARY KEY,
			status TEXT NOT NULL,
			progress INTEGER NOT NULL,
			completed_items INTEGER NOT NULL,
			total_items INTEGER NOT NULL,
			filename TEXT,
			error TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			entries_json TEXT NOT NULL DEFAULT '[]'
		)`,
		`CREATE TABLE IF NOT EXISTS import_previews (
			id TEXT PRIMARY KEY,
			filename TEXT NOT NULL,
			domain TEXT NOT NULL,
			created_at TEXT NOT NULL,
			file_path TEXT NOT NULL,
			entries_json TEXT NOT NULL DEFAULT '[]'
		)`,
	}

	for _, stmt := range statements {
		if _, err := db.Exec(stmt); err != nil {
			return err
		}
	}
	return nil
}

func (s *exportTaskStore) save(task model.ExportTask) {
	_, _ = s.db.Exec(
		`INSERT INTO export_tasks (id, status, progress, completed_items, total_items, filename, error, created_at, updated_at, file_path, content_length)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   status=excluded.status,
		   progress=excluded.progress,
		   completed_items=excluded.completed_items,
		   total_items=excluded.total_items,
		   filename=excluded.filename,
		   error=excluded.error,
		   created_at=excluded.created_at,
		   updated_at=excluded.updated_at,
		   file_path=excluded.file_path,
		   content_length=excluded.content_length`,
		task.ID,
		string(task.Status),
		task.Progress,
		task.CompletedItems,
		task.TotalItems,
		task.Filename,
		task.Error,
		timeToString(task.CreatedAt),
		timeToString(task.UpdatedAt),
		task.FilePath,
		task.ContentLength,
	)
}

func (s *exportTaskStore) get(taskID string) (model.ExportTask, bool) {
	row := s.db.QueryRow(
		`SELECT id, status, progress, completed_items, total_items, filename, error, created_at, updated_at, file_path, content_length
		 FROM export_tasks WHERE id = ?`,
		taskID,
	)

	var task model.ExportTask
	var status, createdAt, updatedAt string
	if err := row.Scan(
		&task.ID,
		&status,
		&task.Progress,
		&task.CompletedItems,
		&task.TotalItems,
		&task.Filename,
		&task.Error,
		&createdAt,
		&updatedAt,
		&task.FilePath,
		&task.ContentLength,
	); err != nil {
		return model.ExportTask{}, false
	}
	task.Status = model.ExportTaskStatus(status)
	task.CreatedAt = stringToTime(createdAt)
	task.UpdatedAt = stringToTime(updatedAt)
	return task, true
}

func (s *exportTaskStore) list() []model.ExportTask {
	rows, err := s.db.Query(
		`SELECT id, status, progress, completed_items, total_items, filename, error, created_at, updated_at, file_path, content_length
		 FROM export_tasks ORDER BY updated_at DESC, created_at DESC`,
	)
	if err != nil {
		return nil
	}
	defer rows.Close()

	tasks := make([]model.ExportTask, 0)
	for rows.Next() {
		var task model.ExportTask
		var status, createdAt, updatedAt string
		if err := rows.Scan(
			&task.ID,
			&status,
			&task.Progress,
			&task.CompletedItems,
			&task.TotalItems,
			&task.Filename,
			&task.Error,
			&createdAt,
			&updatedAt,
			&task.FilePath,
			&task.ContentLength,
		); err != nil {
			continue
		}
		task.Status = model.ExportTaskStatus(status)
		task.CreatedAt = stringToTime(createdAt)
		task.UpdatedAt = stringToTime(updatedAt)
		tasks = append(tasks, task)
	}
	return tasks
}

func (s *exportTaskStore) update(taskID string, mutate func(*model.ExportTask)) {
	task, ok := s.get(taskID)
	if !ok {
		return
	}
	mutate(&task)
	s.save(task)
}

func (s *importTaskStore) save(task model.ImportTask) {
	entriesJSON, _ := json.Marshal(task.Entries)
	_, _ = s.db.Exec(
		`INSERT INTO import_tasks (id, status, progress, completed_items, total_items, filename, error, created_at, updated_at, entries_json)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   status=excluded.status,
		   progress=excluded.progress,
		   completed_items=excluded.completed_items,
		   total_items=excluded.total_items,
		   filename=excluded.filename,
		   error=excluded.error,
		   created_at=excluded.created_at,
		   updated_at=excluded.updated_at,
		   entries_json=excluded.entries_json`,
		task.ID,
		string(task.Status),
		task.Progress,
		task.CompletedItems,
		task.TotalItems,
		task.Filename,
		task.Error,
		timeToString(task.CreatedAt),
		timeToString(task.UpdatedAt),
		string(entriesJSON),
	)
}

func (s *importTaskStore) get(taskID string) (model.ImportTask, bool) {
	row := s.db.QueryRow(
		`SELECT id, status, progress, completed_items, total_items, filename, error, created_at, updated_at, entries_json
		 FROM import_tasks WHERE id = ?`,
		taskID,
	)

	var task model.ImportTask
	var status, createdAt, updatedAt, entriesJSON string
	if err := row.Scan(
		&task.ID,
		&status,
		&task.Progress,
		&task.CompletedItems,
		&task.TotalItems,
		&task.Filename,
		&task.Error,
		&createdAt,
		&updatedAt,
		&entriesJSON,
	); err != nil {
		return model.ImportTask{}, false
	}
	task.Status = model.ImportTaskStatus(status)
	task.CreatedAt = stringToTime(createdAt)
	task.UpdatedAt = stringToTime(updatedAt)
	_ = json.Unmarshal([]byte(entriesJSON), &task.Entries)
	return task, true
}

func (s *importTaskStore) list() []model.ImportTask {
	rows, err := s.db.Query(
		`SELECT id, status, progress, completed_items, total_items, filename, error, created_at, updated_at, entries_json
		 FROM import_tasks ORDER BY updated_at DESC, created_at DESC`,
	)
	if err != nil {
		return nil
	}
	defer rows.Close()

	tasks := make([]model.ImportTask, 0)
	for rows.Next() {
		var task model.ImportTask
		var status, createdAt, updatedAt, entriesJSON string
		if err := rows.Scan(
			&task.ID,
			&status,
			&task.Progress,
			&task.CompletedItems,
			&task.TotalItems,
			&task.Filename,
			&task.Error,
			&createdAt,
			&updatedAt,
			&entriesJSON,
		); err != nil {
			continue
		}
		task.Status = model.ImportTaskStatus(status)
		task.CreatedAt = stringToTime(createdAt)
		task.UpdatedAt = stringToTime(updatedAt)
		_ = json.Unmarshal([]byte(entriesJSON), &task.Entries)
		tasks = append(tasks, task)
	}
	return tasks
}

func (s *importTaskStore) update(taskID string, mutate func(*model.ImportTask)) {
	task, ok := s.get(taskID)
	if !ok {
		return
	}
	mutate(&task)
	s.save(task)
}

func (s *importPreviewStore) save(preview model.ImportPreview) {
	entriesJSON, _ := json.Marshal(preview.Entries)
	_, _ = s.db.Exec(
		`INSERT INTO import_previews (id, filename, domain, created_at, file_path, entries_json)
		 VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   filename=excluded.filename,
		   domain=excluded.domain,
		   created_at=excluded.created_at,
		   file_path=excluded.file_path,
		   entries_json=excluded.entries_json`,
		preview.ID,
		preview.Filename,
		preview.Domain,
		timeToString(preview.CreatedAt),
		preview.FilePath,
		string(entriesJSON),
	)
}

func (s *importPreviewStore) take(previewID string) (model.ImportPreview, bool) {
	tx, err := s.db.Begin()
	if err != nil {
		return model.ImportPreview{}, false
	}
	defer func() {
		_ = tx.Rollback()
	}()

	row := tx.QueryRow(
		`SELECT id, filename, domain, created_at, file_path, entries_json FROM import_previews WHERE id = ?`,
		previewID,
	)

	var preview model.ImportPreview
	var createdAt, entriesJSON string
	if err := row.Scan(&preview.ID, &preview.Filename, &preview.Domain, &createdAt, &preview.FilePath, &entriesJSON); err != nil {
		return model.ImportPreview{}, false
	}
	preview.CreatedAt = stringToTime(createdAt)
	_ = json.Unmarshal([]byte(entriesJSON), &preview.Entries)
	preview.Cleanup = func() {
		if preview.FilePath != "" {
			_ = os.Remove(preview.FilePath)
		}
	}

	if _, err := tx.Exec(`DELETE FROM import_previews WHERE id = ?`, previewID); err != nil {
		return model.ImportPreview{}, false
	}
	if err := tx.Commit(); err != nil {
		return model.ImportPreview{}, false
	}
	return preview, true
}

func timeToString(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.UTC().Format(time.RFC3339Nano)
}

func stringToTime(value string) time.Time {
	if value == "" {
		return time.Time{}
	}
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}
	}
	return parsed
}
