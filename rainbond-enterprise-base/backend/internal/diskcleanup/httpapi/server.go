package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"code": status, "data": v})
}
func fail(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	code := "INTERNAL_ERROR"
	switch {
	case errors.Is(err, cleanup.ErrGCBusy):
		status = 409
		code = "GC_BUSY"
	case errors.Is(err, cleanup.ErrVerificationDenied):
		status = 403
		code = "FORBIDDEN"
	case errors.Is(err, cleanup.ErrInvalid):
		status = 400
		code = "INVALID_REQUEST"
	case errors.Is(err, cleanup.ErrNotFound):
		status = 404
		code = "NOT_FOUND"
	case errors.Is(err, cleanup.ErrNeedsVerification):
		status = 409
		code = "VERIFY_SOURCE_REQUIRED"
	case errors.Is(err, cleanup.ErrConflict):
		status = 409
		code = "STATE_CHANGED"
		if stage := cleanup.ConflictStage(err); stage != "" {
			log.Printf("disk cleanup request rejected: code=STATE_CHANGED stage=%s", stage)
		}
	case errors.Is(err, cleanup.ErrSelectionConflict):
		status = 409
		code = "SELECTION_CONFLICT"
	case errors.Is(err, cleanup.ErrUnsupported):
		status = 422
		code = "UNSUPPORTED_OPERATION"
	}
	write(w, status, map[string]string{"errorCode": code})
}
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if d.Decode(v) != nil {
		fail(w, cleanup.ErrInvalid)
		return false
	}
	if err := d.Decode(&struct{}{}); err != io.EOF {
		fail(w, cleanup.ErrInvalid)
		return false
	}
	return true
}
func New(e *cleanup.Engine, authorize func(*http.Request) bool, queues ...*cleanup.Queue) http.Handler {
	var queue *cleanup.Queue
	if len(queues) > 0 {
		queue = queues[0]
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/gc/capability", func(w http.ResponseWriter, r *http.Request) {
		write(w, 200, map[string]bool{"available": e.GCReady(r.Context(), r.PathValue("cluster"))})
	})
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/gc/jobs/latest", func(w http.ResponseWriter, r *http.Request) {
		if queue == nil {
			fail(w, cleanup.ErrUnsupported)
			return
		}
		job, err := queue.LatestGC(r.PathValue("cluster"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, job)
	})
	mux.HandleFunc("POST /api/v1/clusters/{cluster}/gc/plans", func(w http.ResponseWriter, r *http.Request) {
		var body struct{}
		if !decode(w, r, &body) {
			return
		}
		plan, err := e.PlanGC(r.Context(), r.PathValue("cluster"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, plan)
	})
	mux.HandleFunc("POST /api/v1/clusters/{cluster}/gc/jobs", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			PlanID    string `json:"planId"`
			PlanHash  string `json:"planHash"`
			Confirmed bool   `json:"confirmed"`
		}
		if !decode(w, r, &body) {
			return
		}
		if !body.Confirmed {
			fail(w, cleanup.ErrInvalid)
			return
		}
		if queue == nil {
			fail(w, cleanup.ErrUnsupported)
			return
		}
		job, err := queue.Submit(r.Context(), r.PathValue("cluster"), "gc", body.PlanID, body.PlanHash, r.Header.Get("Idempotency-Key"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 202, job)
	})
	mux.HandleFunc("POST /api/v1/clusters/{cluster}/gc/jobs/{job}/resume", func(w http.ResponseWriter, r *http.Request) {
		var body struct{}
		if !decode(w, r, &body) {
			return
		}
		if queue == nil {
			fail(w, cleanup.ErrUnsupported)
			return
		}
		job, err := queue.ResumeGC(r.Context(), r.PathValue("cluster"), r.PathValue("job"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 202, job)
	})

	mux.HandleFunc("GET /api/v1/clusters", func(w http.ResponseWriter, r *http.Request) {
		v, err := e.Clusters(r.Context())
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/overview", func(w http.ResponseWriter, r *http.Request) {
		v, err := e.Overview(r.Context(), r.PathValue("cluster"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/policies", func(w http.ResponseWriter, r *http.Request) {
		v, err := e.PolicyContext(r.Context(), r.PathValue("cluster"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	mux.HandleFunc("PUT /api/v1/clusters/{cluster}/policies/{category}", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			ScanOnly               bool         `json:"scanOnly"`
			Revision               int          `json:"revision"`
			Rule                   cleanup.Rule `json:"rule"`
			AcknowledgeShorterLogs bool         `json:"acknowledgeShorterLogs"`
		}
		if !decode(w, r, &b) {
			return
		}
		var v cleanup.Policy
		var err error
		if b.ScanOnly {
			v, err = e.SaveScanPolicy(r.Context(), r.PathValue("cluster"), r.PathValue("category"), b.Revision, b.Rule)
		} else {
			v, err = e.SavePolicy(r.Context(), r.PathValue("cluster"), r.PathValue("category"), b.Revision, b.Rule, b.AcknowledgeShorterLogs)
		}
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	mux.HandleFunc("POST /api/v1/clusters/{cluster}/scans", func(w http.ResponseWriter, r *http.Request) {
		var b struct{}
		if !decode(w, r, &b) {
			return
		}
		if queue != nil {
			job, err := queue.Submit(r.Context(), r.PathValue("cluster"), "scan", "", "", r.Header.Get("Idempotency-Key"))
			if err != nil {
				fail(w, err)
				return
			}
			write(w, 202, job)
			return
		}
		v, err := e.Scan(r.Context(), r.PathValue("cluster"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 201, v)
	})
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/scans/latest", func(w http.ResponseWriter, r *http.Request) {
		v, err := e.LatestScan(r.PathValue("cluster"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	mux.HandleFunc("POST /api/v1/clusters/{cluster}/plans", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			AutomaticGC bool     `json:"automaticGC"`
			ScanID      string   `json:"scanId"`
			SelectedIDs []string `json:"selectedIds"`
		}
		if !decode(w, r, &b) {
			return
		}
		if b.AutomaticGC && queue == nil {
			fail(w, cleanup.ErrUnsupported)
			return
		}
		v, err := e.PlanCleanup(r.Context(), r.PathValue("cluster"), b.ScanID, b.SelectedIDs, b.AutomaticGC)
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 201, v)
	})
	mux.HandleFunc("POST /api/v1/clusters/{cluster}/tasks", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			PlanID   string `json:"planId"`
			PlanHash string `json:"planHash"`
		}
		if !decode(w, r, &b) {
			return
		}
		if queue != nil {
			job, err := queue.Submit(r.Context(), r.PathValue("cluster"), "execute", b.PlanID, b.PlanHash, r.Header.Get("Idempotency-Key"))
			if err != nil {
				fail(w, err)
				return
			}
			write(w, 202, job)
			return
		}
		v, err := e.Execute(r.Context(), r.PathValue("cluster"), b.PlanID, b.PlanHash, r.Header.Get("Idempotency-Key"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 201, v)
	})
	mux.HandleFunc("POST /api/v1/clusters/{cluster}/tasks/{task}/resume", func(w http.ResponseWriter, r *http.Request) {
		var body struct{}
		if !decode(w, r, &body) {
			return
		}
		if queue == nil {
			fail(w, cleanup.ErrUnsupported)
			return
		}
		job, err := queue.ResumeTask(r.Context(), r.PathValue("cluster"), r.PathValue("task"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 202, job)
	})
	mux.HandleFunc("POST /api/v1/clusters/{cluster}/tasks/{task}/verify", func(w http.ResponseWriter, r *http.Request) {
		var body struct{}
		if !decode(w, r, &body) {
			return
		}
		result, err := e.VerifyTask(r.Context(), r.PathValue("cluster"), r.PathValue("task"))
		if err != nil {
			fail(w, err)
			return
		}
		if queue != nil {
			result = *queue.TaskResult(&result)
		}
		write(w, 200, result)
	})
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/tasks/latest", func(w http.ResponseWriter, r *http.Request) {
		v, err := e.LatestTask(r.PathValue("cluster"))
		if queue != nil {
			v = queue.TaskResult(v)
		}
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/tasks/{task}", func(w http.ResponseWriter, r *http.Request) {
		v, err := e.Task(r.PathValue("cluster"), r.PathValue("task"))
		if queue != nil {
			v = *queue.TaskResult(&v)
		}
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/jobs/latest", func(w http.ResponseWriter, r *http.Request) {
		if queue == nil {
			fail(w, cleanup.ErrNotFound)
			return
		}
		v, err := queue.Latest(r.PathValue("cluster"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	mux.HandleFunc("GET /api/v1/clusters/{cluster}/jobs/{id}", func(w http.ResponseWriter, r *http.Request) {
		if queue == nil {
			fail(w, cleanup.ErrNotFound)
			return
		}
		v, err := queue.Get(r.PathValue("cluster"), r.PathValue("id"))
		if err != nil {
			fail(w, err)
			return
		}
		write(w, 200, v)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if authorize == nil || !authorize(r) {
			write(w, 403, map[string]string{"errorCode": "FORBIDDEN"})
			return
		}
		if strings.Contains(r.URL.Path, "..") || len(r.URL.Path) > 2048 {
			fail(w, cleanup.ErrInvalid)
			return
		}
		mux.ServeHTTP(w, r)
	})
}
