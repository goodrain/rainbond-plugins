package backup

import (
	"context"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestMinIOBackupScheduleRejected(t *testing.T) {
	cluster := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "objects", Namespace: "team", Labels: map[string]string{engine.TypeLabel: "minio", index.ServiceIDLabel: "svc"}}}
	svc := NewService(testutil.NewFakeClient(cluster))
	if err := svc.ReScheduleBackup(context.Background(), model.BackupScheduleInput{RBDService: model.RBDService{ServiceID: "svc"}, ClusterBackup: model.ClusterBackup{BackupRepo: "repo"}}); err == nil {
		t.Fatal("MinIO itself does not implement backup; S3 BackupRepo capability must not enable it")
	}
}
