package cluster

import (
	"context"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestAdditionalEngineAccountsAndClientServices(t *testing.T) {
	for _, tc := range []struct {
		kind, component, secret string
		port                    int32
	}{
		{"mongodb", "mongodb", "db-mongodb-account-root", 27017},
		{"elasticsearch", "mdit", "db-mdit-account-elastic", 9200},
		{"minio", "minio", "db-minio-account-root", 9000},
		{"clickhouse", "clickhouse", "db-clickhouse-account-admin", 9000},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			cluster := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "db", Namespace: "team", Labels: map[string]string{engine.TypeLabel: tc.kind, index.ServiceIDLabel: "svc"}}}
			if tc.kind == "elasticsearch" {
				cluster.Spec.ComponentSpecs = []kb.ClusterComponentSpec{{Name: "mdit", TLS: true}}
			}
			secret := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: tc.secret, Namespace: "team"}, Data: map[string][]byte{"username": []byte("account"), "password": []byte("$DB_PASSWORD")}}
			service := &corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: "client", Namespace: "team", Labels: map[string]string{"app.kubernetes.io/instance": "db", "apps.kubeblocks.io/component-name": tc.component}}, Spec: corev1.ServiceSpec{ClusterIP: "10.0.0.10", Ports: []corev1.ServicePort{{Port: tc.port}}}}
			if tc.kind == "mongodb" {
				service.Spec.Selector = map[string]string{"kubeblocks.io/role": "primary"}
			}
			info, err := NewService(testutil.NewFakeClient(cluster, secret, service)).GetConnectInfo(context.Background(), model.RBDService{ServiceID: "svc"})
			if err != nil {
				t.Fatal(err)
			}
			if len(info) != 1 || info[0].Host != "client.team.svc" || info[0].AuthType != "password" || info[0].User != "account" || info[0].Password != "$DB_PASSWORD" {
				t.Fatal("incorrect account or client service mapping")
			}
			if tc.kind == "mongodb" && info[0].Options["authSource"] != "admin" {
				t.Fatal("missing authentication database")
			}
		})
	}
}
