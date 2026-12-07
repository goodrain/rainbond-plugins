package database

import (
	"context"
	"encoding/json"
	"errors"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/util/retry"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const bootstrapCacheDir = "/home/scanner/.cache/trivy/bootstrap"

// Never clean or replace an existing first library. A completed same-bundle
// receipt permits read/validation-only reuse after a restart or interrupted API.
const firstInstallDatabaseScript = `set -eu
validate() {
  empty="$(mktemp -d /tmp/first-install-check.XXXXXX)"
  trivy rootfs --quiet --cache-dir "$1" --offline-scan --skip-db-update --skip-java-db-update --skip-check-update --skip-version-check --disable-telemetry --scanners vuln --format json "$empty" >/dev/null
  rmdir "$empty"
}
if [ -e "$CACHE_DIR" ] || [ -L "$CACHE_DIR" ]; then
  if [ -L "$CACHE_DIR" ] || [ "$(cat "$CACHE_DIR/.first-install-bundle" 2>/dev/null || true)" != "$DATABASE_BUNDLE_ID" ] || [ ! -s "$CACHE_DIR/db/trivy.db" ] || [ ! -s "$CACHE_DIR/db/metadata.json" ]; then
    echo 'First library already exists without a matching receipt; refusing to overwrite.' >&2
    exit 1
  fi
  validate "$CACHE_DIR"
  exit 0
fi
parent="$(dirname "$CACHE_DIR")"
stage="$(mktemp -d "$parent/.first-install.XXXXXX")"
cleanup() { if [ -n "$stage" ]; then rm -rf "$stage"; fi; }
trap cleanup EXIT INT TERM
trivy image --quiet --cache-dir "$stage" --insecure --skip-version-check --disable-telemetry --download-db-only --db-repository "$DB_REPOSITORY"
validate "$stage"
printf '%s\n' "$DATABASE_BUNDLE_ID" > "$stage/.first-install-bundle"
if [ -e "$CACHE_DIR" ] || [ -L "$CACHE_DIR" ]; then
  echo 'First library appeared during initialization; refusing to overwrite.' >&2
  exit 1
fi
mv -Tn "$stage" "$CACHE_DIR"
if [ -d "$stage" ]; then
  echo 'First library already exists; refusing to replace it.' >&2
  exit 1
fi
stage=''
`

func (a *KubeActivator) CanInitialize(ctx context.Context) error {
	if _, err := os.Stat(filepath.Join(a.JournalDir, "activation.json")); !os.IsNotExist(err) {
		return errors.New("存在尚未核对的启用记录")
	}
	_, err := a.coldSnapshot(ctx)
	return err
}
func (a *KubeActivator) coldSnapshot(ctx context.Context) (activationSnapshot, error) {
	s, err := a.snapshotFor(ctx, 0)
	if err != nil {
		return s, err
	}
	sts, err := a.Client.AppsV1().StatefulSets(a.Namespace).Get(ctx, "trivy-server", metav1.GetOptions{})
	if err != nil {
		return s, err
	}
	dep, err := a.Client.AppsV1().Deployments(a.Namespace).Get(ctx, "trivy-operator", metav1.GetOptions{})
	if err != nil {
		return s, err
	}
	if sts.UID != s.StatefulSetUID || sts.Spec.Replicas == nil || *sts.Spec.Replicas != 0 || sts.Status.Replicas != 0 || dep.UID == "" || dep.UID != s.OperatorUID || dep.Spec.Replicas == nil || *dep.Spec.Replicas != 0 || dep.Status.Replicas != 0 || s.Initializer != nil || s.ServerAnnotation != nil || s.OperatorAnnotation != nil {
		return s, errors.New("首次启用需要尚未运行的扫描服务和控制器")
	}
	if sts.Spec.Ordinals != nil && sts.Spec.Ordinals.Start != 0 {
		return s, errors.New("首次启用仅支持固定序号零")
	}
	for _, v := range s.ServerEnv {
		if v.Name == "TRIVY_CACHE_DIR" && (v.ValueFrom != nil || (v.Value != "" && v.Value != bootstrapCacheDir && v.Value != "/home/scanner/.cache/trivy")) {
			return s, errors.New("现有缓存路径不能用于首次启用")
		}
		if v.Name == "TRIVY_DB_REPOSITORY" && (v.ValueFrom != nil || strings.Contains(v.Value, "/security/")) {
			return s, errors.New("现有库引用不能用于首次启用")
		}
	}
	claim := false
	for _, v := range sts.Spec.Template.Spec.Volumes {
		if v.Name == "trivy-cache" && v.PersistentVolumeClaim != nil && v.PersistentVolumeClaim.ClaimName == "trivy-cache-trivy-server-0" && !v.PersistentVolumeClaim.ReadOnly {
			claim = true
		}
	}
	vct := false
	for _, v := range sts.Spec.VolumeClaimTemplates {
		if v.Name == "trivy-cache" {
			vct = true
		}
	}
	if !claim || !vct {
		return s, errors.New("首次启用需要目标缓存的固定持久卷声明")
	}
	if _, err = a.Client.CoreV1().Pods(a.Namespace).Get(ctx, "trivy-server-0", metav1.GetOptions{}); !apierrors.IsNotFound(err) {
		return s, errors.New("首次启用前扫描Pod必须已完全停止且可确认不存在")
	}
	s.FirstInstall = true
	return s, nil
}
func (a *KubeActivator) Initialize(ctx context.Context, b *Bundle) error {
	// An uncommitted journal must first be reconciled by startup recovery.
	if err := a.CanInitialize(ctx); err != nil {
		return err
	}
	raw, err := os.ReadFile(filepath.Join(a.JournalDir, "state.json"))
	if err != nil {
		return errors.New("首次启用缺少持久化状态")
	}
	var state State
	if json.Unmarshal(raw, &state) != nil || state.Active != nil || state.Previous != nil || state.Pending == nil || state.Pending.ID != b.ID || state.OperationID == "" || state.Phase != "initializing" {
		return errors.New("已有在用或历史漏洞库，不能执行首次启用")
	}
	if a.ResolveRegistryHost != nil {
		host, err := a.ResolveRegistryHost(ctx)
		if err != nil {
			return err
		}
		a.RegistryHost = host
	}
	if err = a.validateTargets(); err != nil {
		return err
	}
	old, err := a.coldSnapshot(ctx)
	if err != nil {
		return err
	}
	next, err := a.activationSettings(old, b, bootstrapCacheDir, firstInstallDatabaseScript)
	if err != nil {
		return err
	}
	zero, one := int32(0), int32(1)
	old.FirstInstall = true
	old.OperationID = state.OperationID
	old.TargetID = b.ID
	old.ServerReplicas = &zero
	old.OperatorReplicas = &zero
	next.FirstInstall = true
	next.ServerReplicas = &one
	next.OperatorReplicas = &zero
	raw, err = json.Marshal(old)
	if err != nil {
		return err
	}
	if err = atomicFile(filepath.Join(a.JournalDir, "activation.json"), raw); err != nil {
		return errors.New("首次启用记录保存失败，未开始初始化")
	}
	if err = a.configure(ctx, next); err == nil {
		// The operator stays stopped until the actual Server library is verified.
		err = a.verify(ctx, b, old.StatefulSetUID)
		if err == nil {
			err = retry.RetryOnConflict(retry.DefaultRetry, func() error {
				dep, e := a.Client.AppsV1().Deployments(a.Namespace).Get(ctx, "trivy-operator", metav1.GetOptions{})
				if e != nil {
					return e
				}
				if dep.UID != old.OperatorUID || dep.Spec.Replicas == nil || *dep.Spec.Replicas != 0 {
					return errors.New("扫描控制器状态发生变化")
				}
				dep.Spec.Replicas = &one
				_, e = a.Client.AppsV1().Deployments(a.Namespace).Update(ctx, dep, metav1.UpdateOptions{})
				return e
			})
			if err == nil {
				err = a.verify(ctx, b, old.StatefulSetUID)
			}
		}
	}
	if err != nil {
		stopCtx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		if e := a.stopFirstInstall(stopCtx, old); e != nil {
			return errors.New("首次启用失败，尚未确认扫描服务停止；保留数据和恢复记录，请检查安装状态")
		}
		if e := a.Commit(); e != nil {
			return errors.New("首次启用失败，服务已停止但记录未清理；数据保留")
		}
		return errors.New("首次启用未完成，扫描服务已停止，数据保留；可重试同一更新包，没有旧库可回退")
	}
	return nil
}

// Stop first, restore the baseline only after the owned Pod has disappeared.
// No cache directory is deleted, and no previous healthy version is invented.
func (a *KubeActivator) stopFirstInstall(ctx context.Context, old activationSnapshot) error {
	if !old.FirstInstall || old.StatefulSetUID == "" || old.OperatorUID == "" {
		return errors.New("首次启用停止记录不完整")
	}
	for {
		sts, err := a.Client.AppsV1().StatefulSets(a.Namespace).Get(ctx, "trivy-server", metav1.GetOptions{})
		if err != nil {
			return err
		}
		dep, err := a.Client.AppsV1().Deployments(a.Namespace).Get(ctx, "trivy-operator", metav1.GetOptions{})
		if err != nil {
			return err
		}
		if sts.UID != old.StatefulSetUID || dep.UID != old.OperatorUID {
			return errors.New("首次启用资源已被替换")
		}
		// Do not adopt or stop somebody else's reused Pod name.
		pod, podErr := a.Client.CoreV1().Pods(a.Namespace).Get(ctx, "trivy-server-0", metav1.GetOptions{})
		if podErr != nil && !apierrors.IsNotFound(podErr) {
			return podErr
		}
		if podErr == nil && !podOwnedBy(pod, old.StatefulSetUID) {
			return errors.New("无法确认首次扫描Pod归属")
		}
		zero := int32(0)
		if dep.Spec.Replicas == nil || *dep.Spec.Replicas != 0 {
			dep.Spec.Replicas = &zero
			if _, err = a.Client.AppsV1().Deployments(a.Namespace).Update(ctx, dep, metav1.UpdateOptions{}); err != nil {
				return err
			}
			continue
		}
		if sts.Spec.Replicas == nil || *sts.Spec.Replicas != 0 {
			sts.Spec.Replicas = &zero
			if _, err = a.Client.AppsV1().StatefulSets(a.Namespace).Update(ctx, sts, metav1.UpdateOptions{}); err != nil {
				return err
			}
			continue
		}
		if apierrors.IsNotFound(podErr) && sts.Status.Replicas == 0 && dep.Status.Replicas == 0 && dep.Status.ObservedGeneration >= dep.Generation {
			return a.configure(ctx, old)
		}
		delay := a.PollInterval
		if delay <= 0 {
			delay = 2 * time.Second
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
	}
}
