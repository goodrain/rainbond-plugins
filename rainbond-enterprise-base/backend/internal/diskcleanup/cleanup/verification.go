package cleanup

import (
	"context"
	"errors"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
)

var ErrVerificationDenied = errors.New("verification scope denied")

type ResourceVerification struct {
	ResourceID string     `json:"resourceId"`
	Name       string     `json:"name,omitempty"`
	State      string     `json:"state"`
	ErrorCode  string     `json:"errorCode,omitempty"`
	ObservedAt *time.Time `json:"observedAt,omitempty"`
}
type TaskVerification struct {
	CheckedBy  access.Principal       `json:"checkedBy"`
	FinishedAt time.Time              `json:"finishedAt"`
	Items      []ResourceVerification `json:"items"`
}

// ResourceVerifier only observes the exact saved target. It must never replay
// deletion, release a fence, change retention, or run garbage collection.
type ResourceVerifier interface {
	VerifyResource(context.Context, string, Resource) ResourceVerification
}

// TaskResourceVerifier observes an immutable target using its saved task
// identity. It is required when the upstream receipt key derives from that task.
type TaskResourceVerifier interface {
	VerifyTaskResource(context.Context, string, string, Resource) ResourceVerification
}

func (e *Engine) VerifyTask(ctx context.Context, cluster, id string) (Task, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return Task{}, err
	}
	task, ok := e.state.Tasks[id]
	if !ok || task.Cluster != cluster {
		return Task{}, ErrNotFound
	}
	principal := access.FromContext(ctx)
	if principal.Actor == "" || principal.Enterprise == "" || principal.Enterprise != task.Principal.Enterprise || principal.Region != cluster {
		return Task{}, ErrVerificationDenied
	}
	if task.State == "running" {
		return Task{}, ErrConflict
	}
	targets := e.state.TaskTargets[id]
	// Old receipts without immutable targets cannot be reconstructed from today's
	// inventory: a tag or resource name may now belong to different content.
	if len(targets) == 0 || len(targets) != len(task.Items) {
		return Task{}, ErrUnsupported
	}
	expected := map[string]bool{}
	for _, item := range task.Items {
		expected[item.ResourceID] = true
	}
	for _, target := range targets {
		if target.Cluster != cluster || !expected[target.ID] {
			return Task{}, ErrNeedsVerification
		}
		delete(expected, target.ID)
	}
	if len(expected) != 0 {
		return Task{}, ErrNeedsVerification
	}
	verifier, ok := e.provider.(ResourceVerifier)
	if !ok {
		return Task{}, ErrUnsupported
	}
	taskVerifier, taskAware := e.provider.(TaskResourceVerifier)
	report := &TaskVerification{CheckedBy: principal, Items: []ResourceVerification{}}
	stopReason := ""
	for _, target := range targets {
		observation := ResourceVerification{State: "unknown", ErrorCode: "VERIFICATION_TIMEOUT"}
		if stopReason != "" {
			observation.ErrorCode = stopReason
		}
		if ctx.Err() == nil && stopReason == "" {
			if taskAware {
				observation = taskVerifier.VerifyTaskResource(ctx, cluster, id, target)
			} else {
				observation = verifier.VerifyResource(ctx, cluster, target)
			}
		}
		if observation.ResourceID != target.ID && ctx.Err() == nil && stopReason == "" {
			observation = ResourceVerification{State: "unknown", ErrorCode: "VERIFICATION_UNAVAILABLE"}
		}
		if ctx.Err() != nil {
			observation = ResourceVerification{State: "unknown", ErrorCode: "VERIFICATION_TIMEOUT"}
		}
		observation.ObservedAt = nil
		observation.ResourceID, observation.Name = target.ID, target.Name
		switch observation.State {
		case "absent", "present":
			observation.ErrorCode = ""
			now := time.Now().UTC()
			observation.ObservedAt = &now
		case "unsupported":
			observation.ErrorCode = "UNSUPPORTED_OPERATION"
		default:
			observation.State = "unknown"
			switch observation.ErrorCode {
			case "VERIFICATION_TIMEOUT", "VERIFICATION_AUTHORIZATION_DENIED":
			default:
				observation.ErrorCode = "VERIFICATION_UNAVAILABLE"
			}
		}
		if observation.ErrorCode == "VERIFICATION_AUTHORIZATION_DENIED" {
			stopReason = observation.ErrorCode
		}
		report.Items = append(report.Items, observation)
	}
	report.FinishedAt = time.Now().UTC()
	task.Verification = report
	next := clone(e.state)
	next.Tasks[id] = task
	// The original receipts/counts remain unchanged. Observed absence neither
	// attributes deletion to this task nor proves space reclamation or fence release.
	if err := e.save(next); err != nil {
		return Task{}, err
	}
	return e.publicTask(task), nil
}
