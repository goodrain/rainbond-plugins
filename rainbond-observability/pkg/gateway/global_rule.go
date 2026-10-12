package gateway

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/sirupsen/logrus"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
)

var apisixGlobalRuleGVR = schema.GroupVersionResource{
	Group:    "apisix.apache.org",
	Version:  "v2",
	Resource: "apisixglobalrules",
}

const HTTPLoggerGlobalRuleManagedLabel = "network-monitor.rainbond.io/http-logger-global-rule"

type GlobalRuleClient interface {
	UpsertHTTPLogger(ctx context.Context, namespace, name string, cfg HTTPLoggerConfig) error
}

type DynamicGlobalRuleClient struct {
	client dynamic.Interface
}

func NewDynamicGlobalRuleClient(client dynamic.Interface) *DynamicGlobalRuleClient {
	return &DynamicGlobalRuleClient{client: client}
}

func (c *DynamicGlobalRuleClient) UpsertHTTPLogger(ctx context.Context, namespace, name string, cfg HTTPLoggerConfig) error {
	if c == nil || c.client == nil {
		return fmt.Errorf("global rule client is required")
	}
	namespace = strings.TrimSpace(namespace)
	name = strings.TrimSpace(name)
	if namespace == "" {
		return fmt.Errorf("global rule namespace is required")
	}
	if name == "" {
		return fmt.Errorf("global rule name is required")
	}

	resource := c.client.Resource(apisixGlobalRuleGVR).Namespace(namespace)
	existing, err := resource.Get(ctx, name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		_, err = resource.Create(ctx, NewHTTPLoggerGlobalRule(namespace, name, cfg), metav1.CreateOptions{})
		if err != nil {
			return fmt.Errorf("create apisix global rule %s/%s: %w", namespace, name, err)
		}
		return nil
	}
	if err != nil {
		return fmt.Errorf("get apisix global rule %s/%s: %w", namespace, name, err)
	}

	updated := existing.DeepCopy()
	changed := ensureHTTPLoggerGlobalRuleMetadata(updated)
	pluginChanged, err := EnsureHTTPLoggerGlobalRulePlugin(updated, cfg)
	if err != nil {
		return fmt.Errorf("build apisix global rule %s/%s: %w", namespace, name, err)
	}
	if !changed && !pluginChanged {
		return nil
	}
	_, err = resource.Update(ctx, updated, metav1.UpdateOptions{})
	if err != nil {
		return fmt.Errorf("update apisix global rule %s/%s: %w", namespace, name, err)
	}
	return nil
}

func NewHTTPLoggerGlobalRule(namespace, name string, cfg HTTPLoggerConfig) *unstructured.Unstructured {
	rule := &unstructured.Unstructured{}
	rule.SetAPIVersion("apisix.apache.org/v2")
	rule.SetKind("ApisixGlobalRule")
	rule.SetNamespace(strings.TrimSpace(namespace))
	rule.SetName(strings.TrimSpace(name))
	ensureHTTPLoggerGlobalRuleMetadata(rule)
	_, _ = EnsureHTTPLoggerGlobalRulePlugin(rule, cfg)
	return rule
}

func EnsureHTTPLoggerGlobalRulePlugin(rule *unstructured.Unstructured, cfg HTTPLoggerConfig) (bool, error) {
	if rule == nil {
		return false, nil
	}
	plugins, ok, err := unstructured.NestedSlice(rule.Object, "spec", "plugins")
	if err != nil {
		return false, err
	}
	updated, changed := ensurePlugin(plugins, cfg.plugin())
	if !ok {
		changed = true
	}
	if !changed {
		return false, nil
	}
	if err := unstructured.SetNestedSlice(rule.Object, updated, "spec", "plugins"); err != nil {
		return false, err
	}
	return true, nil
}

func ensureHTTPLoggerGlobalRuleMetadata(rule *unstructured.Unstructured) bool {
	changed := false
	labels := rule.GetLabels()
	if labels == nil {
		labels = make(map[string]string)
	}
	if labels[HTTPLoggerGlobalRuleManagedLabel] != "true" {
		labels[HTTPLoggerGlobalRuleManagedLabel] = "true"
		changed = true
	}
	rule.SetLabels(labels)
	return changed
}

type HTTPLoggerGlobalRuleJob struct {
	Client    GlobalRuleClient
	Namespace string
	Name      string
	Config    HTTPLoggerConfig
	Interval  time.Duration
	Logger    *logrus.Logger
}

func (j *HTTPLoggerGlobalRuleJob) RunOnce(ctx context.Context) error {
	if j.Client == nil {
		return fmt.Errorf("global rule client is required")
	}
	namespace := strings.TrimSpace(j.Namespace)
	name := strings.TrimSpace(j.Name)
	if namespace == "" {
		return fmt.Errorf("global rule namespace is required")
	}
	if name == "" {
		return fmt.Errorf("global rule name is required")
	}
	if err := j.Client.UpsertHTTPLogger(ctx, namespace, name, j.Config); err != nil {
		return err
	}
	if j.Logger != nil {
		j.Logger.WithFields(logrus.Fields{
			"namespace":     namespace,
			"name":          name,
			"collector_uri": j.Config.URI,
		}).Info("ensured apisix global http-logger rule")
	}
	return nil
}

func (j *HTTPLoggerGlobalRuleJob) Start(ctx context.Context) {
	go func() {
		if err := j.RunOnce(ctx); err != nil && j.Logger != nil {
			j.Logger.WithError(err).Warn("sync apisix global http-logger rule failed")
		}
		ticker := time.NewTicker(j.interval())
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := j.RunOnce(ctx); err != nil && j.Logger != nil {
					j.Logger.WithError(err).Warn("sync apisix global http-logger rule failed")
				}
			}
		}
	}()
}

func (j *HTTPLoggerGlobalRuleJob) interval() time.Duration {
	if j.Interval > 0 {
		return j.Interval
	}
	return time.Minute
}
