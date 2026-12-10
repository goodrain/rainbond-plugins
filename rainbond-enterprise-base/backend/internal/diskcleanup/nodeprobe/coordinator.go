package nodeprobe

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/coretransport"
)

var ErrNodeNotPrepared = errors.New("original node job is not prepared")
var ErrNodeStateChanged = errors.New("original node job state changed")
var ErrNodeUncertain = errors.New("original node grant is uncertain")

var ErrNodeBusy = errors.New("original node executor is not ready to advance")

var ErrNodeCoordination = errors.New("node coordination was not acknowledged")
var nodeIdentity = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$`)

// NodeRequest is the immutable Core operation binding, not filesystem authority.
type NodeRequest struct {
	StorageID   string `json:"-"`
	Generation  string `json:"generation"`
	Owner       string `json:"owner"`
	OperationID string `json:"operation_id"`
	Kind        string `json:"kind"`
	Scope       string `json:"scope"`
	Fingerprint string `json:"fingerprint"`
	Target      string `json:"target"`
}
type NodeExecutorLocator struct {
	Pod    string `json:"pod"`
	PodUID string `json:"pod_uid"`
}
type NodeCoordinatorConfig struct {
	Console         coretransport.Console
	TLS             coretransport.Files
	Endpoint, Token string
	AllowHTTP       bool
	Transport       http.RoundTripper
}
type NodeCoordinator struct {
	origin, token string
	client        *http.Client
}

func NewNodeRequest(target ManagedTarget, generation, owner, operation, fingerprint string) (NodeRequest, error) {
	hash, err := hex.DecodeString(target.Fingerprint)
	if !nodeIdentity.MatchString(target.NodeUID) || !validManagedEntry(target.Entry) || len(target.Entry) > 255 || err != nil || len(hash) != 32 || hex.EncodeToString(hash) != target.Fingerprint {
		return NodeRequest{}, cleanup.ErrInvalid
	}
	entry := target.Entry
	if target.Kind == "images" {
		if !criImageID.MatchString("sha256:" + entry) {
			return NodeRequest{}, cleanup.ErrInvalid
		}
		entry = "images\x00" + entry
	} else if target.Kind != "" {
		return NodeRequest{}, cleanup.ErrInvalid
	}
	scope := sha256.Sum256([]byte(entry))
	selected := sha256.Sum256([]byte(target.NodeUID + "\x00" + entry + "\x00" + target.Fingerprint))
	r := NodeRequest{StorageID: target.StorageID, Generation: generation, Owner: owner, OperationID: operation, Kind: "delete", Scope: "managed-cache/" + hex.EncodeToString(scope[:]), Fingerprint: fingerprint, Target: "managed-cache:" + hex.EncodeToString(selected[:])}
	if !r.valid() {
		return NodeRequest{}, cleanup.ErrInvalid
	}
	return r, nil
}
func (r NodeRequest) valid() bool {
	if !nodeIdentity.MatchString(r.StorageID) || !nodeIdentity.MatchString(r.Generation) || !nodeIdentity.MatchString(r.OperationID) || r.Kind != "delete" || !strings.HasPrefix(r.Scope, "managed-cache/") || !strings.HasPrefix(r.Target, "managed-cache:") {
		return false
	}
	for _, hash := range []string{strings.TrimPrefix(r.Scope, "managed-cache/"), strings.TrimPrefix(r.Target, "managed-cache:")} {
		raw, err := hex.DecodeString(hash)
		if err != nil || len(raw) != 32 || hex.EncodeToString(raw) != hash {
			return false
		}
	}
	return r.Owner != "" && len(r.Owner) <= 128 && r.Fingerprint != "" && len(r.Fingerprint) <= 128 && !strings.ContainsAny(r.Owner+r.Fingerprint, "\x00\r\n")
}
func NewNodeCoordinator(config NodeCoordinatorConfig) (*NodeCoordinator, error) {
	origin, err := url.Parse(config.Endpoint)
	if err != nil || origin.Host == "" || origin.User != nil || origin.RawQuery != "" || origin.Fragment != "" || (origin.Path != "" && origin.Path != "/") || (origin.Scheme != "https" && !(config.AllowHTTP && origin.Scheme == "http")) || (config.Token == "" && !config.Console.Configured()) || (config.Token != "" && config.Console.Configured()) || strings.ContainsAny(config.Token, " \t\r\n\x00") {
		return nil, cleanup.ErrInvalid
	}
	transport := config.Transport
	if transport != nil && config.TLS.Configured() {
		return nil, coretransport.ErrConfiguration
	}
	if transport == nil {
		var err error
		transport, err = coretransport.New(config.Endpoint, config.TLS)
		if err != nil {
			return nil, err
		}
	}
	if config.Console.Configured() {
		var err error
		transport, err = coretransport.NewConsole(config.Endpoint, config.Console, transport)
		if err != nil {
			return nil, err
		}
	}
	return &NodeCoordinator{origin: origin.Scheme + "://" + origin.Host, token: config.Token, client: &http.Client{Transport: transport, Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func validNodeLocator(locator NodeExecutorLocator) bool {
	return nodeIdentity.MatchString(locator.PodUID) && locator.Pod != "" && len(locator.Pod) <= 253 && !strings.ContainsAny(locator.Pod, "/\\\x00\r\n ") && locator.Pod != "." && locator.Pod != ".."
}
func (c *NodeCoordinator) record(ctx context.Context, r NodeRequest, locator NodeExecutorLocator, action string, result *ManagedExecution) error {
	if !r.valid() || !validNodeLocator(locator) {
		return cleanup.ErrInvalid
	}
	body := struct {
		NodeRequest
		NodeExecutorLocator
		Result any `json:"result,omitempty"`
	}{NodeRequest: r, NodeExecutorLocator: locator}
	if result != nil {
		expected, err := NewNodeRequest(result.Target, r.Generation, r.Owner, r.OperationID, r.Fingerprint)
		if err != nil || expected != r || result.Operation != r.OperationID || !validManagedReport(*result) {
			return cleanup.ErrInvalid
		}
		body.Result = struct {
			ResourceType string              `json:"resourceType,omitempty"`
			State        string              `json:"state"`
			Before       *ManagedMeasurement `json:"before,omitempty"`
			After        *ManagedMeasurement `json:"after,omitempty"`
		}{result.ResourceType, result.State, result.Before, result.After}
	}
	return c.acknowledge(ctx, r, action, body)
}
func (c *NodeCoordinator) acknowledge(ctx context.Context, r NodeRequest, action string, body any) error {
	data, err := c.send(ctx, r, action, body)
	if err != nil {
		return err
	}
	var reply struct {
		Bean struct {
			Protocol int   `json:"protocol"`
			Recorded *bool `json:"recorded"`
		} `json:"bean"`
	}
	if json.Unmarshal(data, &reply) != nil || reply.Bean.Protocol != 1 || reply.Bean.Recorded == nil || !*reply.Bean.Recorded {
		return ErrNodeCoordination
	}
	return nil
}

// Enter requests a single native grant. No automatic mutation retries are used.
func (c *NodeCoordinator) Enter(ctx context.Context, r NodeRequest, locator NodeExecutorLocator) error {
	return c.record(ctx, r, locator, "enter-job", nil)
}

// Record sends only the saved native receipt, not a newly measured replacement.
func (c *NodeCoordinator) Record(ctx context.Context, r NodeRequest, locator NodeExecutorLocator, result ManagedExecution) error {
	return c.record(ctx, r, locator, "result", &result)
}

// Finish asks Core to verify original termination before releasing protection.
func (c *NodeCoordinator) Finish(ctx context.Context, r NodeRequest, locator NodeExecutorLocator) error {
	return c.record(ctx, r, locator, "finish", nil)
}

func (c *NodeCoordinator) send(ctx context.Context, r NodeRequest, action string, body any) ([]byte, error) {
	if !r.valid() {
		return nil, cleanup.ErrInvalid
	}
	path := "/v2/cleanup/stores/" + url.PathEscape(r.StorageID) + "/operations"
	if action != "" {
		path += "/" + url.PathEscape(r.OperationID) + "/node/" + action
	}
	return c.post(ctx, path, body)
}
func (c *NodeCoordinator) post(ctx context.Context, path string, body any) ([]byte, error) {
	return c.postBounded(ctx, path, body, 65536)
}
func (c *NodeCoordinator) postBounded(ctx context.Context, path string, body any, limit int64) ([]byte, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, cleanup.ErrInvalid
	}
	endpoint := c.origin + path
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, ErrNodeCoordination
	}
	request.GetBody = nil
	request.Header.Set("Content-Type", "application/json")
	if c.token != "" {
		request.Header.Set("Authorization", "Token "+c.token)
	}
	response, err := c.client.Do(request)
	if err != nil {
		return nil, ErrNodeCoordination
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, ErrNodeCoordination
	}
	var status struct {
		Msg string `json:"msg"`
	}
	if json.Unmarshal(data, &status) == nil {
		if response.StatusCode == http.StatusConflict {
			switch status.Msg {
			case "COORDINATION_BUSY":
				return nil, ErrNodeBusy
			case "COORDINATION_CHANGED":
				return nil, ErrNodeStateChanged
			case "COORDINATION_UNCERTAIN":
				return nil, ErrNodeUncertain
			}
		}
		if response.StatusCode == http.StatusNotFound && (status.Msg == "NODE_JOB_NOT_PREPARED" || status.Msg == "COORDINATION_NOT_FOUND") {
			return nil, ErrNodeNotPrepared
		}
	}
	if response.StatusCode != http.StatusOK {
		return nil, ErrNodeCoordination
	}
	return data, nil
}
