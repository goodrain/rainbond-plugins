package main

import (
	"flag"
	"os"

	"k8s.io/apimachinery/pkg/runtime"
	utilruntime "k8s.io/apimachinery/pkg/util/runtime"
	clientgoscheme "k8s.io/client-go/kubernetes/scheme"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/healthz"
	"sigs.k8s.io/controller-runtime/pkg/log/zap"

	workflowv1alpha1 "github.com/goodrain/rbd-pipeline/operator/api/v1alpha1"
	"github.com/goodrain/rbd-pipeline/operator/controllers"
)

var (
	scheme   = runtime.NewScheme()
	setupLog = ctrl.Log.WithName("setup")
)

func init() {
	utilruntime.Must(clientgoscheme.AddToScheme(scheme))
	utilruntime.Must(workflowv1alpha1.AddToScheme(scheme))
}

func main() {
	var metricsAddr string
	var enableLeaderElection bool
	var probeAddr string
	var executorImage string
	var executorImagePullPolicy string
	var namespace string
	var rainbondAPIURL string
	var rainbondAPIToken string
	var larkAppID string
	var larkAppSecret string
	var larkApprovalCode string
	var larkUserID string

	flag.StringVar(&metricsAddr, "metrics-bind-address", ":8080", "The address the metric endpoint binds to.")
	flag.StringVar(&probeAddr, "health-probe-bind-address", ":8081", "The address the probe endpoint binds to.")
	flag.BoolVar(&enableLeaderElection, "leader-elect", false,
		"Enable leader election for controller manager. "+
			"Enabling this will ensure there is only one active controller manager.")
	flag.StringVar(&executorImage, "executor-image", getEnv("EXECUTOR_IMAGE", "registry.cn-hangzhou.aliyuncs.com/zhangqihang/rbd-pipeline-executor:1.0.0"),
		"Executor image to use for workflow jobs")
	flag.StringVar(&executorImagePullPolicy, "executor-image-pull-policy", getEnv("EXECUTOR_IMAGE_PULL_POLICY", "Always"),
		"Executor image pull policy (Always, IfNotPresent, Never)")
	flag.StringVar(&namespace, "namespace", getEnv("NAMESPACE", "rbd-pipeline"),
		"Namespace where workflows will be executed")
	flag.StringVar(&rainbondAPIURL, "rainbond-api-url", getEnv("RAINBOND_API_URL", "http://rbd-app-ui.rbd-system.svc.cluster.local:7070"),
		"Rainbond API base URL (passed to executor jobs)")
	flag.StringVar(&rainbondAPIToken, "rainbond-api-token", getEnv("RAINBOND_API_TOKEN", ""),
		"Rainbond API token (passed to executor jobs)")
	flag.StringVar(&larkAppID, "lark-app-id", getEnv("LARK_APP_ID", ""),
		"Lark App ID (passed to executor jobs)")
	flag.StringVar(&larkAppSecret, "lark-app-secret", getEnv("LARK_APP_SECRET", ""),
		"Lark App Secret (passed to executor jobs)")
	flag.StringVar(&larkApprovalCode, "lark-approval-code", getEnv("LARK_APPROVAL_CODE", ""),
		"Lark Approval Code (passed to executor jobs)")
	flag.StringVar(&larkUserID, "lark-user-id", getEnv("LARK_USER_ID", ""),
		"Lark User ID (passed to executor jobs)")

	opts := zap.Options{
		Development: true,
	}
	opts.BindFlags(flag.CommandLine)
	flag.Parse()

	ctrl.SetLogger(zap.New(zap.UseFlagOptions(&opts)))

	setupLog.Info("Operator configuration",
		"executor-image", executorImage,
		"executor-image-pull-policy", executorImagePullPolicy,
		"namespace", namespace,
		"rainbond-api-url", rainbondAPIURL,
		"lark-app-id-configured", larkAppID != "",
		"lark-approval-code-configured", larkApprovalCode != "",
		"lark-user-id-configured", larkUserID != "",
	)

	mgr, err := ctrl.NewManager(ctrl.GetConfigOrDie(), ctrl.Options{
		Scheme:                 scheme,
		HealthProbeBindAddress: probeAddr,
		LeaderElection:         enableLeaderElection,
		LeaderElectionID:       "workflow.rainbond.io",
	})
	if err != nil {
		setupLog.Error(err, "unable to start manager")
		os.Exit(1)
	}

	if err = (&controllers.WorkflowReconciler{
		Client:                  mgr.GetClient(),
		Scheme:                  mgr.GetScheme(),
		ExecutorImage:           executorImage,
		ExecutorImagePullPolicy: executorImagePullPolicy,
		Namespace:               namespace,
		RainbondAPIURL:          rainbondAPIURL,
		RainbondAPIToken:        rainbondAPIToken,
		LarkAppID:               larkAppID,
		LarkAppSecret:           larkAppSecret,
		LarkApprovalCode:        larkApprovalCode,
		LarkUserID:              larkUserID,
	}).SetupWithManager(mgr); err != nil {
		setupLog.Error(err, "unable to create controller", "controller", "Workflow")
		os.Exit(1)
	}

	if err := mgr.AddHealthzCheck("healthz", healthz.Ping); err != nil {
		setupLog.Error(err, "unable to set up health check")
		os.Exit(1)
	}
	if err := mgr.AddReadyzCheck("readyz", healthz.Ping); err != nil {
		setupLog.Error(err, "unable to set up ready check")
		os.Exit(1)
	}

	setupLog.Info("starting manager")
	if err := mgr.Start(ctrl.SetupSignalHandler()); err != nil {
		setupLog.Error(err, "problem running manager")
		os.Exit(1)
	}
}

func getEnv(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}
