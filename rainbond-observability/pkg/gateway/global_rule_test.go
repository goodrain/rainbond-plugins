package gateway

import (
	"context"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/dynamic/fake"
)

func TestHTTPLoggerGlobalRuleJobCreatesRuleWithClusterIPCollector(t *testing.T) {
	dynamicClient := fake.NewSimpleDynamicClient(runtime.NewScheme())
	client := NewDynamicGlobalRuleClient(dynamicClient)
	job := &HTTPLoggerGlobalRuleJob{
		Client:    client,
		Namespace: "rbd-plugins",
		Name:      "rainbond-gateway-monitoring",
		Config: HTTPLoggerConfig{
			URI:             "http://10.43.90.37:8080/api/v1/collector/apisix/logs",
			Timeout:         3,
			SSLVerify:       false,
			BatchMaxSize:    100,
			InactiveTimeout: 2,
			BufferDuration:  10,
			LogFormat:       DefaultHTTPLoggerLogFormat(),
		},
	}

	if err := job.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() unexpected error: %v", err)
	}

	rule, err := dynamicClient.Resource(apisixGlobalRuleGVR).Namespace("rbd-plugins").Get(context.Background(), "rainbond-gateway-monitoring", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get global rule: %v", err)
	}
	plugins, ok, err := unstructured.NestedSlice(rule.Object, "spec", "plugins")
	if err != nil || !ok {
		t.Fatalf("read spec.plugins: ok=%v err=%v", ok, err)
	}
	if len(plugins) != 1 {
		t.Fatalf("plugins length = %d; want 1", len(plugins))
	}
	logger := plugins[0].(map[string]interface{})
	if logger["name"] != HTTPLoggerPluginName {
		t.Fatalf("plugin name = %v; want %s", logger["name"], HTTPLoggerPluginName)
	}
	config := logger["config"].(map[string]interface{})
	if config["uri"] != "http://10.43.90.37:8080/api/v1/collector/apisix/logs" {
		t.Fatalf("collector uri = %v", config["uri"])
	}
	if config["batch_max_size"] != int64(100) {
		t.Fatalf("batch_max_size = %v; want 100", config["batch_max_size"])
	}
}

func TestHTTPLoggerGlobalRuleJobUpdatesExistingHTTPLoggerOnly(t *testing.T) {
	existing := &unstructured.Unstructured{Object: map[string]interface{}{
		"apiVersion": "apisix.apache.org/v2",
		"kind":       "ApisixGlobalRule",
		"metadata": map[string]interface{}{
			"name":      "rainbond-gateway-monitoring",
			"namespace": "rbd-plugins",
		},
		"spec": map[string]interface{}{
			"plugins": []interface{}{
				map[string]interface{}{
					"name":   "limit-count",
					"enable": true,
					"config": map[string]interface{}{"count": int64(10)},
				},
				map[string]interface{}{
					"name":   HTTPLoggerPluginName,
					"enable": false,
					"config": map[string]interface{}{"uri": "http://old"},
				},
			},
		},
	}}
	dynamicClient := fake.NewSimpleDynamicClient(runtime.NewScheme(), existing)
	client := NewDynamicGlobalRuleClient(dynamicClient)
	job := &HTTPLoggerGlobalRuleJob{
		Client:    client,
		Namespace: "rbd-plugins",
		Name:      "rainbond-gateway-monitoring",
		Config: HTTPLoggerConfig{
			URI:       "http://10.43.90.37:8080/api/v1/collector/apisix/logs",
			Timeout:   3,
			SSLVerify: false,
		},
	}

	if err := job.RunOnce(context.Background()); err != nil {
		t.Fatalf("RunOnce() unexpected error: %v", err)
	}

	rule, err := dynamicClient.Resource(apisixGlobalRuleGVR).Namespace("rbd-plugins").Get(context.Background(), "rainbond-gateway-monitoring", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get global rule: %v", err)
	}
	plugins, _, err := unstructured.NestedSlice(rule.Object, "spec", "plugins")
	if err != nil {
		t.Fatalf("read spec.plugins: %v", err)
	}
	if len(plugins) != 2 {
		t.Fatalf("plugins length = %d; want 2", len(plugins))
	}
	if plugins[0].(map[string]interface{})["name"] != "limit-count" {
		t.Fatalf("first plugin was not preserved: %#v", plugins[0])
	}
	logger := plugins[1].(map[string]interface{})
	config := logger["config"].(map[string]interface{})
	if logger["enable"] != true {
		t.Fatalf("http-logger enable = %v; want true", logger["enable"])
	}
	if config["uri"] != "http://10.43.90.37:8080/api/v1/collector/apisix/logs" {
		t.Fatalf("collector uri = %v", config["uri"])
	}
}

func TestHTTPLoggerGlobalRuleJobRequiresNameAndNamespace(t *testing.T) {
	job := &HTTPLoggerGlobalRuleJob{Client: NewDynamicGlobalRuleClient(fake.NewSimpleDynamicClient(runtime.NewScheme()))}

	if err := job.RunOnce(context.Background()); err == nil {
		t.Fatal("RunOnce() error = nil; want required name/namespace error")
	}
}

func TestHTTPLoggerGlobalRuleJobDefaultInterval(t *testing.T) {
	job := &HTTPLoggerGlobalRuleJob{}
	if got := job.interval(); got != time.Minute {
		t.Fatalf("interval() = %s; want %s", got, time.Minute)
	}
}
