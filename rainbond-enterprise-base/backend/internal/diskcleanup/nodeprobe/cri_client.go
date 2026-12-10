package nodeprobe

import (
	"context"
	"net"
	"net/url"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

type nativeImageClient struct {
	runtimeapi.ImageServiceClient
	runtimeapi.RuntimeServiceClient
}

func openCRIImageClient(ctx context.Context, endpoint string) (criImageClient, func() error, error) {
	if !validCRIEndpoint(endpoint) {
		return nil, nil, cleanup.ErrInvalid
	}
	u, _ := url.Parse(endpoint)
	bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	connection, err := grpc.DialContext(bounded, "passthrough:///rainbond-node-image", grpc.WithBlock(), grpc.WithTransportCredentials(insecure.NewCredentials()), grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", u.Path)
	}), grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(32<<20)))
	if err != nil {
		return nil, nil, err
	}
	return &nativeImageClient{runtimeapi.NewImageServiceClient(connection), runtimeapi.NewRuntimeServiceClient(connection)}, connection.Close, nil
}
