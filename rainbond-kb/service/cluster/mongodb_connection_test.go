package cluster

import (
	"context"
	"testing"
	"time"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

func TestMongoDBConnectionRequiresWritableService(t *testing.T) {
	for _, hasPrimary := range []bool{false, true} {
		t.Run(map[bool]string{false: "wait for primary service", true: "prefer primary over general and secondary services"}[hasPrimary], func(t *testing.T) {
			labels := map[string]string{"app.kubernetes.io/instance": "mongo", "apps.kubeblocks.io/component-name": "mongodb"}
			objects := []client.Object{
				&kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "mongo", Namespace: "team", Labels: map[string]string{index.ServiceIDLabel: "svc", engine.TypeLabel: "mongodb"}}, Spec: kb.ClusterSpec{ClusterDef: "mongodb", ComponentSpecs: []kb.ClusterComponentSpec{{Name: "mongodb"}}}},
				&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "mongo-mongodb-account-root", Namespace: "team"}, Data: map[string][]byte{"username": []byte("root"), "password": []byte(t.Name())}},
			}
			for name, role := range map[string]string{"z-general": "", "y-secondary": "secondary", "a-primary": "primary"} {
				if role == "primary" && !hasPrimary {
					continue
				}
				objects = append(objects, &corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "team", Labels: labels}, Spec: corev1.ServiceSpec{ClusterIP: "10.0.0.1", Selector: map[string]string{"kubeblocks.io/role": role}, Ports: []corev1.ServicePort{{Port: 27017}}}})
			}
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			defer cancel()
			info, err := NewService(testutil.NewFakeClient(objects...)).GetConnectInfo(ctx, model.RBDService{ServiceID: "svc"})
			if !hasPrimary {
				if err == nil {
					t.Fatal("connection information must not publish a general or secondary endpoint while the primary service is missing")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if len(info) != 1 || info[0].Host != "a-primary.team.svc" {
				t.Fatal("connection information must use the service that selects the primary")
			}
		})
	}
}
