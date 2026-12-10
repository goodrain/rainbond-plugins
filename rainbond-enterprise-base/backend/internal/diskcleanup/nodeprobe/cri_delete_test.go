package nodeprobe

import (
	"context"
	"errors"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"google.golang.org/grpc"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

const testCRIImageID = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

type fakeCRIImageClient struct {
	images      [][]*runtimeapi.Image
	containers  []*runtimeapi.Container
	listCalls   int
	removeCalls []string
	removeErr   error
}

func (f *fakeCRIImageClient) ListImages(context.Context, *runtimeapi.ListImagesRequest, ...grpc.CallOption) (*runtimeapi.ListImagesResponse, error) {
	index := f.listCalls
	f.listCalls++
	if index >= len(f.images) {
		index = len(f.images) - 1
	}
	return &runtimeapi.ListImagesResponse{Images: f.images[index]}, nil
}

func (f *fakeCRIImageClient) ListContainers(context.Context, *runtimeapi.ListContainersRequest, ...grpc.CallOption) (*runtimeapi.ListContainersResponse, error) {
	return &runtimeapi.ListContainersResponse{Containers: f.containers}, nil
}

func (f *fakeCRIImageClient) RemoveImage(_ context.Context, request *runtimeapi.RemoveImageRequest, _ ...grpc.CallOption) (*runtimeapi.RemoveImageResponse, error) {
	image := ""
	if request != nil && request.Image != nil {
		image = request.Image.Image
	}
	f.removeCalls = append(f.removeCalls, image)
	return &runtimeapi.RemoveImageResponse{}, f.removeErr
}

func testCRIImage() *runtimeapi.Image {
	return &runtimeapi.Image{Id: testCRIImageID, RepoTags: []string{"example/app:v1"}, RepoDigests: []string{"example/app@" + testCRIImageID}, Size_: 456}
}

func testCRIImageTarget(t *testing.T) CRIImageTarget {
	t.Helper()
	target, err := InspectCRIImageTarget("node-uid", "unix:///runtime/containerd.sock", testCRIImage())
	if err != nil {
		t.Fatal(err)
	}
	return target
}

func allowCRIImage(t *testing.T, events *[]string) CRIImageAdmission {
	t.Helper()
	return func(_ context.Context, target CRIImageTarget) (CRIImageLease, error) {
		*events = append(*events, "admit:"+target.ImageID)
		return CRIImageLease{Finish: func(state string) error {
			*events = append(*events, "finish:"+state)
			return nil
		}}, nil
	}
}

func TestCRIImageDeletionUsesExactIdentityOnce(t *testing.T) {
	target := testCRIImageTarget(t)
	client := &fakeCRIImageClient{images: [][]*runtimeapi.Image{{testCRIImage()}, {}}}
	events := []string{}

	state, err := DeleteCRIImage(context.Background(), target, client, allowCRIImage(t, &events))
	if err != nil || state != "deleted" {
		t.Fatalf("exact deletion failed: state=%s err=%v", state, err)
	}
	if len(client.removeCalls) != 1 || client.removeCalls[0] != testCRIImageID {
		t.Fatalf("unexpected mutation calls: %#v", client.removeCalls)
	}
	if client.listCalls != 2 || len(events) != 2 || events[0] != "admit:"+testCRIImageID || events[1] != "finish:deleted" {
		t.Fatalf("admission lifecycle lost: calls=%d events=%#v", client.listCalls, events)
	}
}

func TestCRIImageDeletionRejectsChangedOrReferencedImage(t *testing.T) {
	for _, scenario := range []string{"changed", "running", "tag-reference", "missing", "pinned", "no-admission"} {
		t.Run(scenario, func(t *testing.T) {
			target := testCRIImageTarget(t)
			image := testCRIImage()
			client := &fakeCRIImageClient{images: [][]*runtimeapi.Image{{image}}}
			if scenario == "changed" {
				image.Size_++
			}
			if scenario == "pinned" {
				image.Pinned = true
			}
			if scenario == "running" {
				client.containers = []*runtimeapi.Container{{Id: "container", ImageRef: testCRIImageID}}
			}
			if scenario == "tag-reference" {
				client.containers = []*runtimeapi.Container{{Id: "container", ImageRef: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", Image: &runtimeapi.ImageSpec{Image: "example/app:v1"}}}
			}
			if scenario == "missing" {
				client.images = [][]*runtimeapi.Image{{}}
			}
			events := []string{}
			var admit CRIImageAdmission = allowCRIImage(t, &events)
			if scenario == "no-admission" {
				admit = nil
			}

			state, err := DeleteCRIImage(context.Background(), target, client, admit)
			if err == nil || state != "failed" || len(client.removeCalls) != 0 {
				t.Fatalf("unsafe image accepted: state=%s err=%v calls=%#v", state, err, client.removeCalls)
			}
			if scenario == "no-admission" && !errors.Is(err, cleanup.ErrUnsupported) {
				t.Fatalf("missing admission returned %v", err)
			}
		})
	}
}

func TestCRIImageDeletionRequiresAbsentPostcheckAndConfirmedRelease(t *testing.T) {
	for _, scenario := range []string{"still-present", "release-failed"} {
		t.Run(scenario, func(t *testing.T) {
			target := testCRIImageTarget(t)
			images := [][]*runtimeapi.Image{{testCRIImage()}, {}}
			if scenario == "still-present" {
				images[1] = []*runtimeapi.Image{testCRIImage()}
			}
			client := &fakeCRIImageClient{images: images}
			admit := func(context.Context, CRIImageTarget) (CRIImageLease, error) {
				return CRIImageLease{Finish: func(string) error {
					if scenario == "release-failed" {
						return errors.New("receipt unavailable")
					}
					return nil
				}}, nil
			}

			state, err := DeleteCRIImage(context.Background(), target, client, admit)
			if !errors.Is(err, ErrCRIImageUncertain) || state != "unknown" || len(client.removeCalls) != 1 {
				t.Fatalf("unconfirmed deletion accepted: state=%s err=%v calls=%#v", state, err, client.removeCalls)
			}
		})
	}
}

func TestCRIImageDeletionDoesNotReplayUncertainMutation(t *testing.T) {
	target := testCRIImageTarget(t)
	client := &fakeCRIImageClient{images: [][]*runtimeapi.Image{{testCRIImage()}}, removeErr: errors.New("transport lost")}
	events := []string{}

	state, err := DeleteCRIImage(context.Background(), target, client, allowCRIImage(t, &events))
	if !errors.Is(err, ErrCRIImageUncertain) || state != "unknown" {
		t.Fatalf("uncertain mutation was not retained: state=%s err=%v", state, err)
	}
	if len(client.removeCalls) != 1 || len(events) != 2 || events[1] != "finish:unknown" {
		t.Fatalf("uncertain mutation replayed or released incorrectly: calls=%#v events=%#v", client.removeCalls, events)
	}
}

func TestCRIImageTargetRejectsMutableOrUnboundedIdentity(t *testing.T) {
	for _, image := range []*runtimeapi.Image{
		nil,
		{Id: "example/app:latest", Size_: 1},
		{Id: testCRIImageID, RepoTags: make([]string, 1001), Size_: 1},
	} {
		if _, err := InspectCRIImageTarget("node-uid", "unix:///runtime/containerd.sock", image); err == nil {
			t.Fatalf("unsafe image identity accepted: %#v", image)
		}
	}
	if _, err := InspectCRIImageTarget("node-uid", "unix:///runtime/../containerd.sock", testCRIImage()); err == nil {
		t.Fatal("unclean runtime endpoint accepted")
	}
}
