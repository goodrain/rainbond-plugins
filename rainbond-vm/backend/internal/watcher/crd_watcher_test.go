package watcher

import (
	"context"
	"testing"
)

func TestHandleCRDTriggersKubeVirtProvisioning(t *testing.T) {
	provisioner := &stubProvisioner{}
	w := NewCRDWatcher(nil, provisioner, nil)

	if err := w.HandleCRD(context.Background(), "kubevirts.kubevirt.io"); err != nil {
		t.Fatalf("handle crd: %v", err)
	}
	if provisioner.kubeVirtCalls != 1 {
		t.Fatalf("expected kubevirt ensure to be called once, got %d", provisioner.kubeVirtCalls)
	}
	if provisioner.cdiCalls != 0 {
		t.Fatalf("expected cdi ensure not to be called, got %d", provisioner.cdiCalls)
	}
}

func TestHandleCRDTriggersCDIProvisioning(t *testing.T) {
	provisioner := &stubProvisioner{}
	w := NewCRDWatcher(nil, provisioner, nil)

	if err := w.HandleCRD(context.Background(), "cdis.cdi.kubevirt.io"); err != nil {
		t.Fatalf("handle crd: %v", err)
	}
	if provisioner.cdiCalls != 1 {
		t.Fatalf("expected cdi ensure to be called once, got %d", provisioner.cdiCalls)
	}
	if provisioner.kubeVirtCalls != 0 {
		t.Fatalf("expected kubevirt ensure not to be called, got %d", provisioner.kubeVirtCalls)
	}
}

func TestHandleCRDIgnoresUnrelatedCRDs(t *testing.T) {
	provisioner := &stubProvisioner{}
	w := NewCRDWatcher(nil, provisioner, nil)

	if err := w.HandleCRD(context.Background(), "virtualmachines.kubevirt.io"); err != nil {
		t.Fatalf("handle crd: %v", err)
	}
	if provisioner.kubeVirtCalls != 0 || provisioner.cdiCalls != 0 {
		t.Fatalf("expected unrelated CRDs to be ignored, got kubevirt=%d cdi=%d", provisioner.kubeVirtCalls, provisioner.cdiCalls)
	}
}

type stubProvisioner struct {
	kubeVirtCalls int
	cdiCalls      int
}

func (s *stubProvisioner) EnsureKubeVirt(context.Context) error {
	s.kubeVirtCalls++
	return nil
}

func (s *stubProvisioner) EnsureCDI(context.Context) error {
	s.cdiCalls++
	return nil
}
