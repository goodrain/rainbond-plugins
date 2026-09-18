package admission

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"time"

	admissionv1 "k8s.io/api/admission/v1"
	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/rainbond/rainbond-gpu/internal/models"
)

const (
	// WebhookPath is the dedicated HTTP endpoint served by the TLS webhook server.
	WebhookPath = "/admission/v1/mutate-workloads"
	// ServiceIDLabel preserves the existing Rainbond workload identity contract.
	ServiceIDLabel = "service_alias"

	maxAdmissionBodyBytes int64 = 1 << 20
)

var (
	deploymentResource  = metav1.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	statefulSetResource = metav1.GroupVersionResource{Group: "apps", Version: "v1", Resource: "statefulsets"}
	deploymentKind      = metav1.GroupVersionKind{Group: "apps", Version: "v1", Kind: "Deployment"}
	statefulSetKind     = metav1.GroupVersionKind{Group: "apps", Version: "v1", Kind: "StatefulSet"}
)

// ConfigCache is the cache-only dependency used by the admission hot path.
type ConfigCache interface {
	Ready() bool
	Get(string) (models.ComponentGPUConfig, bool)
}

type handler struct {
	cache   ConfigCache
	mutator WorkloadMutator
	logger  admissionLogger
}

type admissionLogger interface {
	Printf(string, ...any)
}

type jsonPatchOperation struct {
	Operation string `json:"op"`
	Path      string `json:"path"`
	Value     any    `json:"value"`
}

// NewHandler creates the cache-only apps/v1 workload admission handler.
func NewHandler(cache ConfigCache, mutator WorkloadMutator) http.Handler {
	return newHandler(cache, mutator, log.Default())
}

func newHandler(cache ConfigCache, mutator WorkloadMutator, logger admissionLogger) http.Handler {
	if logger == nil {
		logger = log.Default()
	}
	return &handler{cache: cache, mutator: mutator, logger: logger}
}

func (h *handler) ServeHTTP(responseWriter http.ResponseWriter, request *http.Request) {
	started := time.Now()
	if request.Method != http.MethodPost {
		responseWriter.Header().Set("Allow", http.MethodPost)
		writeHTTPError(responseWriter, http.StatusMethodNotAllowed)
		return
	}

	mediaType, _, err := mime.ParseMediaType(request.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeHTTPError(responseWriter, http.StatusUnsupportedMediaType)
		return
	}

	if h.cache == nil || !h.cache.Ready() {
		writeHTTPError(responseWriter, http.StatusServiceUnavailable)
		return
	}

	request.Body = http.MaxBytesReader(responseWriter, request.Body, maxAdmissionBodyBytes)
	decoder := json.NewDecoder(request.Body)
	var review admissionv1.AdmissionReview
	if err := decoder.Decode(&review); err != nil {
		writeDecodeError(responseWriter, err)
		return
	}
	if err := rejectTrailingJSON(decoder); err != nil {
		writeDecodeError(responseWriter, err)
		return
	}
	if review.APIVersion != "admission.k8s.io/v1" || review.Kind != "AdmissionReview" || review.Request == nil {
		writeHTTPError(responseWriter, http.StatusBadRequest)
		return
	}

	admissionResponse := h.admit(review.Request)
	h.logDecision(review.Request, admissionResponse, time.Since(started))
	writeAdmissionResponse(responseWriter, admissionResponse)
}

func (h *handler) logDecision(
	request *admissionv1.AdmissionRequest,
	response *admissionv1.AdmissionResponse,
	duration time.Duration,
) {
	message := ""
	if response.Result != nil {
		message = response.Result.Message
	}
	dryRun := request.DryRun != nil && *request.DryRun
	mutated := response.Allowed && len(response.Patch) > 0
	h.logger.Printf(
		"Admission webhook handled uid=%q operation=%q resource=%q namespace=%q name=%q dry_run=%t allowed=%t mutated=%t message=%q duration=%s",
		request.UID,
		request.Operation,
		request.Resource.Resource,
		request.Namespace,
		request.Name,
		dryRun,
		response.Allowed,
		mutated,
		message,
		duration,
	)
}

func (h *handler) admit(request *admissionv1.AdmissionRequest) *admissionv1.AdmissionResponse {
	response := &admissionv1.AdmissionResponse{UID: request.UID}
	if request.Operation != admissionv1.Create && request.Operation != admissionv1.Update {
		return deny(response, "admission operation is not supported")
	}
	if request.SubResource != "" {
		return deny(response, "admission subresource is not supported")
	}

	switch request.Resource {
	case deploymentResource:
		if request.Kind != deploymentKind {
			return deny(response, "admission kind does not match resource")
		}
		return h.admitDeployment(request, response)
	case statefulSetResource:
		if request.Kind != statefulSetKind {
			return deny(response, "admission kind does not match resource")
		}
		return h.admitStatefulSet(request, response)
	default:
		return deny(response, "admission resource is not supported")
	}
}

func (h *handler) admitDeployment(
	request *admissionv1.AdmissionRequest,
	response *admissionv1.AdmissionResponse,
) *admissionv1.AdmissionResponse {
	deployment, err := decodeDeployment(request.Object.Raw)
	if err != nil {
		return deny(response, "admission object is invalid")
	}
	if !typeMetaMatches(deployment.TypeMeta, deploymentKind) || !requestIdentityMatches(request, deployment) {
		return deny(response, "admission object identity is invalid")
	}

	var previous *appsv1.Deployment
	if request.Operation == admissionv1.Update {
		previous, err = decodeDeployment(request.OldObject.Raw)
		if err != nil {
			return deny(response, "admission old object is required for updates")
		}
		if !typeMetaMatches(previous.TypeMeta, deploymentKind) || !workloadIdentityMatches(deployment, previous) {
			return deny(response, "admission update identity is invalid")
		}
	}

	config := h.configForLabels(deployment.Labels)
	beforeTemplate, err := json.Marshal(deployment.Spec.Template)
	if err != nil {
		return deny(response, "workload mutation failed")
	}
	changed, err := h.mutator.MutateDeployment(deployment, previous, config)
	if err != nil {
		return deny(response, "workload mutation failed")
	}
	if !changed {
		return allow(response)
	}
	return patchTemplate(response, beforeTemplate, deployment.Spec.Template)
}

func (h *handler) admitStatefulSet(
	request *admissionv1.AdmissionRequest,
	response *admissionv1.AdmissionResponse,
) *admissionv1.AdmissionResponse {
	statefulSet, err := decodeStatefulSet(request.Object.Raw)
	if err != nil {
		return deny(response, "admission object is invalid")
	}
	if !typeMetaMatches(statefulSet.TypeMeta, statefulSetKind) || !requestIdentityMatches(request, statefulSet) {
		return deny(response, "admission object identity is invalid")
	}

	var previous *appsv1.StatefulSet
	if request.Operation == admissionv1.Update {
		previous, err = decodeStatefulSet(request.OldObject.Raw)
		if err != nil {
			return deny(response, "admission old object is required for updates")
		}
		if !typeMetaMatches(previous.TypeMeta, statefulSetKind) || !workloadIdentityMatches(statefulSet, previous) {
			return deny(response, "admission update identity is invalid")
		}
	}

	config := h.configForLabels(statefulSet.Labels)
	beforeTemplate, err := json.Marshal(statefulSet.Spec.Template)
	if err != nil {
		return deny(response, "workload mutation failed")
	}
	changed, err := h.mutator.MutateStatefulSet(statefulSet, previous, config)
	if err != nil {
		return deny(response, "workload mutation failed")
	}
	if !changed {
		return allow(response)
	}
	return patchTemplate(response, beforeTemplate, statefulSet.Spec.Template)
}

func (h *handler) configForLabels(labels map[string]string) models.ComponentGPUConfig {
	serviceID := labels[ServiceIDLabel]
	if serviceID == "" {
		return models.ComponentGPUConfig{}
	}
	config, _ := h.cache.Get(serviceID)
	return config
}

func typeMetaMatches(typeMeta metav1.TypeMeta, expected metav1.GroupVersionKind) bool {
	return typeMeta.APIVersion == expected.Group+"/"+expected.Version && typeMeta.Kind == expected.Kind
}

func requestIdentityMatches(request *admissionv1.AdmissionRequest, object metav1.Object) bool {
	return request.Name == object.GetName() && request.Namespace == object.GetNamespace()
}

func workloadIdentityMatches(current, previous metav1.Object) bool {
	return current.GetName() == previous.GetName() &&
		current.GetNamespace() == previous.GetNamespace() &&
		current.GetUID() == previous.GetUID()
}

func decodeDeployment(raw []byte) (*appsv1.Deployment, error) {
	if isMissingRawObject(raw) {
		return nil, io.ErrUnexpectedEOF
	}
	var deployment *appsv1.Deployment
	if err := json.Unmarshal(raw, &deployment); err != nil || deployment == nil {
		if err == nil {
			err = io.ErrUnexpectedEOF
		}
		return nil, err
	}
	return deployment, nil
}

func decodeStatefulSet(raw []byte) (*appsv1.StatefulSet, error) {
	if isMissingRawObject(raw) {
		return nil, io.ErrUnexpectedEOF
	}
	var statefulSet *appsv1.StatefulSet
	if err := json.Unmarshal(raw, &statefulSet); err != nil || statefulSet == nil {
		if err == nil {
			err = io.ErrUnexpectedEOF
		}
		return nil, err
	}
	return statefulSet, nil
}

func isMissingRawObject(raw []byte) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null"))
}

func patchTemplate(
	response *admissionv1.AdmissionResponse,
	beforeTemplate []byte,
	template any,
) *admissionv1.AdmissionResponse {
	afterTemplate, err := json.Marshal(template)
	if err != nil {
		return deny(response, "workload mutation failed")
	}
	if bytes.Equal(beforeTemplate, afterTemplate) {
		return allow(response)
	}

	patch, err := json.Marshal([]jsonPatchOperation{{
		Operation: "replace",
		Path:      "/spec/template",
		Value:     template,
	}})
	if err != nil {
		return deny(response, "workload mutation failed")
	}
	patchType := admissionv1.PatchTypeJSONPatch
	response.Allowed = true
	response.PatchType = &patchType
	response.Patch = patch
	return response
}

func allow(response *admissionv1.AdmissionResponse) *admissionv1.AdmissionResponse {
	response.Allowed = true
	return response
}

func deny(response *admissionv1.AdmissionResponse, message string) *admissionv1.AdmissionResponse {
	response.Allowed = false
	response.Result = &metav1.Status{
		Status:  metav1.StatusFailure,
		Message: message,
		Reason:  metav1.StatusReasonInvalid,
		Code:    http.StatusUnprocessableEntity,
	}
	return response
}

func writeAdmissionResponse(responseWriter http.ResponseWriter, response *admissionv1.AdmissionResponse) {
	responseWriter.Header().Set("Content-Type", "application/json")
	responseWriter.WriteHeader(http.StatusOK)
	review := admissionv1.AdmissionReview{
		TypeMeta: metav1.TypeMeta{APIVersion: "admission.k8s.io/v1", Kind: "AdmissionReview"},
		Response: response,
	}
	_ = json.NewEncoder(responseWriter).Encode(review)
}

func rejectTrailingJSON(decoder *json.Decoder) error {
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		if err == nil {
			return errors.New("multiple JSON values")
		}
		return err
	}
	return nil
}

func writeDecodeError(responseWriter http.ResponseWriter, err error) {
	var maxBytesError *http.MaxBytesError
	if errors.As(err, &maxBytesError) {
		writeHTTPError(responseWriter, http.StatusRequestEntityTooLarge)
		return
	}
	writeHTTPError(responseWriter, http.StatusBadRequest)
}

func writeHTTPError(responseWriter http.ResponseWriter, status int) {
	http.Error(responseWriter, http.StatusText(status), status)
}
