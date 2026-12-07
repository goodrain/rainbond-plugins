// Package objectstore inventories explicitly managed temporary prefixes only.
// Creation time is never treated as proof of last use or lack of business references.
package objectstore

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/credentials"
	"github.com/aws/aws-sdk-go/aws/request"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

var ErrInventory = errors.New("object inventory incomplete")
var ErrMultipartInventory = errors.New("multipart prefix inventory unsupported")

type Config struct {
	Endpoint, Bucket, Prefix, AccessKeyFile, SecretKeyFile string
	AllowHTTP                                              bool
	MaxObjects                                             int
}
type Collector struct {
	config Config
	client *s3.S3
}

func New(c Config) (*Collector, error) {
	u, err := url.Parse(c.Endpoint)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") || (u.Scheme != "https" && !(c.AllowHTTP && u.Scheme == "http")) {
		return nil, cleanup.ErrInvalid
	}
	if c.Bucket == "" || strings.ContainsAny(c.Bucket, "/\\") || c.Prefix == "" || c.Prefix == "/" || strings.Contains(c.Prefix, "..") || strings.HasPrefix(c.Prefix, "/") || !strings.HasSuffix(c.Prefix, "/") {
		return nil, cleanup.ErrInvalid
	}
	a, err := os.ReadFile(c.AccessKeyFile)
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(c.SecretKeyFile)
	if err != nil {
		return nil, err
	}
	access, secret := strings.TrimSpace(string(a)), strings.TrimSpace(string(b))
	if access == "" || secret == "" {
		return nil, cleanup.ErrInvalid
	}
	if c.MaxObjects <= 0 {
		c.MaxObjects = 10000
	}
	client := &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	sess, err := session.NewSession(&aws.Config{Endpoint: aws.String(c.Endpoint), Region: aws.String("us-east-1"), S3ForcePathStyle: aws.Bool(true), DisableRestProtocolURICleaning: aws.Bool(true), Credentials: credentials.NewStaticCredentials(access, secret, ""), HTTPClient: client, MaxRetries: aws.Int(1)})
	if err != nil {
		return nil, ErrInventory
	}
	c.Endpoint = u.Scheme + "://" + u.Host
	return &Collector{config: c, client: s3.New(sess)}, nil
}
func (c *Collector) Inventory(ctx context.Context, region string) ([]cleanup.Resource, error) {
	// MinIO's prefix listing can return an empty successful response even when
	// uploads exist under that prefix. Do not claim complete multipart coverage.
	minioListing := false
	versioning, err := c.client.GetBucketVersioningWithContext(ctx, &s3.GetBucketVersioningInput{Bucket: aws.String(c.config.Bucket)}, func(req *request.Request) {
		req.Handlers.Complete.PushBack(func(done *request.Request) {
			if done.HTTPResponse != nil && strings.EqualFold(done.HTTPResponse.Header.Get("Server"), "MinIO") {
				minioListing = true
			}
		})
	})
	if err != nil {
		return nil, ErrInventory
	}
	rows := []cleanup.Resource{}
	seen := map[string]bool{}
	invalid := false
	appendRow := func(key, version, kind string, size int64, modified *time.Time) bool {
		if !strings.HasPrefix(key, c.config.Prefix) || key == c.config.Prefix || size < 0 {
			invalid = true
			return false
		}
		locator := cleanup.ResourceLocator{Kind: kind, StorageID: c.config.Endpoint, Bucket: c.config.Bucket, Key: key}
		switch kind {
		case "object":
			locator.ETag = version
		case "object_version", "delete_marker":
			locator.Kind = "object_version"
			locator.VersionID = version
		case "multipart":
			locator.UploadID = version
		}
		id, err := locator.ResourceID(region)
		if err != nil {
			invalid = true
			return false
		}
		if seen[id] {
			invalid = true
			return false
		}
		seen[id] = true
		if len(rows) >= c.config.MaxObjects {
			invalid = true
			return false
		}
		artifactID, err := locator.ArtifactID()
		if err != nil {
			invalid = true
			return false
		}
		known := kind != "delete_marker"
		rows = append(rows, cleanup.Resource{ID: id, SizeKnown: &known, LastModified: modified, ArtifactID: artifactID, Locator: &locator, Cluster: region, Category: "uploads", ResourceType: kind, Name: key, Owner: c.config.Bucket, SizeBytes: uint64(size), Protection: "reference_unknown", Observed: true, Decision: "protected", Reason: "reference_unknown", Actions: []cleanup.Reference{}})
		return true
	}
	if aws.StringValue(versioning.Status) == s3.BucketVersioningStatusEnabled || aws.StringValue(versioning.Status) == s3.BucketVersioningStatusSuspended {
		err = c.client.ListObjectVersionsPagesWithContext(ctx, &s3.ListObjectVersionsInput{Bucket: aws.String(c.config.Bucket), Prefix: aws.String(c.config.Prefix), MaxKeys: aws.Int64(1000)}, func(page *s3.ListObjectVersionsOutput, last bool) bool {
			for _, marker := range page.DeleteMarkers {
				if marker.Key == nil || marker.VersionId == nil || !appendRow(*marker.Key, *marker.VersionId, "delete_marker", 0, marker.LastModified) {
					invalid = true
					return false
				}
			}
			for _, object := range page.Versions {
				if object.VersionId == nil || object.Key == nil || object.Size == nil || !appendRow(*object.Key, *object.VersionId, "object_version", *object.Size, object.LastModified) {
					invalid = true
					return false
				}
			}
			return true
		})
	} else {
		err = c.client.ListObjectsV2PagesWithContext(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(c.config.Bucket), Prefix: aws.String(c.config.Prefix), MaxKeys: aws.Int64(1000)}, func(page *s3.ListObjectsV2Output, last bool) bool {
			for _, object := range page.Contents {
				if object.Key == nil || object.Size == nil || object.ETag == nil || !appendRow(*object.Key, *object.ETag, "object", *object.Size, object.LastModified) {
					invalid = true
					return false
				}
			}
			return true
		})
	}
	if err != nil || invalid {
		return nil, ErrInventory
	}
	err = c.client.ListMultipartUploadsPagesWithContext(ctx, &s3.ListMultipartUploadsInput{Bucket: aws.String(c.config.Bucket), Prefix: aws.String(c.config.Prefix), MaxUploads: aws.Int64(1000)}, func(page *s3.ListMultipartUploadsOutput, last bool) bool {
		for _, upload := range page.Uploads {
			if upload.Key == nil || upload.UploadId == nil || !strings.HasPrefix(aws.StringValue(upload.Key), c.config.Prefix) {
				invalid = true
				return false
			}
			var size int64
			var lastModified *time.Time
			parts := map[int64]bool{}
			partErr := c.client.ListPartsPagesWithContext(ctx, &s3.ListPartsInput{Bucket: aws.String(c.config.Bucket), Key: upload.Key, UploadId: upload.UploadId, MaxParts: aws.Int64(1000)}, func(p *s3.ListPartsOutput, last bool) bool {
				for _, part := range p.Parts {
					if part.Size == nil || part.PartNumber == nil || *part.Size < 0 || parts[*part.PartNumber] || *part.Size > int64(^uint64(0)>>1)-size {
						invalid = true
						return false
					}
					parts[*part.PartNumber] = true
					size += *part.Size
					if part.LastModified != nil && (lastModified == nil || part.LastModified.After(*lastModified)) {
						at := *part.LastModified
						lastModified = &at
					}
				}
				return len(parts) <= 10000
			})
			if partErr != nil || invalid || len(parts) > 10000 || !appendRow(*upload.Key, *upload.UploadId, "multipart", size, lastModified) {
				invalid = true
				return false
			}
		}
		return true
	})
	if err != nil || invalid {
		return nil, ErrInventory
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].ID < rows[j].ID })
	if minioListing {
		return rows, ErrMultipartInventory
	}
	return rows, nil
}
