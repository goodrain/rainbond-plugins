// Package business reads the Console's scoped, sanitized inventory export.
// A business listing is not proof that an artifact is unreferenced or deletable.
package business

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

var ErrInventory = errors.New("business inventory incomplete")
var scopeName = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

type Config struct {
	Now                              func() time.Time
	ObservationFile                  string
	EnableRetirement                 bool
	URL, Enterprise, Region, KeyFile string
	AllowHTTP                        bool
	Key                              []byte
}
type Collector struct {
	now                func() time.Time
	mu                 sync.Mutex
	observationFile    string
	enableRetirement   bool
	observations       map[string]observation
	supported          map[string]bool
	base               *url.URL
	enterprise, region string
	key                []byte
	client             *http.Client
}
type Result struct {
	ReferencesComplete  bool
	CoreUpgradeRequired bool
	Resources           []cleanup.Resource
	FailedScopes        []string
}

func New(config Config) (*Collector, error) {
	u, err := url.Parse(config.URL)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") || (u.Scheme != "https" && !(config.AllowHTTP && u.Scheme == "http")) || !scopeName.MatchString(config.Enterprise) || !scopeName.MatchString(config.Region) {
		return nil, cleanup.ErrInvalid
	}
	key := append([]byte(nil), config.Key...)
	if len(key) == 0 {
		key, err = os.ReadFile(config.KeyFile)
		if err != nil {
			return nil, ErrInventory
		}
	}
	key = []byte(strings.TrimSpace(string(key)))
	if len(key) < 32 || len(key) > 65536 {
		return nil, cleanup.ErrInvalid
	}
	collector := &Collector{now: config.Now, observationFile: config.ObservationFile, enableRetirement: config.EnableRetirement, observations: map[string]observation{}, supported: map[string]bool{}, base: u, enterprise: config.Enterprise, region: config.Region, key: key, client: &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if err := collector.loadObservations(); err != nil {
		return nil, err
	}
	return collector, nil
}

func (c *Collector) Inventory(ctx context.Context, kind string) (Result, error) {
	return c.inventory(ctx, kind, false)
}

// ReferenceInventory reads anonymized protection evidence without changing the
// ordinary scan's idle clocks or enabling retirement of foreign records.
func (c *Collector) ReferenceInventory(ctx context.Context, kind string) (Result, error) {
	if kind != "templates" && kind != "snapshots" && kind != "components" {
		return Result{}, cleanup.ErrInvalid
	}
	return c.inventory(ctx, kind, true)
}

func (c *Collector) inventory(ctx context.Context, kind string, references bool) (Result, error) {
	if kind != "templates" && kind != "versions" && kind != "snapshots" && kind != "uploads" && !(references && kind == "components") {
		return Result{}, cleanup.ErrInvalid
	}
	result := Result{ReferencesComplete: true, Resources: []cleanup.Resource{}, FailedScopes: []string{}}
	cursor, upper := int64(0), int64(0)
	seen := map[int64]bool{}
	ids := map[string]bool{}
	failedScopes := map[string]bool{}
	uploadRows := map[string][]byte{}
	for n := 0; n < 1000; n++ {
		target := *c.base
		target.Path = "/console/cleanup/internal/inventory/" + c.enterprise + "/" + c.region
		target.RawQuery = url.Values{"kind": []string{kind}, "cursor": []string{strconv.FormatInt(cursor, 10)}, "upper": []string{strconv.FormatInt(upper, 10)}}.Encode()
		if references {
			query := target.Query()
			query.Set("reference_scope", "registry")
			target.RawQuery = query.Encode()
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
		if err != nil {
			return Result{}, ErrInventory
		}
		at := strconv.FormatInt(time.Now().Unix(), 10)
		raw := strings.Join([]string{"cleanup-inventory-v1", "GET", target.RequestURI(), c.enterprise, c.region, at}, "\n")
		mac := hmac.New(sha256.New, c.key)
		mac.Write([]byte(raw))
		req.Header.Set("X-Cleanup-Source-Time", at)
		req.Header.Set("X-Cleanup-Source-Signature", hex.EncodeToString(mac.Sum(nil)))
		resp, err := c.client.Do(req)
		if err != nil {
			return Result{}, ErrInventory
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, (16<<20)+1))
		resp.Body.Close()
		if resp.StatusCode != 200 || readErr != nil || len(body) > 16<<20 {
			return Result{}, ErrInventory
		}
		var page struct {
			ReferenceScope     string             `json:"referenceScope"`
			ReferencesComplete *bool              `json:"referencesComplete"`
			Enterprise         string             `json:"enterprise"`
			Region             string             `json:"region"`
			Kind               string             `json:"kind"`
			Cursor             int64              `json:"cursor"`
			Upper              int64              `json:"upper"`
			Resources          []cleanup.Resource `json:"resources"`
			FailedScopes       []string           `json:"failedScopes"`
		}
		if json.Unmarshal(body, &page) != nil || page.Resources == nil || page.Enterprise != c.enterprise || page.Region != c.region || page.Kind != kind || page.Upper < 0 || (n > 0 && page.Upper != upper) {
			return Result{}, ErrInventory
		}
		if page.ReferencesComplete == nil || !*page.ReferencesComplete || len(page.FailedScopes) > 0 {
			result.ReferencesComplete = false
		}
		expectedScope := ""
		if references {
			expectedScope = "registry"
		}
		if page.ReferenceScope != expectedScope {
			return Result{}, ErrInventory
		}
		upper = page.Upper
		for _, r := range page.Resources {
			category := "templates"
			if kind == "versions" {
				category = "rollbacks"
			}
			if kind == "uploads" {
				category = "uploads"
			}
			if r.ID == "" || r.Cluster != c.region || r.Category != category {
				return Result{}, ErrInventory
			}
			if kind == "uploads" && r.ResourceType == "upload_package" {
				prefix := "upload-package:" + r.Cluster + ":"
				event := strings.TrimPrefix(r.ID, prefix)
				artifact, valid := cleanup.UploadEventArtifactID(r.Cluster, event)
				if !valid || prefix+event != r.ID {
					return Result{}, ErrInventory
				}
				r.ArtifactID = artifact
			}
			if ids[r.ID] {
				encoded, err := json.Marshal(r)
				if kind != "uploads" || err != nil || !bytes.Equal(uploadRows[r.ID], encoded) {
					return Result{}, ErrInventory
				}
				continue
			}
			if kind == "uploads" {
				encoded, err := json.Marshal(r)
				if err != nil {
					return Result{}, ErrInventory
				}
				uploadRows[r.ID] = encoded
			}
			ids[r.ID] = true
			if !r.Observed {
				result.ReferencesComplete = false
			}
			if references {
				r.Retirement = nil
			} else if kind == "versions" {
				r.RetirementSelfReferences = []string{"region-retained-references"}
			} else if kind == "templates" {
				prefix := "template:" + c.region + ":"
				id := strings.TrimPrefix(r.ID, prefix)
				if id != r.ID {
					if _, parseErr := strconv.ParseInt(id, 10, 64); parseErr == nil {
						mac := hmac.New(sha256.New, c.key)
						mac.Write([]byte("templates:" + id))
						r.RetirementSelfReferences = []string{"reference:" + hex.EncodeToString(mac.Sum(nil))}
					}
				}
			}

			if kind == "versions" && r.Protection == "core_upgrade_required" {
				result.CoreUpgradeRequired = true
				result.ReferencesComplete = false
			}
			if references || (kind != "templates" && kind != "versions") {
				r.UnusedSince = nil
			}
			r.Actions = []cleanup.Reference{}
			r.Decision = "protected"
			if kind == "uploads" && r.Protection == "referenced" {
				r.UsageStatus = "referenced"
				r.Reason = "referenced"
			} else {
				r.Protection = "reference_unknown"
				r.Reason = "reference_unknown"
			}
			result.Resources = append(result.Resources, r)
		}
		for _, failure := range page.FailedScopes {
			if failure != "" && !failedScopes[failure] {
				result.FailedScopes = append(result.FailedScopes, failure)
				failedScopes[failure] = true
			}
		}
		if len(result.Resources) > 20000 || len(result.FailedScopes) > 20000 {
			return Result{}, ErrInventory
		}
		if page.Cursor == 0 {
			if references {
				return result, nil
			}
			if kind == "snapshots" {
				for n := range result.Resources {
					result.Resources[n].Retirement = nil
				}
				return result, nil
			}
			if kind == "versions" {
				normalizeBuildVersionRanks(result.Resources)
			}
			if err := c.applyEvidence(&result, kind, c.observationTime()); err != nil {
				return Result{}, err
			}
			return result, nil
		}
		if page.Cursor <= cursor || page.Cursor > upper || seen[page.Cursor] {
			return Result{}, ErrInventory
		}
		cursor = page.Cursor
		seen[cursor] = true
	}
	return Result{}, ErrInventory
}

func normalizeBuildVersionRanks(resources []cleanup.Resource) {
	groups := map[string][]int{}
	for index := range resources {
		row := &resources[index]
		if row.Retirement == nil || row.Retirement.Kind != "build_version" {
			continue
		}
		var expected struct {
			ServiceID string `json:"service_id"`
		}
		if json.Unmarshal(row.Retirement.Expected, &expected) != nil || expected.ServiceID == "" {
			continue
		}
		groups[expected.ServiceID] = append(groups[expected.ServiceID], index)
	}
	for _, indices := range groups {
		if len(indices) < 2 {
			continue
		}
		sort.SliceStable(indices, func(i, j int) bool {
			left, right := resources[indices[i]], resources[indices[j]]
			if left.UnusedSince == nil || right.UnusedSince == nil {
				if left.UnusedSince == nil && right.UnusedSince == nil {
					return left.ID > right.ID
				}
				return left.UnusedSince != nil
			}
			if left.UnusedSince.Equal(*right.UnusedSince) {
				return left.ID > right.ID
			}
			return left.UnusedSince.After(*right.UnusedSince)
		})
		for rank, index := range indices {
			resources[index].Retirement.Rank = rank + 1
		}
	}
}
