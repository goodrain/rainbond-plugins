package registry

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/coretransport"
)

// VerifyReferences must read every authoritative reference source while the
// admitted scope is held. Missing sources must return an error, never success.
// This client does not establish that the configured installation is ready.
type CoordinatedDeletionConfig struct {
	RegistryAllowHTTP                                   bool
	Console                                             coretransport.Console
	TLS                                                 coretransport.Files
	Endpoint, Token, StorageID, Generation, RegistryURL string
	AllowHTTP                                           bool
	VerifyReferences                                    func(context.Context, cleanup.Resource) error
}
type CoordinatedDeletionFence struct {
	config         CoordinatedDeletionConfig
	client         *http.Client
	registryClient *http.Client
}

var coordinationIdentity = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$`)

const coordinationRequestTimeout = 30 * time.Second

func NewCoordinatedDeletionFence(config CoordinatedDeletionConfig) (*CoordinatedDeletionFence, error) {
	origin, err := url.Parse(config.Endpoint)
	if err != nil || origin.Host == "" || origin.User != nil || origin.RawQuery != "" || origin.Fragment != "" || (origin.Path != "" && origin.Path != "/") || (origin.Scheme != "https" && !(config.AllowHTTP && origin.Scheme == "http")) || (config.Token == "" && !config.Console.Configured()) || (config.Token != "" && config.Console.Configured()) || strings.ContainsAny(config.Token, " \t\r\n") || !coordinationIdentity.MatchString(config.StorageID) || !coordinationIdentity.MatchString(config.Generation) || config.VerifyReferences == nil {
		return nil, cleanup.ErrInvalid
	}
	registry, registryErr := url.Parse(config.RegistryURL)
	if registryErr != nil || registry.Host == "" || registry.User != nil || registry.RawQuery != "" || registry.Fragment != "" || (registry.Path != "" && registry.Path != "/") || (registry.Scheme != "https" && !((config.AllowHTTP || config.RegistryAllowHTTP) && registry.Scheme == "http")) {
		return nil, cleanup.ErrInvalid
	}
	config.RegistryURL = registry.Scheme + "://" + registry.Host
	config.Endpoint = origin.Scheme + "://" + origin.Host
	direct, err := coretransport.New(config.Endpoint, config.TLS)
	if err != nil {
		return nil, err
	}
	var transport http.RoundTripper = direct
	if config.Console.Configured() {
		transport, err = coretransport.NewConsole(config.Endpoint, config.Console, transport)
		if err != nil {
			return nil, err
		}
	}
	noRedirect := func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &CoordinatedDeletionFence{config: config,
		client:         &http.Client{Transport: transport, Timeout: coordinationRequestTimeout, CheckRedirect: noRedirect},
		registryClient: &http.Client{Timeout: 10 * time.Second, CheckRedirect: noRedirect}}, nil
}

type coordinationBinding struct {
	Generation  string `json:"generation"`
	Owner       string `json:"owner"`
	OperationID string `json:"operation_id"`
	Kind        string `json:"kind"`
	Scope       string `json:"scope"`
	Fingerprint string `json:"fingerprint"`
	Target      string `json:"target"`
}
type coordinationReply struct {
	Msg  string `json:"msg"`
	Bean struct {
		Storage *struct {
			StorageID  string `json:"storage_id"`
			Generation string `json:"generation"`
			Mode       string `json:"mode"`
		} `json:"storage"`
		GCJob                 *cleanup.GCProgress `json:"gc_job"`
		StorageID             string              `json:"storage_id"`
		Generation            string              `json:"generation"`
		Images                []string            `json:"images"`
		Protocol              int                 `json:"protocol"`
		NewlyAdmitted         *bool               `json:"newly_admitted"`
		Recorded              *bool               `json:"recorded"`
		Permit                string              `json:"permit"`
		BindingFingerprint    string              `json:"binding_fingerprint"`
		RegistryReady         *bool               `json:"registry_ready"`
		RegionRecordsComplete *bool               `json:"region_records_complete"`
		Referenced            *bool               `json:"referenced"`
	} `json:"bean"`
}

func (f *CoordinatedDeletionFence) call(ctx context.Context, binding coordinationBinding, action string, body any) (coordinationReply, error) {
	path := "/v2/cleanup/stores/" + url.PathEscape(f.config.StorageID) + "/operations"
	if action != "" {
		path += "/" + binding.OperationID + "/" + action
	}
	return f.request(ctx, path, body, 65536)
}
func (f *CoordinatedDeletionFence) request(ctx context.Context, path string, body any, limit int64) (coordinationReply, error) {
	reply, status, err := f.requestStatus(ctx, path, body, limit)
	if err != nil {
		return reply, err
	}
	if status != http.StatusOK {
		return reply, ErrDeletion
	}
	return reply, nil
}
func (f *CoordinatedDeletionFence) requestStatus(ctx context.Context, path string, body any, limit int64) (coordinationReply, int, error) {
	var reply coordinationReply
	raw, err := json.Marshal(body)
	if err != nil {
		return reply, 0, cleanup.ErrInvalid
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, f.config.Endpoint+path, bytes.NewReader(raw))
	if err != nil {
		return reply, 0, ErrDeletion
	}
	request.GetBody = nil
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Token "+f.config.Token)
	response, err := f.client.Do(request)
	if err != nil {
		return reply, 0, ErrDeletion
	}
	defer response.Body.Close()
	if response.StatusCode == 401 || response.StatusCode == 403 {
		return reply, response.StatusCode, ErrAuthorization
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return reply, 0, ErrDeletion
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	if decoder.Decode(&reply) != nil || decoder.Decode(&struct{}{}) != io.EOF || (response.StatusCode == http.StatusOK && reply.Bean.Protocol != 1) {
		return coordinationReply{}, 0, ErrDeletion
	}
	return reply, response.StatusCode, nil
}
func (f *CoordinatedDeletionFence) WithManifestDeletion(ctx context.Context, resource cleanup.Resource, action func(context.Context) error) error {
	return f.withExecution(ctx, cleanup.ExecutionID(ctx), resource, action)
}
func (f *CoordinatedDeletionFence) withExecution(ctx context.Context, execution string, resource cleanup.Resource, action func(context.Context) error) error {
	if execution == "" || len(execution) > 128 || action == nil || resource.Locator == nil {
		return cleanup.ErrInvalid
	}
	locator := resource.Locator
	id, err := locator.ResourceID(resource.Cluster)
	artifact, artifactErr := locator.ArtifactID()
	if locator.StorageID != f.config.RegistryURL || resource.Cluster == "" || err != nil || artifactErr != nil || id != resource.ID || artifact != resource.ArtifactID || locator.Kind != "registry_manifest" || !repositoryPattern.MatchString(locator.Repository) || !digestPattern.MatchString(locator.Digest) {
		return cleanup.ErrInvalid
	}
	identity := sha256.Sum256([]byte(execution + "\x00" + f.config.StorageID + "\x00" + resource.ID))
	tags := append([]string{}, resource.Tags...)
	sort.Strings(tags)
	raw, _ := json.Marshal(struct {
		Artifact string
		Tags     []string
	}{artifact, tags})
	fingerprint := sha256.Sum256(raw)
	binding := coordinationBinding{Generation: f.config.Generation, Owner: "disk-cleanup", OperationID: hex.EncodeToString(identity[:]), Kind: "delete", Scope: locator.Repository, Fingerprint: hex.EncodeToString(fingerprint[:]), Target: locator.Digest}
	reply, err := f.call(ctx, binding, "", binding)
	if err != nil {
		return err
	}
	if reply.Bean.NewlyAdmitted == nil || !*reply.Bean.NewlyAdmitted {
		return ErrDeletion
	}
	finish := func(confirmed bool) error {
		ack, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		reply, err := f.call(ack, binding, "finish", struct {
			coordinationBinding
			Confirmed bool `json:"confirmed"`
		}{binding, confirmed})
		if err != nil {
			return err
		}
		if reply.Bean.Recorded == nil || !*reply.Bean.Recorded {
			return ErrDeletion
		}
		return nil
	}
	reply, err = f.call(ctx, binding, "registry-references", struct {
		coordinationBinding
		Tags []string `json:"tags"`
	}{binding, tags})
	if err == nil {
		if reply.Bean.RegionRecordsComplete == nil || !*reply.Bean.RegionRecordsComplete || reply.Bean.Referenced == nil {
			err = cleanup.ErrUnsupported
		} else if *reply.Bean.Referenced {
			err = cleanup.ErrConflict
		}
	}
	if err != nil {
		if ackErr := finish(true); ackErr != nil {
			return ackErr
		}
		return err
	}
	if err := f.config.VerifyReferences(ctx, resource); err != nil {
		if ackErr := finish(true); ackErr != nil {
			return ackErr
		}
		return err
	}
	reply, err = f.call(ctx, binding, "registry-permit", binding)
	if err != nil {
		if ackErr := finish(true); ackErr != nil {
			return ackErr
		}
		return err
	}
	permitted, err := WithManifestDeletionPermit(ctx, resource, reply.Bean.Permit)
	if err != nil {
		if ackErr := finish(true); ackErr != nil {
			return ackErr
		}
		return err
	}
	actionErr := action(permitted)
	if err := finish(actionErr == nil); err != nil {
		return err
	}
	return actionErr
}

// ReferenceImages is scan evidence only; deletion repeats the audit under its
// own durable admission. Unavailable or incomplete sources cannot certify rows.
func (f *CoordinatedDeletionFence) ReferenceImages(ctx context.Context) ([]string, error) {
	reply, err := f.request(ctx, "/v2/cleanup/stores/"+url.PathEscape(f.config.StorageID)+"/reference-inventory", struct {
		Generation string `json:"generation"`
	}{f.config.Generation}, 8<<20)
	if err != nil {
		return nil, err
	}
	// A producer can keep mutation admission busy while its current references
	// remain readable. Scan candidates are audited again under deletion admission.
	if reply.Bean.RegistryReady == nil || reply.Bean.StorageID != f.config.StorageID || reply.Bean.Generation != f.config.Generation || reply.Bean.RegionRecordsComplete == nil || !*reply.Bean.RegionRecordsComplete || reply.Bean.Images == nil || len(reply.Bean.Images) > 20000 {
		return nil, cleanup.ErrUnsupported
	}
	for _, image := range reply.Bean.Images {
		if image == "" || len(image) > 2048 || strings.ContainsAny(image, "\x00\r\n") || strings.Contains(image, "://") {
			return nil, cleanup.ErrInvalid
		}
	}
	return reply.Bean.Images, nil
}
