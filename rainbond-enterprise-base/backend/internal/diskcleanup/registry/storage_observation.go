package registry

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type coordinatedStorageMeasurement struct {
	Protocol           int       `json:"protocol"`
	StorageID          string    `json:"storage_id"`
	Generation         string    `json:"generation"`
	BindingFingerprint string    `json:"binding_fingerprint"`
	FilesystemID       string    `json:"filesystem_id"`
	ObservedAt         time.Time `json:"observed_at"`
	TotalBytes         uint64    `json:"total_bytes"`
	FreeBytes          uint64    `json:"free_bytes"`
	AvailableBytes     uint64    `json:"available_bytes"`
	TotalInodes        *uint64   `json:"total_inodes"`
	FreeInodes         *uint64   `json:"free_inodes"`
}

// StorageObservation reads actual counters from the bound Registry sidecar.
// The Core-issued permit is read-only, short-lived and unrelated to deletion.
func (f *CoordinatedDeletionFence) StorageObservation(ctx context.Context) (cleanup.StorageObservation, error) {
	unknown := cleanup.StorageObservation{Status: "unavailable", Reason: "registry_storage_unavailable", ObservedAt: time.Now().UTC()}
	reply, err := f.request(ctx, "/v2/cleanup/stores/"+f.config.StorageID+"/observation-permit", map[string]string{"generation": f.config.Generation}, 65536)
	if err != nil || reply.Bean.Permit == "" || len(reply.Bean.BindingFingerprint) != 64 {
		return unknown, ErrDeletion
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, f.config.RegistryURL+"/storagez", nil)
	if err != nil {
		return unknown, ErrDeletion
	}
	request.Header.Set("X-Rainbond-Storage-Observation", reply.Bean.Permit)
	response, err := f.registryClient.Do(request)
	if err != nil {
		return unknown, ErrDeletion
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return unknown, ErrDeletion
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 65537))
	if err != nil || len(data) > 65536 {
		return unknown, ErrDeletion
	}
	var measured coordinatedStorageMeasurement
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&measured) != nil || decoder.Decode(&struct{}{}) != io.EOF || measured.Protocol != 1 || measured.StorageID != f.config.StorageID || measured.Generation != f.config.Generation || measured.BindingFingerprint != reply.Bean.BindingFingerprint || measured.FilesystemID == "" || measured.ObservedAt.IsZero() || measured.ObservedAt.After(time.Now().Add(5*time.Second)) || measured.TotalBytes == 0 || measured.FreeBytes > measured.TotalBytes || measured.AvailableBytes > measured.FreeBytes || (measured.TotalInodes == nil) != (measured.FreeInodes == nil) {
		return unknown, ErrDeletion
	}
	if measured.TotalInodes != nil && (*measured.TotalInodes == 0 || *measured.FreeInodes > *measured.TotalInodes) {
		return unknown, ErrDeletion
	}
	used := measured.TotalBytes - measured.FreeBytes
	result := cleanup.StorageObservation{Status: "ready", ObservedAt: measured.ObservedAt, CapacityBytes: &measured.TotalBytes, UsedBytes: &used, AvailableBytes: &measured.AvailableBytes, TotalInodes: measured.TotalInodes, FreeInodes: measured.FreeInodes}
	return result, nil
}
