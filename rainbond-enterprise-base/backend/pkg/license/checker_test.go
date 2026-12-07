package license

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sirupsen/logrus"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

func TestPeriodicCheckRecoversAfterStartupAPIFailure(t *testing.T) {
	privateKey, publicKey := generateTestKeyPair(t)
	token := &LicenseToken{PluginMapping: map[string]string{"plugin-a": "app-a"},
		ExpireAt: time.Now().Add(time.Hour).Unix()}
	signTestToken(t, token, privateKey)
	payload, err := json.Marshal(token)
	if err != nil {
		t.Fatal(err)
	}
	configMap := &corev1.ConfigMap{
		TypeMeta:   metav1.TypeMeta{APIVersion: "v1", Kind: "ConfigMap"},
		ObjectMeta: metav1.ObjectMeta{Name: "license", Namespace: "system"},
		Data:       map[string]string{"license": string(payload)},
	}
	var requests atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) == 1 {
			http.Error(w, "API temporarily unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(configMap)
	}))
	defer api.Close()
	client, err := kubernetes.NewForConfig(&rest.Config{Host: api.URL})
	if err != nil {
		t.Fatal(err)
	}
	logger := logrus.New()
	logger.SetOutput(io.Discard)
	checker := NewChecker(CheckerConfig{Clientset: client, PublicKey: publicKey, PluginID: "plugin-a",
		Namespace: "system", ConfigMap: "license", DataKey: "license", Logger: logger})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if checker.Check(ctx).Valid {
		t.Fatal("unavailable API authorized the plugin")
	}
	checker.StartPeriodicCheck(ctx, time.Hour)
	deadline := time.NewTimer(8 * time.Second)
	defer deadline.Stop()
	poll := time.NewTicker(10 * time.Millisecond)
	defer poll.Stop()
	for {
		select {
		case <-deadline.C:
			t.Fatal("plugin did not recover after the license API returned")
		case <-poll.C:
			if checker.IsValid() {
				if requests.Load() != 2 {
					t.Fatalf("unexpected API request count: %d", requests.Load())
				}
				return
			}
		}
	}
}

func TestPeriodicCheckKeepsNormalIntervalForValidLicense(t *testing.T) {
	var requests atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer api.Close()
	client, err := kubernetes.NewForConfig(&rest.Config{Host: api.URL})
	if err != nil {
		t.Fatal(err)
	}
	checker := NewChecker(CheckerConfig{Clientset: client})
	checker.setResult(&CheckResult{Valid: true})
	ctx, cancel := context.WithCancel(context.Background())
	checker.StartPeriodicCheck(ctx, time.Hour)
	time.Sleep(50 * time.Millisecond)
	cancel()
	if requests.Load() != 0 {
		t.Fatal("valid license was checked before the normal interval")
	}
}
