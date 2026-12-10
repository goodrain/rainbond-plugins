package nodeprobe

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

type criDialer func(context.Context, string) (net.Conn, error)

func validCRIEndpoint(endpoint string) bool {
	u, err := url.Parse(endpoint)
	return err == nil && u.Scheme == "unix" && u.Host == "" && u.User == nil && u.Opaque == "" && u.RawPath == "" && u.RawQuery == "" && u.Fragment == "" && filepath.IsAbs(u.Path) && filepath.Clean(u.Path) != "/" && filepath.Clean(u.Path) == u.Path && !strings.ContainsRune(u.Path, 0)
}

// NewCRICommand creates a read-only native CRI adapter. The returned command
// implements only the two inventory requests used by Collect; mutation RPCs
// are not exposed through this interface.
func NewCRICommand(ctx context.Context, endpoint string) (Command, func() error, error) {
	if !validCRIEndpoint(endpoint) {
		return nil, nil, errors.New("invalid CRI endpoint")
	}
	u, _ := url.Parse(endpoint)
	dialer := func(ctx context.Context, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", u.Path)
	}
	return newCRICommand(ctx, endpoint, dialer)
}

func newCRICommand(ctx context.Context, endpoint string, dialer criDialer) (Command, func() error, error) {
	if dialer == nil {
		return nil, nil, errors.New("invalid CRI dialer")
	}
	bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	connection, err := grpc.DialContext(bounded, "passthrough:///rainbond-node-runtime", grpc.WithBlock(), grpc.WithTransportCredentials(insecure.NewCredentials()), grpc.WithContextDialer(dialer), grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(32<<20)))
	if err != nil {
		return nil, nil, errors.New("CRI connection unavailable")
	}
	images := runtimeapi.NewImageServiceClient(connection)
	runtime := runtimeapi.NewRuntimeServiceClient(connection)
	command := func(ctx context.Context, args ...string) ([]byte, error) {
		expected := []string{"--runtime-endpoint", endpoint, "--image-endpoint", endpoint}
		if len(args) < 6 || args[0] != expected[0] || args[1] != expected[1] || args[2] != expected[2] || args[3] != expected[3] {
			return nil, errors.New("unsupported CRI inventory request")
		}
		var response interface{}
		var callErr error
		switch args[4] {
		case "images":
			if len(args) != 6 || args[5] != "--output=json" {
				return nil, errors.New("unsupported CRI inventory request")
			}
			var listed *runtimeapi.ListImagesResponse
			listed, callErr = images.ListImages(ctx, &runtimeapi.ListImagesRequest{})
			if callErr == nil {
				projected := struct {
					Images []struct {
						ID          string   `json:"id"`
						RepoTags    []string `json:"repoTags"`
						RepoDigests []string `json:"repoDigests"`
						Size        uint64   `json:"size"`
						Pinned      bool     `json:"pinned,omitempty"`
					} `json:"images"`
				}{Images: make([]struct {
					ID          string   `json:"id"`
					RepoTags    []string `json:"repoTags"`
					RepoDigests []string `json:"repoDigests"`
					Size        uint64   `json:"size"`
					Pinned      bool     `json:"pinned,omitempty"`
				}, 0, len(listed.Images))}
				for _, image := range listed.Images {
					if image == nil {
						return nil, errors.New("CRI inventory unavailable")
					}
					projected.Images = append(projected.Images, struct {
						ID          string   `json:"id"`
						RepoTags    []string `json:"repoTags"`
						RepoDigests []string `json:"repoDigests"`
						Size        uint64   `json:"size"`
						Pinned      bool     `json:"pinned,omitempty"`
					}{image.Id, append([]string(nil), image.RepoTags...), append([]string(nil), image.RepoDigests...), image.Size_, image.Pinned})
				}
				response = projected
			}
		case "ps":
			if len(args) != 7 || args[5] != "--all" || args[6] != "--output=json" {
				return nil, errors.New("unsupported CRI inventory request")
			}
			var listed *runtimeapi.ListContainersResponse
			listed, callErr = runtime.ListContainers(ctx, &runtimeapi.ListContainersRequest{})
			if callErr == nil {
				projected := struct {
					Containers []struct {
						ImageRef string            `json:"imageRef"`
						State    int32             `json:"state"`
						Metadata map[string]string `json:"metadata"`
						Labels   map[string]string `json:"labels"`
					} `json:"containers"`
				}{Containers: make([]struct {
					ImageRef string            `json:"imageRef"`
					State    int32             `json:"state"`
					Metadata map[string]string `json:"metadata"`
					Labels   map[string]string `json:"labels"`
				}, 0, len(listed.Containers))}
				for _, container := range listed.Containers {
					if container == nil || container.Metadata == nil {
						return nil, errors.New("CRI inventory unavailable")
					}
					projected.Containers = append(projected.Containers, struct {
						ImageRef string            `json:"imageRef"`
						State    int32             `json:"state"`
						Metadata map[string]string `json:"metadata"`
						Labels   map[string]string `json:"labels"`
					}{container.ImageRef, int32(container.State), map[string]string{"name": container.Metadata.Name}, cloneStringMap(container.Labels)})
				}
				response = projected
			}
		default:
			return nil, errors.New("unsupported CRI inventory request")
		}
		if callErr != nil {
			return nil, errors.New("CRI inventory unavailable")
		}
		data, err := json.Marshal(response)
		if err != nil || len(data) > 32<<20 {
			return nil, errors.New("CRI inventory unavailable")
		}
		return data, nil
	}
	return command, connection.Close, nil
}

func cloneStringMap(source map[string]string) map[string]string {
	if source == nil {
		return map[string]string{}
	}
	result := make(map[string]string, len(source))
	for key, value := range source {
		result[key] = value
	}
	return result
}
