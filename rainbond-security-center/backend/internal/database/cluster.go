package database

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/util/retry"
	"sigs.k8s.io/yaml"
)

const bundleAnnotation = "security.rainbond.io/database-bundle"
const prepareContainerName = "security-database-prepare"
const prepareDatabaseScript = `
if [ "$(cat "$CACHE_DIR/.bundle-id" 2>/dev/null || true)" != "$DATABASE_BUNDLE_ID" ] || [ ! -s "$CACHE_DIR/db/trivy.db" ] || [ ! -s "$CACHE_DIR/db/metadata.json" ]; then
  trivy clean --quiet --cache-dir "$CACHE_DIR" --all
  trivy image --quiet --cache-dir "$CACHE_DIR" --insecure --skip-version-check --disable-telemetry --download-db-only --db-repository "$DB_REPOSITORY"
  printf '%s' "$DATABASE_BUNDLE_ID" > "$CACHE_DIR/.bundle-id.new"
  mv "$CACHE_DIR/.bundle-id.new" "$CACHE_DIR/.bundle-id"
fi
`

var managedEnv = []string{"TRIVY_DB_REPOSITORY", "TRIVY_CACHE_DIR", "TRIVY_INSECURE", "TRIVY_SKIP_DB_UPDATE"}
var trivyKeys = []string{"trivy.dbRepository", "trivy.javaDbRepository", "trivy.dbRepositoryInsecure", "trivy.skipJavaDBUpdate", "trivy.offlineScan", "trivy.configFile", "trivy.useBuiltinRegoPolicies"}
var operatorKeys = []string{"policies.bundle.oci.ref", "policies.bundle.insecure"}

type loadedVersion struct {
	Version         string
	VulnerabilityDB Metadata
}
type activationOperationKey struct{}
type activationSnapshot struct {
	FirstInstall     bool          `json:"first_install,omitempty"`
	ServerReplicas   *int32        `json:"server_replicas,omitempty"`
	OperatorReplicas *int32        `json:"operator_replicas,omitempty"`
	OperatorUID      types.UID     `json:"operator_uid,omitempty"`
	OperationID      string        `json:"operation_id"`
	StatefulSetUID   types.UID     `json:"statefulset_uid"`
	OldVersion       loadedVersion `json:"old_version"`

	Initializer        *corev1.Container  `json:"initializer,omitempty"`
	ServerContainer    corev1.Container   `json:"-"`
	HadDatabase        bool               `json:"had_database"`
	TargetID           string             `json:"target_id,omitempty"`
	ServerEnv          []corev1.EnvVar    `json:"server_env"`
	ServerAnnotation   *string            `json:"server_annotation"`
	OperatorAnnotation *string            `json:"operator_annotation"`
	Trivy              map[string]*string `json:"trivy"`
	Operator           map[string]*string `json:"operator"`
}
type KubeActivator struct {
	Client                                         kubernetes.Interface
	Namespace, RegistryHost, ServerURL, JournalDir string
	Verify                                         func(context.Context, *Bundle) error
	ReadVersion                                    func(context.Context) (loadedVersion, error)
	ResolveRegistryHost                            func(context.Context) (string, error)
	PollInterval                                   time.Duration
}

func NewKubeActivator(c kubernetes.Interface, namespace, registryHost, serverURL, journalDir string) *KubeActivator {
	return &KubeActivator{Client: c, Namespace: namespace, RegistryHost: registryHost, ServerURL: serverURL, JournalDir: journalDir, PollInterval: 2 * time.Second}
}
func (a *KubeActivator) Activate(ctx context.Context, b *Bundle) error {
	if e := a.Recover(ctx); e != nil {
		return e
	}
	if a.ResolveRegistryHost != nil {
		host, err := a.ResolveRegistryHost(ctx)
		if err != nil {
			return err
		}
		a.RegistryHost = host
	}
	old, e := a.snapshot(ctx)
	if e != nil {
		return errors.New("扫描服务更新尚未就绪，请确认持久化缓存、服务名称与更新权限")
	}
	if err := a.validateTargets(); err != nil {
		return err
	}
	version, err := a.version(ctx)
	if err != nil || version.Version == "" || version.VulnerabilityDB.Version != 2 || version.VulnerabilityDB.UpdatedAt.IsZero() {
		return errors.New("无法确认当前在用漏洞库，更新未开始，请检查扫描服务")
	}
	old.HadDatabase = true
	old.OldVersion = version
	operationID, _ := ctx.Value(activationOperationKey{}).(string)
	if operationID == "" {
		operationID = randomID()
	}
	if operationID == "" {
		return errors.New("无法创建更新操作记录")
	}
	old.OperationID = operationID
	old.TargetID = b.ID
	raw, e := json.Marshal(old)
	if e != nil {
		return e
	}
	if e = atomicFile(filepath.Join(a.JournalDir, "activation.json"), raw); e != nil {
		return errors.New("无法保存回退配置，更新未开始")
	}
	cacheDir := "/home/scanner/.cache/trivy/managed/slot-a"
	for _, env := range old.ServerEnv {
		if env.Name == "TRIVY_CACHE_DIR" && strings.HasSuffix(env.Value, "/slot-a") {
			cacheDir = "/home/scanner/.cache/trivy/managed/slot-b"
		}
	}
	next, e := a.activationSettings(old, b, cacheDir, prepareDatabaseScript)
	if e != nil {
		_ = a.Commit()
		return e
	}
	if e = a.configure(ctx, next); e == nil {
		if a.Verify != nil {
			e = a.Verify(ctx, b)
		} else {
			e = a.verify(ctx, b, old.StatefulSetUID)
		}
	}
	if e != nil {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		if a.restore(rollbackCtx, old) != nil {
			return errors.New("更新失败，自动恢复尚未完成，请联系平台管理员检查扫描服务")
		}
		if err := a.Commit(); err != nil {
			return errors.New("旧库已恢复，但恢复记录尚未清理，请检查存储")
		}

		return errors.New("更新未通过生效验证，已恢复原扫描配置")
	}
	return nil
}
func (a *KubeActivator) Commit() error {
	err := os.Remove(filepath.Join(a.JournalDir, "activation.json"))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}
func (a *KubeActivator) Recover(ctx context.Context) error {
	raw, e := os.ReadFile(filepath.Join(a.JournalDir, "activation.json"))
	if os.IsNotExist(e) {
		return nil
	}
	if e != nil {
		return e
	}
	var old activationSnapshot
	if e = json.Unmarshal(raw, &old); e != nil {
		return errors.New("未完成更新的回退记录无法读取")
	}
	if data, err := os.ReadFile(filepath.Join(a.JournalDir, "state.json")); err == nil {
		var state State
		if json.Unmarshal(data, &state) == nil && state.Phase == "succeeded" && old.OperationID != "" && state.ActiveOperationID == old.OperationID && state.Active != nil && state.Active.ID == old.TargetID {
			return a.Commit()
		}
	}
	if old.FirstInstall {
		if e = a.stopFirstInstall(ctx, old); e != nil {
			return errors.New("首次启用中断，扫描服务尚未确认停止，请检查安装状态")
		}
		return a.Commit()
	}
	if e = a.restore(ctx, old); e != nil {
		return errors.New("上次更新恢复未完成，请检查扫描服务权限与配置")
	}
	return a.Commit()
}
func (a *KubeActivator) snapshot(ctx context.Context) (activationSnapshot, error) {
	return a.snapshotFor(ctx, 1)
}
func (a *KubeActivator) snapshotFor(ctx context.Context, replicas int32) (activationSnapshot, error) {
	sts, e := a.Client.AppsV1().StatefulSets(a.Namespace).Get(ctx, "trivy-server", metav1.GetOptions{})
	if e != nil {
		return activationSnapshot{}, e
	}
	if sts.UID == "" {
		return activationSnapshot{}, errors.New("扫描服务缺少可确认的资源标识")
	}
	if sts.Spec.Replicas == nil || *sts.Spec.Replicas != replicas {
		return activationSnapshot{}, errors.New("漏洞库更新需要单副本扫描服务")
	}
	if len(sts.Spec.Template.Spec.Containers) == 0 {
		return activationSnapshot{}, errors.New("扫描服务容器不存在")
	}
	dep, e := a.Client.AppsV1().Deployments(a.Namespace).Get(ctx, "trivy-operator", metav1.GetOptions{})
	if e != nil {
		return activationSnapshot{}, e
	}
	tc, e := a.Client.CoreV1().ConfigMaps(a.Namespace).Get(ctx, "trivy-operator-trivy-config", metav1.GetOptions{})
	if e != nil {
		return activationSnapshot{}, e
	}
	oc, e := a.Client.CoreV1().ConfigMaps(a.Namespace).Get(ctx, "trivy-operator", metav1.GetOptions{})
	if e != nil {
		return activationSnapshot{}, e
	}
	container := -1
	for i, c := range sts.Spec.Template.Spec.Containers {
		if c.Name == "trivy-server" {
			container = i
		}
	}
	if container < 0 {
		return activationSnapshot{}, errors.New("扫描服务容器名称不匹配")
	}
	persistent := false
	for _, volume := range sts.Spec.Template.Spec.Volumes {
		if volume.Name == "trivy-cache" && volume.PersistentVolumeClaim != nil && volume.PersistentVolumeClaim.ClaimName != "" {
			persistent = true
		}
	}
	if !persistent {
		return activationSnapshot{}, errors.New("扫描服务需要持久化漏洞库缓存后才能更新")
	}
	mounted := false
	for _, mount := range sts.Spec.Template.Spec.Containers[container].VolumeMounts {
		if mount.Name == "trivy-cache" && mount.MountPath == "/home/scanner/.cache/trivy" && !mount.ReadOnly && mount.SubPath == "" && mount.SubPathExpr == "" {
			mounted = true
		}
	}
	if !mounted {
		return activationSnapshot{}, errors.New("扫描服务的持久化缓存挂载尚未就绪")
	}
	selected := []corev1.EnvVar{}
	for _, v := range sts.Spec.Template.Spec.Containers[container].Env {
		for _, name := range managedEnv {
			if v.Name == name {
				selected = append(selected, v)
			}
		}
	}
	var initializer *corev1.Container
	for _, init := range sts.Spec.Template.Spec.InitContainers {
		if init.Name == prepareContainerName {
			initializer = init.DeepCopy()
		}
	}
	return activationSnapshot{StatefulSetUID: sts.UID, OperatorUID: dep.UID, Initializer: initializer, ServerContainer: *sts.Spec.Template.Spec.Containers[container].DeepCopy(), ServerEnv: selected, ServerAnnotation: getValue(sts.Spec.Template.Annotations, bundleAnnotation), OperatorAnnotation: getValue(dep.Spec.Template.Annotations, bundleAnnotation), Trivy: selectValues(tc.Data, trivyKeys), Operator: selectValues(oc.Data, operatorKeys)}, nil
}
func (a *KubeActivator) configure(ctx context.Context, s activationSnapshot) error {
	for _, cm := range []struct {
		name string
		data map[string]*string
	}{{"trivy-operator-trivy-config", s.Trivy}, {"trivy-operator", s.Operator}} {
		if e := retry.RetryOnConflict(retry.DefaultRetry, func() error {
			obj, e := a.Client.CoreV1().ConfigMaps(a.Namespace).Get(ctx, cm.name, metav1.GetOptions{})
			if e != nil {
				return e
			}
			if obj.Data == nil {
				obj.Data = map[string]string{}
			}
			applyValues(obj.Data, cm.data)
			_, e = a.Client.CoreV1().ConfigMaps(a.Namespace).Update(ctx, obj, metav1.UpdateOptions{})
			return e
		}); e != nil {
			return e
		}
	}
	if e := retry.RetryOnConflict(retry.DefaultRetry, func() error {
		obj, e := a.Client.AppsV1().StatefulSets(a.Namespace).Get(ctx, "trivy-server", metav1.GetOptions{})
		if e != nil {
			return e
		}
		if s.StatefulSetUID != "" && obj.UID != s.StatefulSetUID {
			return errors.New("扫描服务资源标识已变化，停止修改")
		}
		if s.FirstInstall && s.ServerReplicas != nil && *s.ServerReplicas == 1 {
			if obj.Spec.Replicas == nil || *obj.Spec.Replicas != 0 || obj.Status.Replicas != 0 || getValue(obj.Spec.Template.Annotations, bundleAnnotation) != nil {
				return errors.New("首次启用目标已开始运行，停止修改")
			}
			if _, err := a.Client.CoreV1().Pods(a.Namespace).Get(ctx, "trivy-server-0", metav1.GetOptions{}); !apierrors.IsNotFound(err) {
				return errors.New("首次启用前扫描Pod状态已变化")
			}
		}
		if s.ServerReplicas != nil {
			obj.Spec.Replicas = s.ServerReplicas
		}
		for i := range obj.Spec.Template.Spec.Containers {
			c := &obj.Spec.Template.Spec.Containers[i]
			if c.Name != "trivy-server" {
				continue
			}
			env := []corev1.EnvVar{}
			for _, v := range c.Env {
				managed := false
				for _, name := range managedEnv {
					if v.Name == name {
						managed = true
					}
				}
				if !managed {
					env = append(env, v)
				}
			}
			c.Env = append(env, s.ServerEnv...)
		}
		initializers := []corev1.Container{}
		for _, init := range obj.Spec.Template.Spec.InitContainers {
			if init.Name != prepareContainerName {
				initializers = append(initializers, init)
			}
		}
		if s.Initializer != nil {
			initializers = append(initializers, *s.Initializer.DeepCopy())
		}
		obj.Spec.Template.Spec.InitContainers = initializers
		if obj.Spec.Template.Annotations == nil {
			obj.Spec.Template.Annotations = map[string]string{}
		}
		applyValues(obj.Spec.Template.Annotations, map[string]*string{bundleAnnotation: s.ServerAnnotation})
		_, e = a.Client.AppsV1().StatefulSets(a.Namespace).Update(ctx, obj, metav1.UpdateOptions{})
		return e
	}); e != nil {
		return e
	}
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		obj, e := a.Client.AppsV1().Deployments(a.Namespace).Get(ctx, "trivy-operator", metav1.GetOptions{})
		if e != nil {
			return e
		}
		if s.OperatorUID != "" && obj.UID != s.OperatorUID {
			return errors.New("扫描控制器资源已变化，停止修改")
		}
		if s.FirstInstall && s.ServerReplicas != nil && *s.ServerReplicas == 1 && (obj.Spec.Replicas == nil || *obj.Spec.Replicas != 0) {
			return errors.New("首次启用控制器已开始运行，停止修改")
		}
		if s.OperatorReplicas != nil {
			obj.Spec.Replicas = s.OperatorReplicas
		}
		if obj.Spec.Template.Annotations == nil {
			obj.Spec.Template.Annotations = map[string]string{}
		}
		applyValues(obj.Spec.Template.Annotations, map[string]*string{bundleAnnotation: s.OperatorAnnotation})
		_, e = a.Client.AppsV1().Deployments(a.Namespace).Update(ctx, obj, metav1.UpdateOptions{})
		return e
	})
}
func (a *KubeActivator) verify(ctx context.Context, b *Bundle, expected ...types.UID) error {
	var uid types.UID
	if len(expected) > 0 {
		uid = expected[0]
	}
	return a.waitHealthy(ctx, loadedVersion{Version: ScannerVersion, VulnerabilityDB: Metadata{Version: 2, UpdatedAt: b.Artifacts["db"].UpdatedAt}}, uid)
}
func (a *KubeActivator) validateTargets() error {
	endpoint, err := url.Parse(a.ServerURL)
	if err != nil || endpoint.Host == "" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" || (endpoint.Scheme != "http" && endpoint.Scheme != "https") {
		return errors.New("扫描服务地址配置无效")
	}
	registry, err := url.Parse("http://" + a.RegistryHost)
	if err != nil || registry.Host != a.RegistryHost || registry.Hostname() == "" || registry.User != nil || registry.Path != "" || registry.RawQuery != "" || registry.Fragment != "" {
		return errors.New("内部漏洞库地址配置无效")
	}
	return nil
}
func (a *KubeActivator) version(ctx context.Context) (loadedVersion, error) {
	if a.ReadVersion != nil {
		return a.ReadVersion(ctx)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(a.ServerURL, "/")+"/version", nil)
	if err != nil {
		return loadedVersion{}, err
	}
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(req)
	if err != nil {
		return loadedVersion{}, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return loadedVersion{}, errors.New("无法读取扫描器版本")
	}
	var info loadedVersion
	if err = json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&info); err != nil {
		return info, err
	}
	return info, nil
}
func statefulReady(s *appsv1.StatefulSet) bool {
	return s.Spec.Replicas != nil && *s.Spec.Replicas == 1 && s.Status.ObservedGeneration >= s.Generation && s.Status.Replicas == 1 && s.Status.UpdatedReplicas == 1 && s.Status.ReadyReplicas == 1 && s.Status.CurrentRevision != "" && s.Status.CurrentRevision == s.Status.UpdateRevision
}
func deploymentReady(d *appsv1.Deployment) bool {
	return d.Spec.Replicas != nil && d.Status.ObservedGeneration >= d.Generation && d.Status.Replicas == *d.Spec.Replicas && d.Status.UpdatedReplicas == *d.Spec.Replicas && d.Status.ReadyReplicas == *d.Spec.Replicas && d.Status.AvailableReplicas == *d.Spec.Replicas && d.Status.UnavailableReplicas == 0
}
func podOwnedBy(p *corev1.Pod, uid types.UID) bool {
	if p.Name != "trivy-server-0" || p.UID == "" || uid == "" {
		return false
	}
	for _, ref := range p.OwnerReferences {
		if ref.APIVersion == "apps/v1" && ref.Kind == "StatefulSet" && ref.Name == "trivy-server" && ref.UID == uid && ref.Controller != nil && *ref.Controller {
			return true
		}
	}
	return false
}
func podReady(p *corev1.Pod) bool {
	if p.DeletionTimestamp != nil {
		return false
	}
	for _, condition := range p.Status.Conditions {
		if condition.Type == corev1.PodReady && condition.Status == corev1.ConditionTrue {
			return true
		}
	}
	return false
}
func podMatches(p *corev1.Pod, s activationSnapshot) bool {
	if !reflect.DeepEqual(getValue(p.Annotations, bundleAnnotation), s.ServerAnnotation) {
		return false
	}
	for _, container := range p.Spec.Containers {
		if container.Name == "trivy-server" {
			env := map[string]corev1.EnvVar{}
			for _, v := range container.Env {
				for _, key := range managedEnv {
					if v.Name == key {
						env[key] = v
					}
				}
			}
			expected := map[string]corev1.EnvVar{}
			for _, v := range s.ServerEnv {
				expected[v.Name] = v
			}
			if !reflect.DeepEqual(env, expected) {
				return false
			}
			var init *corev1.Container
			for _, v := range p.Spec.InitContainers {
				if v.Name == prepareContainerName {
					init = v.DeepCopy()
				}
			}
			return reflect.DeepEqual(init, s.Initializer)
		}
	}
	return false
}

// restore handles OrderedReady's stuck failed-init rollback without deleting any
// other Pod. UID preconditions protect against name reuse between get and delete.
func (a *KubeActivator) restore(ctx context.Context, old activationSnapshot) error {
	if old.StatefulSetUID == "" || !old.HadDatabase || old.OldVersion.VulnerabilityDB.UpdatedAt.IsZero() {
		return errors.New("旧库恢复记录不完整，无法自动确认恢复")
	}
	sts, err := a.Client.AppsV1().StatefulSets(a.Namespace).Get(ctx, "trivy-server", metav1.GetOptions{})
	if err != nil {
		return err
	}
	if sts.UID != old.StatefulSetUID {
		return errors.New("扫描服务资源已被替换，停止自动恢复")
	}
	restored := rollbackSettings(old)
	if err = a.configure(ctx, restored); err != nil {
		return err
	}
	pod, err := a.Client.CoreV1().Pods(a.Namespace).Get(ctx, "trivy-server-0", metav1.GetOptions{})
	if err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	if err == nil {
		if !podOwnedBy(pod, old.StatefulSetUID) {
			return errors.New("无法确认扫描Pod归属，停止自动恢复")
		}
		if !podMatches(pod, restored) && pod.DeletionTimestamp == nil {
			uid := pod.UID
			if err = a.Client.CoreV1().Pods(a.Namespace).Delete(ctx, "trivy-server-0", metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid}}); err != nil && !apierrors.IsNotFound(err) {
				return err
			}
		}
	}
	return a.waitHealthy(ctx, old.OldVersion, old.StatefulSetUID)
}
func (a *KubeActivator) waitHealthy(ctx context.Context, want loadedVersion, expectedUID types.UID) error {
	interval := a.PollInterval
	if interval <= 0 {
		interval = 2 * time.Second
	}
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		sts, err := a.Client.AppsV1().StatefulSets(a.Namespace).Get(ctx, "trivy-server", metav1.GetOptions{})
		if err == nil && expectedUID != "" && sts.UID != expectedUID {
			return errors.New("扫描服务资源标识已变化")
		}
		if err == nil && statefulReady(sts) {
			deployment, e := a.Client.AppsV1().Deployments(a.Namespace).Get(ctx, "trivy-operator", metav1.GetOptions{})
			if e == nil && deploymentReady(deployment) {
				if expectedUID != "" {
					pod, e := a.Client.CoreV1().Pods(a.Namespace).Get(ctx, "trivy-server-0", metav1.GetOptions{})
					if e != nil || !podOwnedBy(pod, expectedUID) || !podReady(pod) {
						goto wait
					}
				}
				actual, e := a.version(ctx)
				if e == nil && actual.Version == want.Version && actual.VulnerabilityDB.Version == want.VulnerabilityDB.Version && actual.VulnerabilityDB.UpdatedAt.Equal(want.VulnerabilityDB.UpdatedAt) {
					return nil
				}
			}
		}
	wait:
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
	}
}

func getValue(m map[string]string, k string) *string {
	v, ok := m[k]
	if !ok {
		return nil
	}
	return &v
}
func selectValues(m map[string]string, keys []string) map[string]*string {
	out := map[string]*string{}
	for _, k := range keys {
		out[k] = getValue(m, k)
	}
	return out
}
func values(m map[string]string) map[string]*string {
	out := map[string]*string{}
	for k, v := range m {
		value := v
		out[k] = &value
	}
	return out
}
func applyValues(target map[string]string, changes map[string]*string) {
	for k, v := range changes {
		if v == nil {
			delete(target, k)
		} else {
			target[k] = *v
		}
	}
}

// Preserve a previously loaded DB during recovery even when its upstream is
// unavailable or NextUpdate has passed. Explicit online acquisition remains available.
func rollbackSettings(snapshot activationSnapshot) activationSnapshot {
	if !snapshot.HadDatabase {
		return snapshot
	}
	snapshot.Initializer = nil
	env := []corev1.EnvVar{}
	for _, value := range snapshot.ServerEnv {
		if value.Name != "TRIVY_SKIP_DB_UPDATE" {
			env = append(env, value)
		}
	}
	snapshot.ServerEnv = append(env, corev1.EnvVar{Name: "TRIVY_SKIP_DB_UPDATE", Value: "true"})
	return snapshot
}

func (a *KubeActivator) activationSettings(old activationSnapshot, b *Bundle, cacheDir, script string) (activationSnapshot, error) {
	target := a.RegistryHost + "/security/" + b.ID
	settings := map[string]string{}
	for k, v := range old.Trivy {
		if v != nil {
			settings[k] = *v
		}
	}
	var config map[string]interface{}
	if settings["trivy.configFile"] != "" {
		if e := yaml.Unmarshal([]byte(settings["trivy.configFile"]), &config); e != nil {
			return activationSnapshot{}, errors.New("现有扫描器配置无法解析，更新未开始")
		}
	}
	if config == nil {
		config = map[string]interface{}{}
	}
	// Some runtimes discard compressed layers after unpacking. Prefer the
	// original registry when no image-source policy was supplied; keep explicit
	// local-only policies intact. Use the config file, not a baked environment
	// default, so a customer's image.source remains authoritative.
	image, ok := config["image"].(map[string]interface{})
	if !ok && config["image"] != nil {
		return activationSnapshot{}, errors.New("现有镜像读取配置无法解析，更新未开始")
	}
	if image == nil {
		image = map[string]interface{}{}
	}
	if source, present := image["source"]; !present || source == nil {
		image["source"] = []string{"remote", "docker", "containerd", "podman"}
	}
	config["image"] = image
	scan, _ := config["scan"].(map[string]interface{})
	if scan == nil {
		scan = map[string]interface{}{}
	}
	scan["offline"] = true
	scan["skip-version-check"] = true
	scan["disable-telemetry"] = true
	config["scan"] = scan
	conf, e := yaml.Marshal(config)
	if e != nil {
		return activationSnapshot{}, e
	}
	initializer := &corev1.Container{Name: prepareContainerName, Image: old.ServerContainer.Image, ImagePullPolicy: old.ServerContainer.ImagePullPolicy,
		Command: []string{"/bin/sh", "-ec"}, Args: []string{script}, VolumeMounts: old.ServerContainer.VolumeMounts,
		SecurityContext: old.ServerContainer.SecurityContext, Resources: old.ServerContainer.Resources,
		Env: []corev1.EnvVar{{Name: "CACHE_DIR", Value: cacheDir}, {Name: "DATABASE_BUNDLE_ID", Value: b.ID}, {Name: "DB_REPOSITORY", Value: target + "/db:2"}, {Name: "NO_PROXY", Value: "*"}}}
	next := activationSnapshot{
		StatefulSetUID: old.StatefulSetUID,
		OperatorUID:    old.OperatorUID,
		Initializer:    initializer,
		ServerEnv: []corev1.EnvVar{
			{Name: "TRIVY_SKIP_DB_UPDATE", Value: "true"},
			{Name: "TRIVY_DB_REPOSITORY", Value: target + "/db:2"},
			{Name: "TRIVY_CACHE_DIR", Value: cacheDir},
			{Name: "TRIVY_INSECURE", Value: "true"},
		},
		Trivy: values(map[string]string{
			"trivy.dbRepository":           target + "/db:2",
			"trivy.javaDbRepository":       target + "/java-db:1",
			"trivy.dbRepositoryInsecure":   "true",
			"trivy.skipJavaDBUpdate":       "false",
			"trivy.offlineScan":            "true",
			"trivy.configFile":             string(conf),
			"trivy.useBuiltinRegoPolicies": "true",
		}),
		Operator: values(map[string]string{
			"policies.bundle.oci.ref":  target + "/checks:2",
			"policies.bundle.insecure": "true",
		}),
		ServerAnnotation:   &b.ID,
		OperatorAnnotation: &b.ID,
	}
	return next, nil
}
