package cluster

import (
	"context"
	"testing"

	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/index"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestElasticsearchConnectionMatchesAddonSecurityMode(t *testing.T) {
	for _, tls := range []bool{false, true} {
		cluster := &kb.Cluster{ObjectMeta: metav1.ObjectMeta{Name: "db", Namespace: "team", Labels: map[string]string{engine.TypeLabel: "elasticsearch", index.ServiceIDLabel: "svc"}}, Spec: kb.ClusterSpec{ComponentSpecs: []kb.ClusterComponentSpec{{Name: "mdit", TLS: tls}}}}
		secret := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "db-mdit-account-elastic", Namespace: "team"}, Data: map[string][]byte{"username": []byte("elastic"), "password": []byte("$DB_PASSWORD")}}
		service := &corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: "client", Namespace: "team", Labels: map[string]string{"app.kubernetes.io/instance": "db", "apps.kubeblocks.io/component-name": "mdit"}}, Spec: corev1.ServiceSpec{ClusterIP: "10.0.0.10", Ports: []corev1.ServicePort{{Port: 9200}}}}
		info, err := NewService(testutil.NewFakeClient(cluster, secret, service)).GetConnectInfo(context.Background(), model.RBDService{ServiceID: "svc"})
		require.NoError(t, err)
		require.Len(t, info, 1)
		require.Equal(t, "client.team.svc", info[0].Host)
		if tls {
			require.Equal(t, "password", info[0].AuthType)
			require.Equal(t, "https", info[0].Ports[0].Protocol)
			require.Equal(t, "$DB_PASSWORD", info[0].Password)
		} else {
			require.Equal(t, "none", info[0].AuthType, "the pinned Addon disables security when TLS is off")
			require.Empty(t, info[0].User)
			require.Empty(t, info[0].Password)
			require.Equal(t, "http", info[0].Ports[0].Protocol)
		}
	}
	require.Equal(t, "http", engine.Profiles["elasticsearch"].Ports[0].Protocol, "one TLS cluster must not change other clusters' ports")
}
