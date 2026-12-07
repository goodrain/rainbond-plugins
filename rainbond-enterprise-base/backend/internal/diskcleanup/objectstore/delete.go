package objectstore

import (
	"context"
	"errors"
	"strings"
	"sync"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/awserr"
	"github.com/aws/aws-sdk-go/aws/client"
	"github.com/aws/aws-sdk-go/aws/request"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

var ErrDeletion = errors.New("object deletion not confirmed")
var ErrAuthorization = errors.New("object deletion authorization rejected")

// ObjectDeletionFence must recheck all platform references and active upload
// sessions, preventing reference changes, completion and further part writes
// for the selected identity until action ends. A local mutex or a scan snapshot
// is not sufficient. Production registration requires cooperating writers.
type ObjectDeletionFence interface {
	WithObjectDeletion(context.Context, cleanup.Resource, func(context.Context) error) error
}

func (c *Collector) validTarget(resource cleanup.Resource) bool {
	if resource.Locator == nil || resource.Cluster == "" || resource.Category != "uploads" {
		return false
	}
	l := *resource.Locator
	id, err := l.ResourceID(resource.Cluster)
	artifact, artifactErr := l.ArtifactID()
	if err != nil || artifactErr != nil || id != resource.ID || artifact != resource.ArtifactID || l.StorageID != c.config.Endpoint || l.Bucket != c.config.Bucket || !strings.HasPrefix(l.Key, c.config.Prefix) || l.Key == c.config.Prefix {
		return false
	}
	for _, segment := range strings.Split(l.Key, "/") {
		if segment == "." || segment == ".." {
			return false
		}
	}
	// Deleting a marker may reveal an older version; a null version can be replaced.
	return (l.Kind == "object_version" && l.VersionID != "null" && resource.ResourceType == "object_version") || (l.Kind == "multipart" && resource.ResourceType == "multipart")
}

// DeleteObject removes only an immutable version or aborts the exact upload ID.
// It never deletes a bucket, prefix, current-key alias, or delete marker.
func (c *Collector) DeleteObject(ctx context.Context, resource cleanup.Resource, fence ObjectDeletionFence) (cleanup.ItemResult, error) {
	receipt := cleanup.ItemResult{ResourceID: resource.ID, State: "failed"}
	if !c.validTarget(resource) || !resource.Selectable() || resource.Protection != "" || resource.Retirement != nil || len(resource.Actions) != 0 {
		return receipt, cleanup.ErrInvalid
	}
	if fence == nil {
		return receipt, cleanup.ErrUnsupported
	}
	locator := *resource.Locator
	var lifecycle sync.Mutex
	called, closed, finished := false, false, false
	done := make(chan struct{})
	execution, cancelExecution := context.WithCancel(ctx)
	defer cancelExecution()
	var actionErr error
	fenceErr := fence.WithObjectDeletion(ctx, resource, func(locked context.Context) error {
		lifecycle.Lock()
		if closed || called {
			lifecycle.Unlock()
			return cleanup.ErrConflict
		}
		called = true
		lifecycle.Unlock()
		defer func() { lifecycle.Lock(); finished = true; close(done); lifecycle.Unlock() }()
		// Both caller cancellation and the coordinator's protected scope apply.
		actionContext, cancelAction := context.WithCancel(locked)
		stop := context.AfterFunc(execution, cancelAction)
		if execution.Err() != nil {
			cancelAction()
		}
		defer stop()
		defer cancelAction()
		locked = actionContext
		actionErr = func() error {
			if err := locked.Err(); err != nil {
				return err
			}
			before := c.VerifyResource(locked, resource)
			if before.State != "present" {
				if before.ErrorCode == "VERIFICATION_AUTHORIZATION_DENIED" {
					return ErrAuthorization
				}
				return cleanup.ErrConflict
			}
			if err := locked.Err(); err != nil {
				return err
			}
			var req *request.Request
			if locator.Kind == "object_version" {
				req, _ = c.client.DeleteObjectRequest(&s3.DeleteObjectInput{Bucket: aws.String(locator.Bucket), Key: aws.String(locator.Key), VersionId: aws.String(locator.VersionID)})
			} else {
				req, _ = c.client.AbortMultipartUploadRequest(&s3.AbortMultipartUploadInput{Bucket: aws.String(locator.Bucket), Key: aws.String(locator.Key), UploadId: aws.String(locator.UploadID)})
			}
			req.SetContext(locked)
			// Retrying a mutating request after a transport error loses attribution.
			req.Retryer = client.DefaultRetryer{NumMaxRetries: 0}
			receipt.State = "unknown"
			if err := req.Send(); err != nil {
				if failure, ok := err.(awserr.RequestFailure); ok {
					switch failure.StatusCode() {
					case 400, 401, 403, 404, 405, 409, 412:
						receipt.State = "failed"
					}
					if failure.StatusCode() == 401 || failure.StatusCode() == 403 {
						return ErrAuthorization
					}
				}
				return ErrDeletion
			}
			if req.HTTPResponse == nil || req.HTTPResponse.StatusCode != 204 {
				return ErrDeletion
			}
			after := c.VerifyResource(locked, resource)
			if after.State != "absent" {
				return ErrDeletion
			}
			receipt.State = "deleted"
			return nil
		}()
		return actionErr
	})
	lifecycle.Lock()
	closed = true
	wasCalled, unfinished := called, called && !finished
	lifecycle.Unlock()
	if unfinished {
		// A coordinator returning before its action finishes has released its
		// protection too early. Cancel, join and retain an uncertain receipt.
		cancelExecution()
		<-done
		receipt.State = "unknown"
		return receipt, ErrDeletion
	}
	if wasCalled {
		<-done
	}
	if fenceErr != nil {
		if receipt.State == "deleted" {
			receipt.State = "unknown"
		}
		if errors.Is(fenceErr, ErrAuthorization) {
			return receipt, ErrAuthorization
		}
		return receipt, ErrDeletion
	}
	if !wasCalled {
		return receipt, cleanup.ErrUnsupported
	}
	return receipt, actionErr
}
