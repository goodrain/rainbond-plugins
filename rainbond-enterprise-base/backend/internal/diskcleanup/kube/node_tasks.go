package kube

import (
	"context"
	"errors"
	"net/url"
	"os"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

// nodeTaskSource selects only the system builder on the saved node. Core then
// independently verifies the Pod UID, node UID, runtime and actual cache mount.
func (p *Provider) nodeTaskSource(ctx context.Context, resource cleanup.Resource) (nodeprobe.NodeExecutorLocator, error) {
	var denied nodeprobe.NodeExecutorLocator
	if resource.Cluster != p.region || resource.Node == "" || resource.NodeUID == "" {
		return denied, cleanup.ErrInvalid
	}
	namespace := p.NodeSystemNamespace
	if namespace == "" {
		namespace = "rbd-system"
	}
	query := url.Values{"labelSelector": {"name=rbd-chaos"}, "fieldSelector": {"spec.nodeName=" + resource.Node}, "limit": {"3"}}
	var pods struct {
		Metadata struct {
			Version  string `json:"resourceVersion"`
			Continue string `json:"continue"`
		} `json:"metadata"`
		Items []struct {
			Metadata struct {
				Name              string            `json:"name"`
				UID               string            `json:"uid"`
				DeletionTimestamp *string           `json:"deletionTimestamp"`
				Labels            map[string]string `json:"labels"`
			} `json:"metadata"`
			Spec struct {
				NodeName string `json:"nodeName"`
			} `json:"spec"`
			Status struct {
				Phase string `json:"phase"`
			} `json:"status"`
		} `json:"items"`
	}
	if err := p.get(ctx, "/api/v1/namespaces/"+url.PathEscape(namespace)+"/pods?"+query.Encode(), &pods); err != nil {
		return denied, err
	}
	if pods.Metadata.Version == "" || pods.Metadata.Continue != "" || len(pods.Items) != 1 {
		return denied, cleanup.ErrConflict
	}
	pod := pods.Items[0]
	if pod.Metadata.Name == "" || pod.Metadata.UID == "" || pod.Metadata.DeletionTimestamp != nil || pod.Metadata.Labels["name"] != "rbd-chaos" || pod.Spec.NodeName != resource.Node || pod.Status.Phase != "Running" {
		return denied, cleanup.ErrConflict
	}
	return nodeprobe.NodeExecutorLocator{Pod: pod.Metadata.Name, PodUID: pod.Metadata.UID}, nil
}

func (p *Provider) deleteNodeResource(ctx context.Context, taskID string, resource cleanup.Resource) (cleanup.ItemResult, error) {
	unknown := cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
	if p.nodeTasks == nil {
		return unknown, cleanup.ErrUnsupported
	}
	// Existing tasks take only the recovery path, even if today's source differs.
	if _, err := p.nodeTasks.Load(taskID, resource); err == nil {
		receipt := p.nodeTasks.ReconcileResource(ctx, p.region, taskID, resource)
		if receipt.State == "unknown" {
			return receipt, cleanup.ErrNeedsVerification
		}
		return receipt, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return unknown, err
	}
	source, err := p.nodeTaskSource(ctx, resource)
	if err != nil {
		return cleanup.ItemResult{ResourceID: resource.ID, State: "failed"}, nil
	}
	observed, selection, err := p.nodeTasks.Resolve(ctx, resource, source)
	if err != nil {
		return cleanup.ItemResult{ResourceID: resource.ID, State: "failed"}, nil
	}
	return p.nodeTasks.Execute(ctx, taskID, resource, observed.Registration.Generation, selection)
}
