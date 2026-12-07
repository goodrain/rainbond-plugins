package database

import (
	"context"
	"errors"
	"net/url"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

const InstallationConfigMap = "security-center-installation"

type Installation struct{ EnterpriseID, ConsoleURL, RegistryHost, TrivyNamespace, ServerURL, DownloadURL string }

// This ConfigMap is installation data, never an application-template default.
// Only trusted cluster/install administrators can supply identity or addresses.
func LoadInstallation(ctx context.Context, client kubernetes.Interface, namespace string, getenv func(string) string) (Installation, error) {
	// Optional overrides must not require extra ConfigMap privileges. Missing or
	// forbidden means no override; trusted env/defaults and licensing still apply.
	data := map[string]string{}
	cm, err := client.CoreV1().ConfigMaps(namespace).Get(ctx, InstallationConfigMap, metav1.GetOptions{})
	if err == nil {
		data = cm.Data
	} else if !apierrors.IsNotFound(err) && !apierrors.IsForbidden(err) {
		return Installation{}, errors.New("无法读取漏洞库安装配置")
	}
	value := func(key, def string) string {
		if v := strings.TrimSpace(getenv(key)); v != "" {
			return v
		}
		if v := strings.TrimSpace(data[key]); v != "" {
			return v
		}
		return def
	}
	scannerNamespace := value("TRIVY_NAMESPACE", namespace)
	return Installation{
		EnterpriseID:   value("ENTERPRISE_ID", ""),
		ConsoleURL:     value("RAINBOND_CONSOLE_URL", "http://rbd-app-ui.rbd-system.svc.cluster.local:7070"),
		RegistryHost:   value("DATABASE_REGISTRY_HOST", ""),
		TrivyNamespace: scannerNamespace,
		ServerURL:      value("TRIVY_SERVER_URL", "http://trivy-service."+scannerNamespace+":4954"),
		DownloadURL:    value("DATABASE_PACKAGE_DOWNLOAD_URL", ""),
	}, nil
}
func BackendRegistryHost(address string) (string, error) {
	if !strings.Contains(address, "://") {
		address = "http://" + address
	}
	parsed, err := url.Parse(address)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || (parsed.Path != "" && parsed.Path != "/") || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", errors.New("本插件后端服务地址无效")
	}
	return parsed.Host, nil
}
