package nodeprobe

import (
	"context"
	"net"
	"testing"

	"google.golang.org/grpc"
	"google.golang.org/grpc/test/bufconn"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

type criInventoryFixture struct {
	runtimeapi.UnimplementedImageServiceServer
	runtimeapi.UnimplementedRuntimeServiceServer
	mutations int
	pinned    bool
}

func (f *criInventoryFixture) ListImages(context.Context, *runtimeapi.ListImagesRequest) (*runtimeapi.ListImagesResponse, error) {
	return &runtimeapi.ListImagesResponse{Images: []*runtimeapi.Image{{Id: "sha256:owned", RepoTags: []string{"example/app:v1"}, Size_: 456, Pinned: f.pinned}}}, nil
}

func (f *criInventoryFixture) ListContainers(context.Context, *runtimeapi.ListContainersRequest) (*runtimeapi.ListContainersResponse, error) {
	return &runtimeapi.ListContainersResponse{Containers: []*runtimeapi.Container{{Id: "container", ImageRef: "sha256:owned", State: runtimeapi.ContainerState_CONTAINER_RUNNING, Metadata: &runtimeapi.ContainerMetadata{Name: "app"}, Labels: map[string]string{"io.kubernetes.pod.namespace": "team", "io.kubernetes.pod.name": "app-pod"}}}}, nil
}

func (f *criInventoryFixture) RemoveImage(context.Context, *runtimeapi.RemoveImageRequest) (*runtimeapi.RemoveImageResponse, error) {
	f.mutations++
	return &runtimeapi.RemoveImageResponse{}, nil
}

func TestNativeCRICommandCollectsWithoutMutationSurface(t *testing.T) {
	for _, endpoint := range []string{"", "http://runtime", "unix:///", "unix:///runtime/../escape.sock", "unix:///runtime/socket?query=1"} {
		if _, _, err := NewCRICommand(context.Background(), endpoint); err == nil {
			t.Fatal("invalid CRI endpoint accepted", endpoint)
		}
	}
	listener := bufconn.Listen(1 << 20)
	server := grpc.NewServer()
	fixture := &criInventoryFixture{}
	runtimeapi.RegisterImageServiceServer(server, fixture)
	runtimeapi.RegisterRuntimeServiceServer(server, fixture)
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { server.Stop(); _ = listener.Close() })
	dialer := func(context.Context, string) (net.Conn, error) { return listener.Dial() }
	command, closeConnection, err := newCRICommand(context.Background(), "unix:///runtime/containerd.sock", dialer)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = closeConnection() })
	report, err := Collect(context.Background(), Config{Region: "r", Node: "node", NodeUID: "node-uid", RuntimeEndpoint: "unix:///runtime/containerd.sock"}, command)
	if err != nil || len(report.Resources) != 1 || len(report.Sources) != 4 {
		t.Fatal("native CRI inventory unavailable", report, err)
	}
	row := report.Resources[0]
	if row.SizeBytes != 456 || row.UsageStatus != "running" || row.Protection != "referenced" || row.Runtime != "unix:///runtime/containerd.sock" || fixture.mutations != 0 {
		t.Fatal("native CRI evidence or read-only boundary lost", row, fixture.mutations)
	}
	fixture.pinned = true
	pinnedReport, err := Collect(context.Background(), Config{Region: "r", Node: "node", NodeUID: "node-uid", RuntimeEndpoint: "unix:///runtime/containerd.sock"}, command)
	if err != nil || pinnedReport.Resources[0].Protection != "system" {
		t.Fatal("runtime-pinned image protection lost", err)
	}
	if _, err := command(context.Background(), "rmi", "sha256:owned"); err == nil || fixture.mutations != 0 {
		t.Fatal("mutation command reached CRI", fixture.mutations)
	}
}
