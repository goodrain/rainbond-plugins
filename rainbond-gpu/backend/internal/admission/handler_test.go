package admission

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	admissionv1 "k8s.io/api/admission/v1"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"

	"github.com/rainbond/rainbond-gpu/internal/models"
)

type fakeConfigCache struct {
	ready    bool
	values   map[string]models.ComponentGPUConfig
	getCalls int
}

func (f *fakeConfigCache) Ready() bool {
	return f.ready
}

func (f *fakeConfigCache) Get(serviceID string) (models.ComponentGPUConfig, bool) {
	f.getCalls++
	config, found := f.values[serviceID]
	return config, found
}

func TestHandlerLogsAdmissionDecision(t *testing.T) {
	tests := []struct {
		name          string
		config        models.ComponentGPUConfig
		mutateObject  func(*appsv1.Deployment)
		wantFragments []string
	}{
		{
			name: "allowed mutation",
			config: models.ComponentGPUConfig{
				ServiceID: "service-a",
				GPUType:   "nvidia.com/gpu",
				GPUCount:  1,
			},
			wantFragments: []string{
				`Admission webhook handled`,
				`uid="request-uid"`,
				`operation="CREATE"`,
				`resource="deployments"`,
				`namespace="default"`,
				`name="test-deployment"`,
				`dry_run=true`,
				`allowed=true`,
				`mutated=true`,
				`message=""`,
				`duration=`,
			},
		},
		{
			name:   "allowed without mutation",
			config: models.ComponentGPUConfig{ServiceID: "service-a"},
			wantFragments: []string{
				`allowed=true`,
				`mutated=false`,
				`message=""`,
			},
		},
		{
			name: "denied mutation",
			config: models.ComponentGPUConfig{
				ServiceID: "service-a",
				GPUType:   "nvidia.com/gpu",
				GPUCount:  1,
			},
			mutateObject: func(deployment *appsv1.Deployment) {
				deployment.Spec.Template.Spec.Containers = append(
					deployment.Spec.Template.Spec.Containers,
					corev1.Container{Name: "sidecar", Image: "example.invalid/sidecar:v1"},
				)
			},
			wantFragments: []string{
				`allowed=false`,
				`mutated=false`,
				`message="workload mutation failed"`,
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			deployment := testAdmissionDeployment("service-a")
			deployment.Spec.Template.Spec.Containers[0].Env = []corev1.EnvVar{{
				Name:  "PASSWORD",
				Value: "must-not-appear-in-admission-log",
			}}
			if test.mutateObject != nil {
				test.mutateObject(deployment)
			}
			body := admissionReviewBody(t, admissionv1.Create, "deployments", deployment, nil)
			body = mutateAdmissionRequest(t, body, func(request *admissionv1.AdmissionRequest) {
				dryRun := true
				request.DryRun = &dryRun
			})

			var output bytes.Buffer
			handler := newHandler(
				readyConfigCache("service-a", test.config),
				WorkloadMutator{},
				log.New(&output, "", 0),
			)
			serveAdmission(t, handler, body)

			logged := output.String()
			for _, fragment := range test.wantFragments {
				if !strings.Contains(logged, fragment) {
					t.Fatalf("admission log %q does not contain %q", logged, fragment)
				}
			}
			if strings.Contains(logged, "must-not-appear-in-admission-log") {
				t.Fatalf("admission log contains request body data: %q", logged)
			}
		})
	}
}

func TestHandlerMutatesDeploymentFromCache(t *testing.T) {
	cache := readyConfigCache("service-a", models.ComponentGPUConfig{
		ServiceID: "service-a",
		GPUType:   "nvidia.com/gpu",
		GPUCount:  1,
	})
	handler := NewHandler(cache, WorkloadMutator{})
	deployment := testAdmissionDeployment("service-a")

	response := serveAdmission(t, handler, admissionReviewBody(t, admissionv1.Create, "deployments", deployment, nil))

	if response.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", response.Code, response.Body.String())
	}
	if contentType := response.Header().Get("Content-Type"); contentType != "application/json" {
		t.Fatalf("expected application/json response, got %q", contentType)
	}
	review := decodeAdmissionResponse(t, response)
	assertAllowedPatch(t, review, "request-uid")

	var operations []struct {
		Op    string                 `json:"op"`
		Path  string                 `json:"path"`
		Value corev1.PodTemplateSpec `json:"value"`
	}
	if err := json.Unmarshal(review.Response.Patch, &operations); err != nil {
		t.Fatalf("decode JSON patch: %v", err)
	}
	if len(operations) != 1 || operations[0].Op != "replace" || operations[0].Path != "/spec/template" {
		t.Fatalf("unexpected patch operations: %#v", operations)
	}
	quantity := operations[0].Value.Spec.Containers[0].Resources.Limits[corev1.ResourceName("nvidia.com/gpu")]
	if quantity.Value() != 1 {
		t.Fatalf("expected one GPU in patched Pod template, got %s", quantity.String())
	}
}

func TestHandlerMutatesStatefulSetUpdateFromCache(t *testing.T) {
	cache := readyConfigCache("service-a", models.ComponentGPUConfig{
		ServiceID: "service-a",
		GPUType:   "nvidia.com/vgpu",
		GPUCount:  2,
		GPUMemory: 4096,
	})
	handler := NewHandler(cache, WorkloadMutator{})
	statefulSet := testAdmissionStatefulSet("service-a")
	previous := statefulSet.DeepCopy()

	response := serveAdmission(t, handler, admissionReviewBody(t, admissionv1.Update, "statefulsets", statefulSet, previous))

	if response.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", response.Code, response.Body.String())
	}
	review := decodeAdmissionResponse(t, response)
	assertAllowedPatch(t, review, "request-uid")
}

func TestHandlerSkipsMissingLabelOrConfig(t *testing.T) {
	tests := []struct {
		name       string
		serviceID  string
		cacheValue map[string]models.ComponentGPUConfig
	}{
		{name: "missing label", serviceID: "", cacheValue: map[string]models.ComponentGPUConfig{}},
		{name: "cache miss", serviceID: "service-a", cacheValue: map[string]models.ComponentGPUConfig{}},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			cache := &fakeConfigCache{ready: true, values: test.cacheValue}
			handler := NewHandler(cache, WorkloadMutator{})
			response := serveAdmission(t, handler, admissionReviewBody(
				t,
				admissionv1.Create,
				"deployments",
				testAdmissionDeployment(test.serviceID),
				nil,
			))

			if response.Code != http.StatusOK {
				t.Fatalf("expected HTTP 200, got %d: %s", response.Code, response.Body.String())
			}
			review := decodeAdmissionResponse(t, response)
			if !review.Response.Allowed {
				t.Fatal("expected request to be allowed")
			}
			if review.Response.Patch != nil || review.Response.PatchType != nil {
				t.Fatalf("expected no patch, got %s", review.Response.Patch)
			}
		})
	}
}

func TestHandlerCreateCleansForgedManagedAnnotationsWithoutConfig(t *testing.T) {
	tests := []struct {
		name      string
		serviceID string
	}{
		{name: "missing label", serviceID: ""},
		{name: "cache miss", serviceID: "service-a"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			deployment := testAdmissionDeployment(test.serviceID)
			deployment.Spec.Template.Annotations = map[string]string{
				ManagedResourcesAnnotation: "client-forged-state",
				ConfigHashAnnotation:       "client-forged-hash",
			}
			handler := NewHandler(&fakeConfigCache{ready: true, values: map[string]models.ComponentGPUConfig{}}, WorkloadMutator{})

			response := serveAdmission(t, handler, admissionReviewBody(
				t,
				admissionv1.Create,
				"deployments",
				deployment,
				nil,
			))

			review := decodeAdmissionResponse(t, response)
			assertAllowedPatch(t, review, "request-uid")
			template := decodePatchedTemplate(t, review)
			if _, exists := template.Annotations[ManagedResourcesAnnotation]; exists {
				t.Fatal("expected forged managed-resources annotation to be removed")
			}
			if _, exists := template.Annotations[ConfigHashAnnotation]; exists {
				t.Fatal("expected forged config-hash annotation to be removed")
			}
		})
	}
}

func TestHandlerUpdateCleansPreviousManagedGPUWithoutConfig(t *testing.T) {
	config := models.ComponentGPUConfig{ServiceID: "service-a", GPUType: "nvidia.com/gpu", GPUCount: 1}
	tests := []struct {
		name         string
		removeLabel  bool
		cacheConfigs map[string]models.ComponentGPUConfig
	}{
		{name: "cache miss", cacheConfigs: map[string]models.ComponentGPUConfig{}},
		{name: "service alias removed", removeLabel: true, cacheConfigs: map[string]models.ComponentGPUConfig{"service-a": config}},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			previous := testAdmissionDeployment("service-a")
			if changed, err := (WorkloadMutator{}).MutateDeployment(previous, nil, config); err != nil || !changed {
				t.Fatalf("prepare managed Deployment: changed=%v err=%v", changed, err)
			}
			current := previous.DeepCopy()
			if test.removeLabel {
				delete(current.Labels, ServiceIDLabel)
			}
			handler := NewHandler(&fakeConfigCache{ready: true, values: test.cacheConfigs}, WorkloadMutator{})

			response := serveAdmission(t, handler, admissionReviewBody(
				t,
				admissionv1.Update,
				"deployments",
				current,
				previous,
			))

			review := decodeAdmissionResponse(t, response)
			assertAllowedPatch(t, review, "request-uid")
			template := decodePatchedTemplate(t, review)
			container := template.Spec.Containers[0]
			if _, exists := container.Resources.Requests[corev1.ResourceName("nvidia.com/gpu")]; exists {
				t.Fatal("expected previous managed GPU request to be removed")
			}
			if _, exists := container.Resources.Limits[corev1.ResourceName("nvidia.com/gpu")]; exists {
				t.Fatal("expected previous managed GPU limit to be removed")
			}
			if _, exists := template.Annotations[ManagedResourcesAnnotation]; exists {
				t.Fatal("expected managed-resources annotation to be removed")
			}
			if _, exists := template.Annotations[ConfigHashAnnotation]; exists {
				t.Fatal("expected config-hash annotation to be removed")
			}
		})
	}
}

func TestHandlerReturnsNoPatchForIdempotentUpdate(t *testing.T) {
	config := models.ComponentGPUConfig{ServiceID: "service-a", GPUType: "nvidia.com/gpu", GPUCount: 1}
	deployment := testAdmissionDeployment("service-a")
	if changed, err := (WorkloadMutator{}).MutateDeployment(deployment, nil, config); err != nil || !changed {
		t.Fatalf("prepare previously mutated Deployment: changed=%v err=%v", changed, err)
	}
	handler := NewHandler(readyConfigCache("service-a", config), WorkloadMutator{})

	response := serveAdmission(t, handler, admissionReviewBody(
		t,
		admissionv1.Update,
		"deployments",
		deployment.DeepCopy(),
		deployment.DeepCopy(),
	))

	review := decodeAdmissionResponse(t, response)
	if !review.Response.Allowed {
		t.Fatal("expected idempotent request to be allowed")
	}
	if review.Response.Patch != nil || review.Response.PatchType != nil {
		t.Fatalf("expected no patch for idempotent mutation, got %s", review.Response.Patch)
	}
}

func TestHandlerRejectsUnsupportedOrInvalidAdmissionRequests(t *testing.T) {
	tests := []struct {
		name      string
		operation admissionv1.Operation
		resource  string
		object    any
		oldObject any
	}{
		{
			name:      "unsupported resource",
			operation: admissionv1.Create,
			resource:  "daemonsets",
			object:    testAdmissionDeployment("service-a"),
		},
		{
			name:      "unsupported operation",
			operation: admissionv1.Delete,
			resource:  "deployments",
			object:    testAdmissionDeployment("service-a"),
		},
		{
			name:      "update missing old object",
			operation: admissionv1.Update,
			resource:  "deployments",
			object:    testAdmissionDeployment("service-a"),
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			handler := NewHandler(readyConfigCache("service-a", models.ComponentGPUConfig{
				ServiceID: "service-a",
				GPUType:   "nvidia.com/gpu",
				GPUCount:  1,
			}), WorkloadMutator{})
			response := serveAdmission(t, handler, admissionReviewBody(
				t,
				test.operation,
				test.resource,
				test.object,
				test.oldObject,
			))

			if response.Code != http.StatusOK {
				t.Fatalf("expected AdmissionReview denial with HTTP 200, got %d", response.Code)
			}
			review := decodeAdmissionResponse(t, response)
			if review.Response.Allowed {
				t.Fatal("expected request to be denied")
			}
			if review.Response.UID != types.UID("request-uid") {
				t.Fatalf("expected response UID request-uid, got %q", review.Response.UID)
			}
			if review.Response.Result == nil || review.Response.Result.Message == "" {
				t.Fatal("expected a generic denial status")
			}
		})
	}
}

func TestHandlerRejectsMismatchedRequestGVKAndSubresourceBeforeCacheLookup(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*admissionv1.AdmissionRequest)
	}{
		{
			name: "kind does not correspond to resource",
			mutate: func(request *admissionv1.AdmissionRequest) {
				request.Kind.Kind = "StatefulSet"
			},
		},
		{
			name: "kind group mismatch",
			mutate: func(request *admissionv1.AdmissionRequest) {
				request.Kind.Group = "batch"
			},
		},
		{
			name: "kind version mismatch",
			mutate: func(request *admissionv1.AdmissionRequest) {
				request.Kind.Version = "v1beta1"
			},
		},
		{
			name: "resource version mismatch",
			mutate: func(request *admissionv1.AdmissionRequest) {
				request.Resource.Version = "v1beta1"
			},
		},
		{
			name: "subresource",
			mutate: func(request *admissionv1.AdmissionRequest) {
				request.SubResource = "status"
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			cache := readyConfigCache("service-a", models.ComponentGPUConfig{
				ServiceID: "service-a",
				GPUType:   "nvidia.com/gpu",
				GPUCount:  1,
			})
			body := mutateAdmissionRequest(t, admissionReviewBody(
				t,
				admissionv1.Create,
				"deployments",
				testAdmissionDeployment("service-a"),
				nil,
			), test.mutate)

			response := serveAdmission(t, NewHandler(cache, WorkloadMutator{}), body)

			assertAdmissionDenied(t, response)
			if cache.getCalls != 0 {
				t.Fatalf("expected validation before cache lookup, got %d cache calls", cache.getCalls)
			}
		})
	}
}

func TestHandlerRejectsMismatchedObjectTypeMetaBeforeCacheLookup(t *testing.T) {
	tests := []struct {
		name     string
		resource string
		object   func() any
	}{
		{
			name:     "deployment kind",
			resource: "deployments",
			object: func() any {
				deployment := testAdmissionDeployment("service-a")
				deployment.Kind = "StatefulSet"
				return deployment
			},
		},
		{
			name:     "deployment api version",
			resource: "deployments",
			object: func() any {
				deployment := testAdmissionDeployment("service-a")
				deployment.APIVersion = "apps/v1beta1"
				return deployment
			},
		},
		{
			name:     "statefulset kind",
			resource: "statefulsets",
			object: func() any {
				statefulSet := testAdmissionStatefulSet("service-a")
				statefulSet.Kind = "Deployment"
				return statefulSet
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			cache := readyConfigCache("service-a", models.ComponentGPUConfig{
				ServiceID: "service-a",
				GPUType:   "nvidia.com/gpu",
				GPUCount:  1,
			})

			response := serveAdmission(t, NewHandler(cache, WorkloadMutator{}), admissionReviewBody(
				t,
				admissionv1.Create,
				test.resource,
				test.object(),
				nil,
			))

			assertAdmissionDenied(t, response)
			if cache.getCalls != 0 {
				t.Fatalf("expected validation before cache lookup, got %d cache calls", cache.getCalls)
			}
		})
	}
}

func TestHandlerRejectsMismatchedUpdateIdentityBeforeCacheLookup(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*appsv1.Deployment)
	}{
		{name: "kind", mutate: func(old *appsv1.Deployment) { old.Kind = "StatefulSet" }},
		{name: "name", mutate: func(old *appsv1.Deployment) { old.Name = "another-name" }},
		{name: "namespace", mutate: func(old *appsv1.Deployment) { old.Namespace = "another-namespace" }},
		{name: "uid", mutate: func(old *appsv1.Deployment) { old.UID = types.UID("another-uid") }},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			current := testAdmissionDeployment("service-a")
			previous := current.DeepCopy()
			test.mutate(previous)
			cache := readyConfigCache("service-a", models.ComponentGPUConfig{
				ServiceID: "service-a",
				GPUType:   "nvidia.com/gpu",
				GPUCount:  1,
			})

			response := serveAdmission(t, NewHandler(cache, WorkloadMutator{}), admissionReviewBody(
				t,
				admissionv1.Update,
				"deployments",
				current,
				previous,
			))

			assertAdmissionDenied(t, response)
			if cache.getCalls != 0 {
				t.Fatalf("expected identity validation before cache lookup, got %d cache calls", cache.getCalls)
			}
		})
	}
}

func TestHandlerRejectsMismatchedStatefulSetUpdateIdentityBeforeCacheLookup(t *testing.T) {
	current := testAdmissionStatefulSet("service-a")
	previous := current.DeepCopy()
	previous.UID = types.UID("another-uid")
	cache := readyConfigCache("service-a", models.ComponentGPUConfig{
		ServiceID: "service-a",
		GPUType:   "nvidia.com/gpu",
		GPUCount:  1,
	})

	response := serveAdmission(t, NewHandler(cache, WorkloadMutator{}), admissionReviewBody(
		t,
		admissionv1.Update,
		"statefulsets",
		current,
		previous,
	))

	assertAdmissionDenied(t, response)
	if cache.getCalls != 0 {
		t.Fatalf("expected identity validation before cache lookup, got %d cache calls", cache.getCalls)
	}
}

func TestHandlerValidatesRequestIdentityWhenPresent(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*admissionv1.AdmissionRequest)
		deny   bool
	}{
		{name: "name mismatch", mutate: func(request *admissionv1.AdmissionRequest) { request.Name = "another-name" }, deny: true},
		{name: "namespace mismatch", mutate: func(request *admissionv1.AdmissionRequest) { request.Namespace = "another-namespace" }, deny: true},
		{name: "empty request identity mismatches named object", mutate: func(request *admissionv1.AdmissionRequest) {
			request.Name = ""
			request.Namespace = ""
		}, deny: true},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			cache := readyConfigCache("service-a", models.ComponentGPUConfig{
				ServiceID: "service-a",
				GPUType:   "nvidia.com/gpu",
				GPUCount:  1,
			})
			body := mutateAdmissionRequest(t, admissionReviewBody(
				t,
				admissionv1.Create,
				"deployments",
				testAdmissionDeployment("service-a"),
				nil,
			), test.mutate)

			response := serveAdmission(t, NewHandler(cache, WorkloadMutator{}), body)

			if test.deny {
				assertAdmissionDenied(t, response)
				if cache.getCalls != 0 {
					t.Fatalf("expected identity validation before cache lookup, got %d cache calls", cache.getCalls)
				}
				return
			}
			assertAllowedPatch(t, decodeAdmissionResponse(t, response), "request-uid")
		})
	}
}

func TestHandlerAllowsMatchingEmptyRequestIdentity(t *testing.T) {
	deployment := testAdmissionDeployment("service-a")
	deployment.Name = ""
	deployment.Namespace = ""
	deployment.GenerateName = "generated-deployment-"
	cache := readyConfigCache("service-a", models.ComponentGPUConfig{
		ServiceID: "service-a",
		GPUType:   "nvidia.com/gpu",
		GPUCount:  1,
	})

	response := serveAdmission(t, NewHandler(cache, WorkloadMutator{}), admissionReviewBody(
		t,
		admissionv1.Create,
		"deployments",
		deployment,
		nil,
	))

	assertAllowedPatch(t, decodeAdmissionResponse(t, response), "request-uid")
}

func TestHandlerReturnsDenialForMutatorError(t *testing.T) {
	handler := NewHandler(readyConfigCache("service-a", models.ComponentGPUConfig{
		ServiceID: "service-a",
		GPUType:   "cpu",
		GPUCount:  1,
	}), WorkloadMutator{})

	response := serveAdmission(t, handler, admissionReviewBody(
		t,
		admissionv1.Create,
		"deployments",
		testAdmissionDeployment("service-a"),
		nil,
	))

	review := decodeAdmissionResponse(t, response)
	if review.Response.Allowed {
		t.Fatal("expected mutator error to deny request")
	}
	if strings.Contains(review.Response.Result.Message, "cpu") {
		t.Fatalf("expected generic external error, got %q", review.Response.Result.Message)
	}
}

func TestHandlerReturnsServiceUnavailableWhenCacheNotReady(t *testing.T) {
	handler := NewHandler(&fakeConfigCache{ready: false}, WorkloadMutator{})
	response := serveAdmission(t, handler, admissionReviewBody(
		t,
		admissionv1.Create,
		"deployments",
		testAdmissionDeployment("service-a"),
		nil,
	))

	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected HTTP 503, got %d", response.Code)
	}
	if strings.Contains(response.Body.String(), "service-a") {
		t.Fatalf("response leaked request content: %q", response.Body.String())
	}
}

func TestHandlerValidatesHTTPEnvelope(t *testing.T) {
	validBody := admissionReviewBody(t, admissionv1.Create, "deployments", testAdmissionDeployment("service-a"), nil)
	tests := []struct {
		name        string
		method      string
		contentType string
		body        []byte
		wantStatus  int
	}{
		{name: "method", method: http.MethodGet, contentType: "application/json", body: validBody, wantStatus: http.StatusMethodNotAllowed},
		{name: "content type", method: http.MethodPost, contentType: "text/plain", body: validBody, wantStatus: http.StatusUnsupportedMediaType},
		{name: "malformed content type", method: http.MethodPost, contentType: "application/json; charset", body: validBody, wantStatus: http.StatusUnsupportedMediaType},
		{name: "invalid JSON", method: http.MethodPost, contentType: "application/json", body: []byte("{"), wantStatus: http.StatusBadRequest},
		{name: "trailing JSON", method: http.MethodPost, contentType: "application/json", body: append(validBody, []byte("{}")...), wantStatus: http.StatusBadRequest},
		{name: "oversized body", method: http.MethodPost, contentType: "application/json", body: []byte(strings.Repeat(" ", int(maxAdmissionBodyBytes+1))), wantStatus: http.StatusRequestEntityTooLarge},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			handler := NewHandler(&fakeConfigCache{ready: true}, WorkloadMutator{})
			request := httptest.NewRequest(test.method, WebhookPath, bytes.NewReader(test.body))
			request.Header.Set("Content-Type", test.contentType)
			response := httptest.NewRecorder()

			handler.ServeHTTP(response, request)

			if response.Code != test.wantStatus {
				t.Fatalf("expected HTTP %d, got %d: %s", test.wantStatus, response.Code, response.Body.String())
			}
		})
	}
}

func TestHandlerRejectsNonV1OrMissingRequest(t *testing.T) {
	tests := []admissionv1.AdmissionReview{
		{TypeMeta: metav1.TypeMeta{APIVersion: "admission.k8s.io/v1beta1", Kind: "AdmissionReview"}},
		{TypeMeta: metav1.TypeMeta{APIVersion: "admission.k8s.io/v1", Kind: "AdmissionReview"}},
	}

	for index, review := range tests {
		t.Run(string(rune('a'+index)), func(t *testing.T) {
			body, err := json.Marshal(review)
			if err != nil {
				t.Fatalf("marshal review: %v", err)
			}
			handler := NewHandler(&fakeConfigCache{ready: true}, WorkloadMutator{})
			response := serveAdmission(t, handler, body)
			if response.Code != http.StatusBadRequest {
				t.Fatalf("expected HTTP 400, got %d", response.Code)
			}
		})
	}
}

func readyConfigCache(serviceID string, config models.ComponentGPUConfig) *fakeConfigCache {
	return &fakeConfigCache{
		ready: true,
		values: map[string]models.ComponentGPUConfig{
			serviceID: config,
		},
	}
}

func testAdmissionDeployment(serviceID string) *appsv1.Deployment {
	labels := map[string]string{}
	if serviceID != "" {
		labels[ServiceIDLabel] = serviceID
	}
	return &appsv1.Deployment{
		TypeMeta: metav1.TypeMeta{APIVersion: "apps/v1", Kind: "Deployment"},
		ObjectMeta: metav1.ObjectMeta{
			Name:      "test-deployment",
			Namespace: "default",
			UID:       types.UID("workload-uid"),
			Labels:    labels,
		},
		Spec: appsv1.DeploymentSpec{Template: corev1.PodTemplateSpec{
			Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "main", Image: "example.invalid/app:v1"}}},
		}},
	}
}

func testAdmissionStatefulSet(serviceID string) *appsv1.StatefulSet {
	labels := map[string]string{}
	if serviceID != "" {
		labels[ServiceIDLabel] = serviceID
	}
	return &appsv1.StatefulSet{
		TypeMeta: metav1.TypeMeta{APIVersion: "apps/v1", Kind: "StatefulSet"},
		ObjectMeta: metav1.ObjectMeta{
			Name:      "test-statefulset",
			Namespace: "default",
			UID:       types.UID("workload-uid"),
			Labels:    labels,
		},
		Spec: appsv1.StatefulSetSpec{Template: corev1.PodTemplateSpec{
			Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "main", Image: "example.invalid/app:v1"}}},
		}},
	}
}

func admissionReviewBody(
	t *testing.T,
	operation admissionv1.Operation,
	resource string,
	object any,
	oldObject any,
) []byte {
	t.Helper()
	rawObject, err := json.Marshal(object)
	if err != nil {
		t.Fatalf("marshal object: %v", err)
	}

	request := &admissionv1.AdmissionRequest{
		UID:       types.UID("request-uid"),
		Operation: operation,
		Kind: metav1.GroupVersionKind{
			Group:   "apps",
			Version: "v1",
			Kind:    kindForResource(resource),
		},
		Resource: metav1.GroupVersionResource{
			Group:    "apps",
			Version:  "v1",
			Resource: resource,
		},
		Object: runtime.RawExtension{Raw: rawObject},
	}
	if objectMeta, ok := object.(metav1.Object); ok {
		request.Name = objectMeta.GetName()
		request.Namespace = objectMeta.GetNamespace()
	}
	if oldObject != nil {
		rawOldObject, err := json.Marshal(oldObject)
		if err != nil {
			t.Fatalf("marshal old object: %v", err)
		}
		request.OldObject = runtime.RawExtension{Raw: rawOldObject}
	}

	review := admissionv1.AdmissionReview{
		TypeMeta: metav1.TypeMeta{APIVersion: "admission.k8s.io/v1", Kind: "AdmissionReview"},
		Request:  request,
	}
	body, err := json.Marshal(review)
	if err != nil {
		t.Fatalf("marshal AdmissionReview: %v", err)
	}
	return body
}

func kindForResource(resource string) string {
	switch resource {
	case "deployments":
		return "Deployment"
	case "statefulsets":
		return "StatefulSet"
	case "daemonsets":
		return "DaemonSet"
	default:
		return "Unknown"
	}
}

func mutateAdmissionRequest(
	t *testing.T,
	body []byte,
	mutate func(*admissionv1.AdmissionRequest),
) []byte {
	t.Helper()
	var review admissionv1.AdmissionReview
	if err := json.Unmarshal(body, &review); err != nil {
		t.Fatalf("decode AdmissionReview for mutation: %v", err)
	}
	mutate(review.Request)
	mutated, err := json.Marshal(review)
	if err != nil {
		t.Fatalf("encode mutated AdmissionReview: %v", err)
	}
	return mutated
}

func serveAdmission(t *testing.T, handler http.Handler, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, WebhookPath, bytes.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func decodeAdmissionResponse(t *testing.T, response *httptest.ResponseRecorder) admissionv1.AdmissionReview {
	t.Helper()
	var review admissionv1.AdmissionReview
	if err := json.Unmarshal(response.Body.Bytes(), &review); err != nil {
		t.Fatalf("decode AdmissionReview response: %v; body=%s", err, response.Body.String())
	}
	if review.APIVersion != "admission.k8s.io/v1" || review.Kind != "AdmissionReview" {
		t.Fatalf("unexpected response TypeMeta: %#v", review.TypeMeta)
	}
	if review.Response == nil {
		t.Fatal("response AdmissionReview is missing response")
	}
	return review
}

func assertAdmissionDenied(t *testing.T, response *httptest.ResponseRecorder) {
	t.Helper()
	if response.Code != http.StatusOK {
		t.Fatalf("expected AdmissionReview denial with HTTP 200, got %d", response.Code)
	}
	review := decodeAdmissionResponse(t, response)
	if review.Response.Allowed {
		t.Fatal("expected AdmissionReview request to be denied")
	}
	if review.Response.Patch != nil || review.Response.PatchType != nil {
		t.Fatalf("expected denial before mutation, got patch %s", review.Response.Patch)
	}
}

func decodePatchedTemplate(t *testing.T, review admissionv1.AdmissionReview) corev1.PodTemplateSpec {
	t.Helper()
	var operations []struct {
		Operation string                 `json:"op"`
		Path      string                 `json:"path"`
		Value     corev1.PodTemplateSpec `json:"value"`
	}
	if err := json.Unmarshal(review.Response.Patch, &operations); err != nil {
		t.Fatalf("decode JSON patch: %v", err)
	}
	if len(operations) != 1 || operations[0].Operation != "replace" || operations[0].Path != "/spec/template" {
		t.Fatalf("unexpected JSON patch: %#v", operations)
	}
	return operations[0].Value
}

func assertAllowedPatch(t *testing.T, review admissionv1.AdmissionReview, uid string) {
	t.Helper()
	if review.Response.UID != types.UID(uid) {
		t.Fatalf("expected response UID %q, got %q", uid, review.Response.UID)
	}
	if !review.Response.Allowed {
		t.Fatalf("expected request to be allowed: %#v", review.Response.Result)
	}
	if review.Response.PatchType == nil || *review.Response.PatchType != admissionv1.PatchTypeJSONPatch {
		t.Fatalf("expected JSONPatch response, got %#v", review.Response.PatchType)
	}
	if len(review.Response.Patch) == 0 {
		t.Fatal("expected non-empty patch")
	}
}
