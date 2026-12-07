package server

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/database"
	"github.com/goodrain/rainbond-security-center/backend/internal/httpapi"
	"github.com/goodrain/rainbond-security-center/backend/pkg/license"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestExpiredCachedLicenseBlocksUpdateEvenWithExplicitEnterprise(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	token := &license.LicenseToken{EnterpriseID: "fixture-enterprise", ExpireAt: time.Now().Unix() + 1, PluginMapping: map[string]string{"rainbond-security-center": "licensed"}}
	payload, err := token.SerializeForSigning()
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(payload)
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	token.Signature = base64.StdEncoding.EncodeToString(signature)
	encoded, _ := json.Marshal(token)
	client := fake.NewSimpleClientset(&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "license", Namespace: "system"}, Data: map[string]string{"license": string(encoded)}})
	checker := license.NewChecker(license.CheckerConfig{Clientset: client, PublicKey: &key.PublicKey, PluginID: "rainbond-security-center", Namespace: "system", ConfigMap: "license", DataKey: "license"})
	if !checker.Check(context.Background()).Valid {
		t.Fatal("fixture license was not valid when checked")
	}
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"fixture-enterprise"}}}`))
	}))
	defer console.Close()
	manager, err := database.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	// This explicit scope deliberately bypasses the license-derived identity getter.
	api := httpapi.NewDatabaseUpdateHandler(manager, console.URL, "fixture-enterprise")
	srv := New(Config{Gate: checker, APIHandler: api})
	request := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/database-updates/uploads", nil)
		r.Header.Set("Authorization", "GRJWT local-fixture")
		w := httptest.NewRecorder()
		srv.httpServer.Handler.ServeHTTP(w, r)
		return w
	}
	if w := request(); w.Code != http.StatusOK {
		t.Fatalf("valid cached license did not allow the scoped request: %d", w.Code)
	}
	if err = manager.CancelUpload(); err != nil {
		t.Fatal(err)
	}
	for time.Now().Unix() <= token.ExpireAt {
		time.Sleep(5 * time.Millisecond)
	}
	if !checker.GetResult().Valid {
		t.Fatal("test requires the previously valid cache without a periodic recheck")
	}
	if w := request(); w.Code != http.StatusForbidden {
		t.Fatalf("expired cached license allowed a privileged update: %d", w.Code)
	}
	if checker.IsValid() || checker.Allowed() || checker.VerifiedEnterpriseID() != "" {
		t.Fatal("gate and identity must share immediate expiry semantics")
	}
	if manager.State().Phase != "idle" {
		t.Fatal("expired request started a database upload")
	}
}
