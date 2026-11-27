package cluster

import (
	"context"
	"strings"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	datav1 "github.com/apecloud/kubeblocks/apis/dataprotection/v1alpha1"
	ops "github.com/apecloud/kubeblocks/apis/operations/v1alpha1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/kbkit"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

// Simulate only the controller's creation of the destination Cluster. This
// checks adapter associations, not database data restoration or readiness.
type restoreFixtureClient struct {
	client.Client
	source *kb.Cluster
}

func (c *restoreFixtureClient) Create(ctx context.Context, object client.Object, options ...client.CreateOption) error {
	if err := c.Client.Create(ctx, object, options...); err != nil {
		return err
	}
	if operation, ok := object.(*ops.OpsRequest); ok && operation.Spec.Type == ops.RestoreType {
		restored := c.source.DeepCopy()
		restored.ObjectMeta = metav1.ObjectMeta{Name: operation.Spec.ClusterName, Namespace: operation.Namespace}
		return c.Client.Create(ctx, restored)
	}
	return nil
}

func TestClickHouseRestoreAssociatesNewComponent(t *testing.T) {
	source := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "analytics-abcd", Namespace: "team", Labels: map[string]string{engine.TypeLabel: "clickhouse", index.ServiceIDLabel: "old"}}, Spec: kb.ClusterSpec{ComponentSpecs: []kb.ClusterComponentSpec{{Name: "clickhouse", ComponentDef: "clickhouse-1.0.1", Replicas: 1}}}}
	backup := &datav1.Backup{ObjectMeta: metav1.ObjectMeta{Name: "backup", Namespace: "team", Labels: map[string]string{"app.kubernetes.io/instance": source.Name}}, Status: datav1.BackupStatus{Phase: datav1.BackupPhaseCompleted}}
	c := &restoreFixtureClient{Client: testutil.NewFakeClient(source, backup), source: source}
	name, err := NewService(c).RestoreFromBackup(context.Background(), "old", "new", "backup")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(name, "-clickhouse") {
		t.Fatal("restored Rainbond component points to the wrong data component")
	}
	restored, err := kbkit.GetClusterByServiceID(context.Background(), c, "new")
	if err != nil {
		t.Fatal(err)
	}
	if restored.Name == source.Name || kbkit.ClusterType(restored) != "clickhouse" {
		t.Fatal("restore must bind a new cluster and retain its engine identity")
	}
	backup.Labels["app.kubernetes.io/instance"] = "unrelated"
	if err := c.Update(context.Background(), backup); err != nil {
		t.Fatal(err)
	}
	if _, err := NewService(c).RestoreFromBackup(context.Background(), "old", "another", "backup"); err == nil {
		t.Fatal("backup from a different cluster accepted")
	}
}
