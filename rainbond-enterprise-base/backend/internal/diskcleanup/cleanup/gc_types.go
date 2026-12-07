package cleanup

import "time"

// GCTarget is persisted with confirmation so restart cannot retarget a GC task.
type GCTarget struct {
	StorageID   string `json:"storageId"`
	Generation  string `json:"generation"`
	RegistryURL string `json:"registryUrl"`
}

// GCMeasurement contains actual target-filesystem observations from Core.
type GCMeasurement struct {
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

// GCProgress describes the original operation, never a fabricated reclaimed size.
type GCProgress struct {
	ExecutorState string         `json:"executor_state,omitempty"`
	StorageID     string         `json:"storage_id"`
	Generation    string         `json:"generation"`
	OperationID   string         `json:"operation_id"`
	State         string         `json:"state"`
	Outcome       string         `json:"outcome,omitempty"`
	JobNamespace  string         `json:"job_namespace,omitempty"`
	JobName       string         `json:"job_name,omitempty"`
	JobUID        string         `json:"job_uid,omitempty"`
	PodName       string         `json:"pod_name,omitempty"`
	PodUID        string         `json:"pod_uid,omitempty"`
	Before        *GCMeasurement `json:"before,omitempty"`
	After         *GCMeasurement `json:"after,omitempty"`
}
