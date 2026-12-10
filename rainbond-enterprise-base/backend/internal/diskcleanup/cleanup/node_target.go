package cleanup

// ManagedTarget records a node-observed immutable selection. StorageID resolves
// through operator configuration; no client-supplied filesystem path is used.
type ManagedTarget struct {
	Kind        string `json:"kind,omitempty"`
	NodeUID     string `json:"nodeUid"`
	StorageID   string `json:"storageId"`
	Entry       string `json:"entry"`
	Fingerprint string `json:"fingerprint"`
}
