package watcher

import (
	"context"
	"time"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	"github.com/sirupsen/logrus"
	apiextensionsv1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
	apiextensionsclient "k8s.io/apiextensions-apiserver/pkg/client/clientset/clientset"
	externalversions "k8s.io/apiextensions-apiserver/pkg/client/informers/externalversions"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/tools/cache"
)

type provisioner interface {
	EnsureKubeVirt(context.Context) error
	EnsureCDI(context.Context) error
}

type waitFunc func(context.Context, time.Duration) error

const (
	defaultInitialEnsureDelay = 5 * time.Second
	defaultRetryDelay         = 5 * time.Second
)

// CRDWatcher reacts to target CRD creation and bootstraps dependent CRs.
type CRDWatcher struct {
	crdClient    apiextensionsclient.Interface
	provisioner  provisioner
	logger       *logrus.Logger
	initialDelay time.Duration
	retryDelay   time.Duration
	wait         waitFunc
}

// NewCRDWatcher creates a new CRD watcher.
func NewCRDWatcher(crdClient apiextensionsclient.Interface, provisioner provisioner, logger *logrus.Logger) *CRDWatcher {
	if logger == nil {
		logger = logrus.New()
	}
	return &CRDWatcher{
		crdClient:    crdClient,
		provisioner:  provisioner,
		logger:       logger,
		initialDelay: defaultInitialEnsureDelay,
		retryDelay:   defaultRetryDelay,
		wait:         waitForContext,
	}
}

// Run starts the CRD informer loop until the context is canceled.
func (w *CRDWatcher) Run(ctx context.Context) error {
	if w == nil || w.crdClient == nil || w.provisioner == nil {
		<-ctx.Done()
		return ctx.Err()
	}

	factory := externalversions.NewSharedInformerFactory(w.crdClient, time.Minute)
	informer := factory.Apiextensions().V1().CustomResourceDefinitions().Informer()
	_, err := informer.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc: func(obj any) {
			go w.handleObject(ctx, obj)
		},
		UpdateFunc: func(_, newObj any) {
			go w.handleObject(ctx, newObj)
		},
	})
	if err != nil {
		return err
	}

	factory.Start(ctx.Done())
	if !cache.WaitForCacheSync(ctx.Done(), informer.HasSynced) {
		return context.Cause(ctx)
	}

	if err := w.reconcileKnownTargets(ctx); err != nil {
		return err
	}

	<-ctx.Done()
	return ctx.Err()
}

// HandleCRD dispatches provisioning based on the CRD name.
func (w *CRDWatcher) HandleCRD(ctx context.Context, crdName string) error {
	var ensure func(context.Context) error
	switch crdName {
	case config.KubeVirtCRDName:
		ensure = w.provisioner.EnsureKubeVirt
	case config.CDICRDName:
		ensure = w.provisioner.EnsureCDI
	default:
		return nil
	}

	if err := w.wait(ctx, w.initialDelay); err != nil {
		return err
	}

	err := ensure(ctx)
	for isRetryableProvisionError(err) {
		w.logger.WithError(err).WithField("crd", crdName).Info("Dependent resource endpoint not ready yet, retrying")
		if waitErr := w.wait(ctx, w.retryDelay); waitErr != nil {
			return waitErr
		}
		err = ensure(ctx)
	}
	return err
}

func (w *CRDWatcher) handleObject(ctx context.Context, obj any) {
	crd, ok := obj.(*apiextensionsv1.CustomResourceDefinition)
	if !ok || crd == nil {
		return
	}
	if err := w.HandleCRD(ctx, crd.Name); err != nil {
		w.logger.WithError(err).WithField("crd", crd.Name).Warn("Failed to ensure dependent custom resource")
	}
}

func (w *CRDWatcher) reconcileKnownTargets(ctx context.Context) error {
	for _, crdName := range []string{config.KubeVirtCRDName, config.CDICRDName} {
		if _, err := w.crdClient.ApiextensionsV1().CustomResourceDefinitions().Get(ctx, crdName, metav1.GetOptions{}); err == nil {
			if err := w.HandleCRD(ctx, crdName); err != nil {
				return err
			}
		}
	}
	return nil
}

func isRetryableProvisionError(err error) bool {
	return apierrors.IsNotFound(err)
}

func waitForContext(ctx context.Context, delay time.Duration) error {
	if delay <= 0 {
		return nil
	}

	timer := time.NewTimer(delay)
	defer timer.Stop()

	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
