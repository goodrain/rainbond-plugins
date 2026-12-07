package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

func TestCRIImageExecutionPersistsAndNeverReplays(t *testing.T) {
	target := testCRIImageTarget(t)
	client := &fakeCRIImageClient{images: [][]*runtimeapi.Image{{testCRIImage()}, {}}}
	events := []string{}
	dir := t.TempDir()

	receipt, err := ExecuteCRIImageDeletion(context.Background(), dir, "operation-1", target, client, allowCRIImage(t, &events))
	if err != nil || receipt.State != "deleted" || !receipt.Released {
		t.Fatalf("deletion receipt not persisted: %#v err=%v", receipt, err)
	}
	if len(client.removeCalls) != 1 {
		t.Fatalf("unexpected mutation count: %#v", client.removeCalls)
	}

	replayed, err := ExecuteCRIImageDeletion(context.Background(), dir, "operation-1", target, client, allowCRIImage(t, &events))
	if err != nil || replayed != receipt || len(client.removeCalls) != 1 || len(events) != 2 {
		t.Fatalf("completed mutation replayed: %#v err=%v calls=%#v events=%#v", replayed, err, client.removeCalls, events)
	}
	read, err := ReadCRIImageExecution(dir, "operation-1", target)
	if err != nil || read != receipt {
		t.Fatalf("saved receipt unavailable: %#v err=%v", read, err)
	}
}

func TestCRIImageExecutionRetainsUncertainOutcomeWithoutReplay(t *testing.T) {
	target := testCRIImageTarget(t)
	client := &fakeCRIImageClient{images: [][]*runtimeapi.Image{{testCRIImage()}}, removeErr: errors.New("transport lost")}
	dir := t.TempDir()
	events := []string{}

	receipt, err := ExecuteCRIImageDeletion(context.Background(), dir, "operation-2", target, client, allowCRIImage(t, &events))
	if !errors.Is(err, ErrCRIImageUncertain) || receipt.State != "unknown" || !receipt.Released || len(client.removeCalls) != 1 {
		t.Fatalf("uncertain outcome was not retained: %#v err=%v calls=%#v", receipt, err, client.removeCalls)
	}
	replayed, err := ExecuteCRIImageDeletion(context.Background(), dir, "operation-2", target, client, allowCRIImage(t, &events))
	if !errors.Is(err, ErrCRIImageUncertain) || replayed != receipt || len(client.removeCalls) != 1 {
		t.Fatalf("uncertain outcome replayed: %#v err=%v calls=%#v", replayed, err, client.removeCalls)
	}
}

func TestCRIImageExecutionRejectsInterruptedOrForeignJournal(t *testing.T) {
	target := testCRIImageTarget(t)
	for _, scenario := range []string{"prepared", "foreign"} {
		t.Run(scenario, func(t *testing.T) {
			dir := t.TempDir()
			receipt := CRIImageExecution{Operation: "operation-3", Target: target, State: "prepared"}
			if scenario == "foreign" {
				receipt.Target.NodeUID = "other-node"
			}
			data, err := json.Marshal(receipt)
			if err != nil || os.WriteFile(filepath.Join(dir, "operation-3.json"), data, 0600) != nil {
				t.Fatal("cannot create saved journal", err)
			}
			client := &fakeCRIImageClient{images: [][]*runtimeapi.Image{{testCRIImage()}, {}}}
			events := []string{}
			got, err := ExecuteCRIImageDeletion(context.Background(), dir, "operation-3", target, client, allowCRIImage(t, &events))
			if !errors.Is(err, cleanup.ErrConflict) || got.State == "deleted" || len(client.removeCalls) != 0 || len(events) != 0 {
				t.Fatalf("saved journal replayed: %#v err=%v calls=%#v events=%#v", got, err, client.removeCalls, events)
			}
		})
	}
}

func TestCRIImageExecutionRequiresConfirmedRelease(t *testing.T) {
	target := testCRIImageTarget(t)
	client := &fakeCRIImageClient{images: [][]*runtimeapi.Image{{testCRIImage()}, {}}}
	dir := t.TempDir()
	admit := func(context.Context, CRIImageTarget) (CRIImageLease, error) {
		return CRIImageLease{Finish: func(string) error { return errors.New("coordinator unavailable") }}, nil
	}

	receipt, err := ExecuteCRIImageDeletion(context.Background(), dir, "operation-4", target, client, admit)
	if !errors.Is(err, ErrCRIImageUncertain) || receipt.State != "unknown" || receipt.Released || len(client.removeCalls) != 1 {
		t.Fatalf("unreleased mutation accepted: %#v err=%v calls=%#v", receipt, err, client.removeCalls)
	}
	replayed, err := ExecuteCRIImageDeletion(context.Background(), dir, "operation-4", target, client, admit)
	if !errors.Is(err, cleanup.ErrConflict) || replayed.State != "unknown" || len(client.removeCalls) != 1 {
		t.Fatalf("unreleased mutation replayed: %#v err=%v calls=%#v", replayed, err, client.removeCalls)
	}
}
