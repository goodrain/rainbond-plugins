package nodeprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"sort"
	"strings"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"google.golang.org/grpc"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

var ErrCRIImageUncertain = errors.New("CRI image deletion result is uncertain")

var criImageID = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
var criNodeUID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)

// CRIImageTarget binds one immutable image identity to the runtime and node
// where it was observed. The fingerprint covers the exact ID, aliases and size.
type CRIImageTarget struct {
	NodeUID     string `json:"nodeUid"`
	Endpoint    string `json:"endpoint"`
	ImageID     string `json:"imageId"`
	Fingerprint string `json:"fingerprint"`
}

// CRIImageLease must fence desired, paused and offline workload references and
// concurrent pulls for this image until Finish returns. Local container checks
// supplement that distributed admission; they never replace it.
type CRIImageLease struct {
	Finish func(string) error
}

type CRIImageAdmission func(context.Context, CRIImageTarget) (CRIImageLease, error)

type criImageClient interface {
	ListImages(context.Context, *runtimeapi.ListImagesRequest, ...grpc.CallOption) (*runtimeapi.ListImagesResponse, error)
	ListContainers(context.Context, *runtimeapi.ListContainersRequest, ...grpc.CallOption) (*runtimeapi.ListContainersResponse, error)
	RemoveImage(context.Context, *runtimeapi.RemoveImageRequest, ...grpc.CallOption) (*runtimeapi.RemoveImageResponse, error)
}

func criImageFingerprint(image *runtimeapi.Image) (string, error) {
	if image == nil || !criImageID.MatchString(image.Id) || len(image.RepoTags) > 1000 || len(image.RepoDigests) > 1000 {
		return "", cleanup.ErrInvalid
	}
	validNames := func(values []string) ([]string, error) {
		result := append([]string(nil), values...)
		for _, value := range result {
			if value == "" || len(value) > 512 || strings.ContainsRune(value, 0) {
				return nil, cleanup.ErrInvalid
			}
		}
		sort.Strings(result)
		return result, nil
	}
	tags, err := validNames(image.RepoTags)
	if err != nil {
		return "", err
	}
	digests, err := validNames(image.RepoDigests)
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(struct {
		Protocol int      `json:"protocol"`
		ID       string   `json:"id"`
		Tags     []string `json:"tags"`
		Digests  []string `json:"digests"`
		Size     uint64   `json:"size"`
	}{1, image.Id, tags, digests, image.Size_})
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:]), nil
}

func InspectCRIImageTarget(nodeUID, endpoint string, image *runtimeapi.Image) (CRIImageTarget, error) {
	target := CRIImageTarget{NodeUID: nodeUID, Endpoint: endpoint}
	if !criNodeUID.MatchString(nodeUID) || !validCRIEndpoint(endpoint) || image == nil {
		return target, cleanup.ErrInvalid
	}
	target.ImageID = image.Id
	fingerprint, err := criImageFingerprint(image)
	if err != nil {
		return target, err
	}
	target.Fingerprint = fingerprint
	return target, nil
}

func validCRIImageTarget(target CRIImageTarget) bool {
	if !criNodeUID.MatchString(target.NodeUID) || !validCRIEndpoint(target.Endpoint) || !criImageID.MatchString(target.ImageID) {
		return false
	}
	decoded, err := hex.DecodeString(target.Fingerprint)
	return err == nil && len(decoded) == sha256.Size && hex.EncodeToString(decoded) == target.Fingerprint
}

func inspectCRIImage(ctx context.Context, client criImageClient, target CRIImageTarget) (*runtimeapi.Image, error) {
	listed, err := client.ListImages(ctx, &runtimeapi.ListImagesRequest{})
	if err != nil || listed == nil || len(listed.Images) > 20000 {
		return nil, cleanup.ErrConflict
	}
	var match *runtimeapi.Image
	for _, image := range listed.Images {
		if image == nil {
			return nil, cleanup.ErrConflict
		}
		if image.Id == target.ImageID {
			if match != nil {
				return nil, cleanup.ErrConflict
			}
			match = image
		}
	}
	if match == nil {
		return nil, cleanup.ErrNotFound
	}
	fingerprint, err := criImageFingerprint(match)
	if err != nil || fingerprint != target.Fingerprint {
		return nil, cleanup.ErrConflict
	}
	return match, nil
}

func imageAliases(image *runtimeapi.Image) map[string]struct{} {
	aliases := map[string]struct{}{runtimeID(image.Id): {}}
	for _, value := range image.RepoTags {
		aliases[runtimeID(value)] = struct{}{}
	}
	for _, value := range image.RepoDigests {
		aliases[runtimeID(value)] = struct{}{}
	}
	return aliases
}

func ensureCRIImageUnused(ctx context.Context, client criImageClient, image *runtimeapi.Image) error {
	if image.Pinned {
		return cleanup.ErrConflict
	}
	listed, err := client.ListContainers(ctx, &runtimeapi.ListContainersRequest{})
	if err != nil || listed == nil || len(listed.Containers) > 100000 {
		return cleanup.ErrConflict
	}
	aliases := imageAliases(image)
	for _, container := range listed.Containers {
		if container == nil || container.ImageRef == "" {
			return cleanup.ErrConflict
		}
		if _, ok := aliases[runtimeID(container.ImageRef)]; ok {
			return cleanup.ErrConflict
		}
		if container.Image != nil {
			if _, ok := aliases[runtimeID(container.Image.Image)]; ok {
				return cleanup.ErrConflict
			}
		}
	}
	return nil
}

// DeleteCRIImage removes one immutable image exactly once while a distributed
// admission is held. Any error after RemoveImage starts is uncertain and must
// be recovered by a read-only status path; this function never retries it.
func DeleteCRIImage(ctx context.Context, target CRIImageTarget, client criImageClient, admit CRIImageAdmission) (state string, resultErr error) {
	state = "failed"
	if !validCRIImageTarget(target) || client == nil {
		return state, cleanup.ErrInvalid
	}
	if admit == nil {
		return state, cleanup.ErrUnsupported
	}
	lease, err := admit(ctx, target)
	if err != nil {
		return state, err
	}
	if lease.Finish == nil {
		return state, cleanup.ErrUnsupported
	}
	mutationStarted := false
	defer func() {
		if finishErr := lease.Finish(state); finishErr != nil {
			if errors.Is(finishErr, errNodeAwaitingExit) {
				resultErr = finishErr
				return
			}
			if mutationStarted {
				state = "unknown"
				resultErr = ErrCRIImageUncertain
			} else if resultErr == nil {
				resultErr = finishErr
			}
		}
	}()

	image, err := inspectCRIImage(ctx, client, target)
	if err != nil {
		return state, err
	}
	if err := ensureCRIImageUnused(ctx, client, image); err != nil {
		return state, err
	}
	if err := ctx.Err(); err != nil {
		return state, err
	}
	state = "unknown"
	mutationStarted = true
	if _, err := client.RemoveImage(ctx, &runtimeapi.RemoveImageRequest{Image: &runtimeapi.ImageSpec{Image: target.ImageID}}); err != nil {
		return state, ErrCRIImageUncertain
	}
	if _, err := inspectCRIImage(ctx, client, target); !errors.Is(err, cleanup.ErrNotFound) {
		return state, ErrCRIImageUncertain
	}
	state = "deleted"
	return state, nil
}
