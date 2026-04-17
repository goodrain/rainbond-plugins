package watcher

import (
	"context"
	"testing"
	"time"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func TestHandleCRDTriggersKubeVirtProvisioning(t *testing.T) {
	provisioner := &stubProvisioner{}
	w := NewCRDWatcher(nil, provisioner, nil)
	recorder := &waitRecorder{}
	w.wait = recorder.wait

	if err := w.HandleCRD(context.Background(), "kubevirts.kubevirt.io"); err != nil {
		t.Fatalf("handle crd: %v", err)
	}
	if provisioner.kubeVirtCalls != 1 {
		t.Fatalf("expected kubevirt ensure to be called once, got %d", provisioner.kubeVirtCalls)
	}
	if provisioner.cdiCalls != 0 {
		t.Fatalf("expected cdi ensure not to be called, got %d", provisioner.cdiCalls)
	}
	if len(recorder.durations) != 1 || recorder.durations[0] != defaultInitialEnsureDelay {
		t.Fatalf("expected one initial wait of %s, got %#v", defaultInitialEnsureDelay, recorder.durations)
	}
}

func TestHandleCRDTriggersCDIProvisioning(t *testing.T) {
	provisioner := &stubProvisioner{}
	w := NewCRDWatcher(nil, provisioner, nil)
	recorder := &waitRecorder{}
	w.wait = recorder.wait

	if err := w.HandleCRD(context.Background(), "cdis.cdi.kubevirt.io"); err != nil {
		t.Fatalf("handle crd: %v", err)
	}
	if provisioner.cdiCalls != 1 {
		t.Fatalf("expected cdi ensure to be called once, got %d", provisioner.cdiCalls)
	}
	if provisioner.kubeVirtCalls != 0 {
		t.Fatalf("expected kubevirt ensure not to be called, got %d", provisioner.kubeVirtCalls)
	}
	if len(recorder.durations) != 1 || recorder.durations[0] != defaultInitialEnsureDelay {
		t.Fatalf("expected one initial wait of %s, got %#v", defaultInitialEnsureDelay, recorder.durations)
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

func TestHandleCRDRetriesRequestedResourceNotFound(t *testing.T) {
	provisioner := &stubProvisioner{
		kubeVirtErrors: []error{
			apierrors.NewNotFound(schema.GroupResource{Group: "kubevirt.io", Resource: "kubevirts"}, "kubevirt"),
			nil,
		},
	}
	w := NewCRDWatcher(nil, provisioner, nil)
	recorder := &waitRecorder{}
	w.wait = recorder.wait

	if err := w.HandleCRD(context.Background(), config.KubeVirtCRDName); err != nil {
		t.Fatalf("handle crd: %v", err)
	}
	if provisioner.kubeVirtCalls != 2 {
		t.Fatalf("expected kubevirt ensure to be retried once, got %d calls", provisioner.kubeVirtCalls)
	}
	expected := []time.Duration{defaultInitialEnsureDelay, defaultRetryDelay}
	if len(recorder.durations) != len(expected) {
		t.Fatalf("expected waits %#v, got %#v", expected, recorder.durations)
	}
	for index, item := range expected {
		if recorder.durations[index] != item {
			t.Fatalf("expected waits %#v, got %#v", expected, recorder.durations)
		}
	}
}

type stubProvisioner struct {
	kubeVirtCalls  int
	cdiCalls       int
	kubeVirtErrors []error
	cdiErrors      []error
}

func (s *stubProvisioner) EnsureKubeVirt(context.Context) error {
	s.kubeVirtCalls++
	if len(s.kubeVirtErrors) >= s.kubeVirtCalls {
		return s.kubeVirtErrors[s.kubeVirtCalls-1]
	}
	return nil
}

func (s *stubProvisioner) EnsureCDI(context.Context) error {
	s.cdiCalls++
	if len(s.cdiErrors) >= s.cdiCalls {
		return s.cdiErrors[s.cdiCalls-1]
	}
	return nil
}

type waitRecorder struct {
	durations []time.Duration
}

func (r *waitRecorder) wait(_ context.Context, delay time.Duration) error {
	r.durations = append(r.durations, delay)
	return nil
}
