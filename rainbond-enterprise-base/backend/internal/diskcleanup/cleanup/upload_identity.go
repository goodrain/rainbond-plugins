package cleanup

import "regexp"

var uploadEventIdentity = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
var uploadClusterIdentity = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$`)

// UploadEventArtifactID joins physical replicas of one server-owned upload
// event inside a cluster. It is reference identity only, never a filesystem path.
func UploadEventArtifactID(cluster, event string) (string, bool) {
	if !uploadClusterIdentity.MatchString(cluster) || !uploadEventIdentity.MatchString(event) {
		return "", false
	}
	return "upload-event:" + cluster + ":" + event, true
}
