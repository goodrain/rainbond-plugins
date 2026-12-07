package business

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

var retirementPart = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
var operationPart = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
var uploadIdentityPart = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

var ErrAuthorization = errors.New("retirement authorization denied")

type observation struct {
	Kind        string    `json:"kind"`
	Fingerprint string    `json:"fingerprint"`
	Since       time.Time `json:"since"`
	LastSeen    time.Time `json:"lastSeen"`
	Count       int       `json:"count"`
}
type observationState struct {
	Enterprise string                 `json:"enterprise"`
	Region     string                 `json:"region"`
	Items      map[string]observation `json:"items"`
}

func (c *Collector) loadObservations() error {
	if c.observationFile == "" {
		return nil
	}
	raw, err := os.ReadFile(c.observationFile)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return ErrInventory
	}
	var state observationState
	if json.Unmarshal(raw, &state) != nil || state.Enterprise != c.enterprise || state.Region != c.region || state.Items == nil {
		return ErrInventory
	}
	c.observations = state.Items
	return nil
}
func (c *Collector) saveObservations() error {
	if c.observationFile == "" {
		return nil
	}
	raw, err := json.Marshal(observationState{Enterprise: c.enterprise, Region: c.region, Items: c.observations})
	if err != nil {
		return ErrInventory
	}
	if err := statefile.Write(c.observationFile, raw); err != nil {
		return ErrInventory
	}
	return nil
}

func validTarget(row cleanup.Resource) (map[string]json.RawMessage, bool) {
	target := row.Retirement
	if !row.Observed || target == nil || target.Protocol != 1 || target.Rank < 1 || target.Rank > 100000 {
		return nil, false
	}
	var expected map[string]json.RawMessage
	if json.Unmarshal(target.Expected, &expected) != nil {
		return nil, false
	}
	stringValue := func(key string) string { var value string; _ = json.Unmarshal(expected[key], &value); return value }
	if target.Kind == "build_version" && row.Category == "rollbacks" && row.ResourceType == "build_version" {
		if len(expected) != 6 || stringValue("event_id") == "" || stringValue("image") == "" || stringValue("current_version") == "" || stringValue("current_version") == stringValue("version") {
			return nil, false
		}
		if row.ID != "version:"+row.Cluster+":"+stringValue("service_id")+":"+stringValue("version") {
			return nil, false
		}
	} else if target.Kind == "template_version" && row.Category == "templates" && row.ResourceType == "template_version" {
		var id int64
		if json.Unmarshal(expected["id"], &id) != nil || id <= 0 || len(expected) != 5 || stringValue("app_id") == "" || stringValue("content_hash") == "" || stringValue("version") == "" || row.ID != "template:"+row.Cluster+":"+strconv.FormatInt(id, 10) {
			return nil, false
		}
	} else if target.Kind == "upload_chunks" && row.Category == "uploads" && row.ResourceType == "upload_chunks" {
		var idleDays int
		if len(expected) != 5 || stringValue("session_id") == "" || stringValue("event_id") == "" ||
			len(stringValue("state_fingerprint")) != 64 || len(stringValue("storage_fingerprint")) != 64 ||
			json.Unmarshal(expected["idle_days"], &idleDays) != nil || idleDays < 1 || idleDays > 365 ||
			row.ID != "upload-chunks:"+row.Cluster+":"+stringValue("session_id") {
			return nil, false
		}
		for _, field := range []string{"session_id", "event_id"} {
			value := stringValue(field)
			if !uploadIdentityPart.MatchString(value) {
				return nil, false
			}
		}
		for _, field := range []string{"state_fingerprint", "storage_fingerprint"} {
			decoded, err := hex.DecodeString(stringValue(field))
			if err != nil || hex.EncodeToString(decoded) != stringValue(field) {
				return nil, false
			}
		}
		return expected, true
	} else {
		return nil, false
	}
	var activation string
	if json.Unmarshal(expected["activation_revision"], &activation) != nil || len(activation) > 64 {
		return nil, false
	}
	for _, field := range []string{"version"} {
		value := stringValue(field)
		if !retirementPart.MatchString(value) || value == "." || value == ".." {
			return nil, false
		}
	}
	return expected, true
}

func (c *Collector) applyEvidence(result *Result, kind string, now time.Time) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.observations == nil {
		c.observations = map[string]observation{}
	}
	if c.supported == nil {
		c.supported = map[string]bool{}
	}
	seen := map[string]bool{}
	c.supported[kind] = false
	for n := range result.Resources {
		row := &result.Resources[n]
		sourceSince := row.UnusedSince
		row.UnusedSince = nil
		seen[row.ID] = true
		expected, valid := validTarget(*row)
		if !valid {
			delete(c.observations, row.ID)
			row.Retirement = nil
			continue
		}
		c.supported[kind] = true
		// Other deployments do not reset an old version's idle clock. Its own activation checkpoint does.
		delete(expected, "current_version")
		raw, _ := json.Marshal(expected)
		if (kind == "templates" || kind == "versions") && sourceSince != nil && !sourceSince.IsZero() && !sourceSince.After(now) {
			raw = append(raw, []byte("\n"+sourceSince.UTC().Format(time.RFC3339Nano))...)
		} else {
			sourceSince = nil
		}
		digest := sha256.Sum256(raw)
		fingerprint := hex.EncodeToString(digest[:])
		previous, exists := c.observations[row.ID]
		if !exists || previous.Fingerprint != fingerprint || previous.Since.IsZero() || now.Before(previous.LastSeen) {
			previous = observation{Kind: kind, Fingerprint: fingerprint, Since: now}
		}
		if now.After(previous.LastSeen) {
			previous.Count++
		}
		previous.LastSeen = now
		c.observations[row.ID] = previous
		if previous.Count < 2 {
			continue
		}
		unusedSince := previous.Since
		if sourceSince != nil {
			unusedSince = *sourceSince
		}
		row.Protection = ""
		row.UnusedSince = &unusedSince
		row.UsageStatus = "unreferenced"
		row.References = []cleanup.Reference{{Key: row.ID, Kind: row.Category, Name: row.Name, Rank: row.Retirement.Rank, UnusedSince: &unusedSince}}
	}
	for id, item := range c.observations {
		if item.Kind == kind && !seen[id] {
			delete(c.observations, id)
		}
	}
	return c.saveObservations()
}

func (c *Collector) CanRetire(category string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	kind := category
	if kind == "rollbacks" {
		kind = "versions"
	}
	return c.enableRetirement && (category == "templates" || category == "rollbacks" || category == "uploads") && c.supported[kind]
}

// CanInspectRetirement validates a saved immutable retirement target without
// depending on a new inventory scan. Inspection is read-only and cannot enable
// retirement for any resource kind.
func (c *Collector) CanInspectRetirement(resource cleanup.Resource) bool {
	if !c.enableRetirement || resource.Retirement == nil {
		return false
	}
	switch resource.Retirement.Kind {
	case "upload_chunks", "build_version", "template_version":
	default:
		return false
	}
	_, valid := validTarget(resource)
	return valid
}

// InspectRetirement reads the original record or upload operation result. It uses a
// distinct signature domain and endpoint from Retire, so verification can never
// replay a destructive request.
func (c *Collector) InspectRetirement(ctx context.Context, resource cleanup.Resource, operationID string) (string, error) {
	if !c.CanInspectRetirement(resource) {
		return "", cleanup.ErrUnsupported
	}
	principal := access.FromContext(ctx)
	if principal.Actor == "" || principal.Enterprise != c.enterprise || principal.Region != c.region || !operationPart.MatchString(operationID) {
		return "", ErrAuthorization
	}
	body, err := json.Marshal(struct {
		Actor       string          `json:"actor"`
		OperationID string          `json:"operationId"`
		Kind        string          `json:"kind"`
		Expected    json.RawMessage `json:"expected"`
	}{principal.Actor, operationID, resource.Retirement.Kind, resource.Retirement.Expected})
	if err != nil {
		return "", ErrInventory
	}
	target := *c.base
	target.Path = "/console/cleanup/internal/inspect/" + c.enterprise + "/" + c.region
	at := strconv.FormatInt(time.Now().Unix(), 10)
	digest := sha256.Sum256(body)
	payload := "cleanup-retirement-inspect-v1\nPOST\n" + target.RequestURI() + "\n" + c.enterprise + "\n" + c.region + "\n" + at + "\n" + hex.EncodeToString(digest[:])
	mac := hmac.New(sha256.New, c.key)
	_, _ = mac.Write([]byte(payload))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), bytes.NewReader(body))
	if err != nil {
		return "", ErrInventory
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Cleanup-Inspection-Time", at)
	req.Header.Set("X-Cleanup-Inspection-Signature", hex.EncodeToString(mac.Sum(nil)))
	response, err := c.client.Do(req)
	if err != nil {
		return "", ErrInventory
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case 401, 403:
		return "", ErrAuthorization
	case 404, 405, 501:
		return "", cleanup.ErrUnsupported
	}
	if response.StatusCode != 200 {
		return "", ErrInventory
	}
	var receipt struct {
		OperationID string `json:"operationId"`
		State       string `json:"state"`
		RecordState string `json:"recordState"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 65537)).Decode(&receipt) != nil || receipt.OperationID != operationID {
		return "", ErrInventory
	}
	if resource.Retirement.Kind == "upload_chunks" {
		if receipt.State != "deleted" && receipt.State != "present" && receipt.State != "unknown" {
			return "", ErrInventory
		}
		return receipt.State, nil
	}
	if receipt.RecordState != "present" && receipt.RecordState != "absent" {
		return "", ErrInventory
	}
	return receipt.RecordState, nil
}

func (c *Collector) Retire(ctx context.Context, resource cleanup.Resource, operationID string) error {
	if !c.CanRetire(resource.Category) {
		return cleanup.ErrUnsupported
	}
	if _, valid := validTarget(resource); !valid {
		return cleanup.ErrInvalid
	}
	principal := access.FromContext(ctx)
	if principal.Actor == "" || principal.Enterprise != c.enterprise || principal.Region != c.region || !operationPart.MatchString(operationID) {
		return ErrAuthorization
	}
	body, err := json.Marshal(struct {
		Actor       string          `json:"actor"`
		OperationID string          `json:"operationId"`
		Kind        string          `json:"kind"`
		Expected    json.RawMessage `json:"expected"`
	}{principal.Actor, operationID, resource.Retirement.Kind, resource.Retirement.Expected})
	if err != nil {
		return ErrInventory
	}
	target := *c.base
	target.Path = "/console/cleanup/internal/retire/" + c.enterprise + "/" + c.region
	at := strconv.FormatInt(time.Now().Unix(), 10)
	digest := sha256.Sum256(body)
	payload := "cleanup-retirement-v1\nPOST\n" + target.RequestURI() + "\n" + c.enterprise + "\n" + c.region + "\n" + at + "\n" + hex.EncodeToString(digest[:])
	mac := hmac.New(sha256.New, c.key)
	_, _ = mac.Write([]byte(payload))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), bytes.NewReader(body))
	if err != nil {
		return ErrInventory
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Cleanup-Retirement-Time", at)
	req.Header.Set("X-Cleanup-Retirement-Signature", hex.EncodeToString(mac.Sum(nil)))
	response, err := c.client.Do(req)
	if err != nil {
		return ErrInventory
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case 401, 403:
		return ErrAuthorization
	case 409:
		return cleanup.ErrConflict
	case 404, 405, 501:
		return cleanup.ErrUnsupported
	}
	if response.StatusCode != 200 {
		return ErrInventory
	}
	var receipt struct {
		OperationID   string `json:"operationId"`
		RecordRetired bool   `json:"record_retired"`
		ImageDeleted  *bool  `json:"image_deleted"`
		ChunksDeleted *bool  `json:"chunks_deleted"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 65537)).Decode(&receipt) != nil || receipt.OperationID != operationID || !receipt.RecordRetired || receipt.ImageDeleted == nil || *receipt.ImageDeleted {
		return ErrInventory
	}
	if resource.Retirement.Kind == "upload_chunks" && (receipt.ChunksDeleted == nil || !*receipt.ChunksDeleted) {
		return ErrInventory
	}
	return nil
}

func (c *Collector) observationTime() time.Time {
	if c.now != nil {
		return c.now().UTC()
	}
	return time.Now().UTC()
}
