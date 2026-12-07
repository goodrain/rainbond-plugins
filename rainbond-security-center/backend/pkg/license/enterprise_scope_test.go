package license

import (
	"testing"
	"time"
)

func TestVerifiedEnterpriseIdentityFailsClosed(t *testing.T) {
	c := &Checker{}
	if c.VerifiedEnterpriseID() != "" {
		t.Fatal("missing license accepted")
	}
	c.setResult(&CheckResult{Valid: false, Token: &LicenseToken{EnterpriseID: "unverified", ExpireAt: time.Now().Add(time.Hour).Unix()}})
	if c.VerifiedEnterpriseID() != "" {
		t.Fatal("unverified identity accepted")
	}
	c.setResult(&CheckResult{Valid: true, Token: &LicenseToken{EnterpriseID: "expired", ExpireAt: time.Now().Add(-time.Minute).Unix()}})
	if c.VerifiedEnterpriseID() != "" {
		t.Fatal("expired identity accepted")
	}
	c.setResult(&CheckResult{Valid: true, Token: &LicenseToken{EnterpriseID: "verified-enterprise", ExpireAt: time.Now().Add(time.Hour).Unix()}})
	if c.VerifiedEnterpriseID() != "verified-enterprise" {
		t.Fatal("verified identity not exposed")
	}
}
