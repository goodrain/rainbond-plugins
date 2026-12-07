package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/access"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/business"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/coretransport"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/httpapi"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/kube"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/logpolicy"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/objectstore"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/platformcli"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
)

type Config struct {
	Mode           string
	Addr           string
	Region         string
	StateFile      string
	GatewayKeyFile string
	ScanOnly       bool
}

type Runtime struct {
	handler      http.Handler
	queue        *cleanup.Queue
	installation *installationMonitor
}

func (r *Runtime) ServeHTTP(w http.ResponseWriter, request *http.Request) {
	r.handler.ServeHTTP(w, request)
}
func (r *Runtime) Run(ctx context.Context) {
	if r.installation != nil {
		go r.installation.run(ctx)
	}
	r.queue.Run(ctx)
}

func loopbackHost(host string) bool {
	h, _, err := net.SplitHostPort(host)
	if err != nil {
		h = host
	}
	ip := net.ParseIP(h)
	return h == "localhost" || (ip != nil && ip.IsLoopback())
}

// New composes the existing cleanup adapters without starting another listener.
func New(cfg Config) (*Runtime, error) {
	if cfg.Mode == "" {
		cfg.Mode = "live"
	}
	localMode := cfg.Mode == "fixture" || cfg.Mode == "local-readonly" || cfg.Mode == "platform-readonly"
	if (cfg.Mode == "local-readonly" || cfg.Mode == "platform-readonly") && (!loopbackHost(cfg.Addr) || !cfg.ScanOnly) {
		return nil, errors.New("local-readonly requires a loopback listener and scan-only mode")
	}
	var provider cleanup.Provider
	var key []byte
	var err error
	switch cfg.Mode {
	case "platform-readonly":
		provider, err = platformcli.New(os.Getenv("CLEANUP_SOURCE_ENTERPRISE_ID"), cfg.Region)
		if err != nil {
			return nil, errors.New("authorized platform read client is not configured")
		}
		log.Print("real platform read-only provider enabled; no cleanup mutations are allowed")
	case "fixture":
		if !loopbackHost(cfg.Addr) {
			return nil, errors.New("fixture mode requires a loopback listener")
		}
		provider = cleanup.NewFixtureProvider()
		log.Print("development fixture provider enabled; no cluster operations will run")
	case "live", "local-readonly":
		autoBootstrap := cfg.Mode == "live" && os.Getenv("CLEANUP_AUTO_BOOTSTRAP") == "true"
		if cfg.Mode == "live" && cfg.GatewayKeyFile == "" && !autoBootstrap {
			return nil, errors.New("live mode requires a trusted gateway key file")
		}
		if cfg.Mode == "live" && !autoBootstrap {
			key, err = os.ReadFile(cfg.GatewayKeyFile)
			if err != nil {
				return nil, errors.New("cannot read gateway key file")
			}
			key = []byte(strings.TrimSpace(string(key)))
			if len(key) < 32 {
				return nil, errors.New("gateway key must contain at least 32 bytes")
			}
		}
		if cfg.Mode == "local-readonly" {
			provider, err = kube.NewExternalReadOnly(cfg.Region, os.Getenv("CLEANUP_KUBE_URL"), os.Getenv("CLEANUP_KUBE_CA_FILE"), os.Getenv("CLEANUP_KUBE_TOKEN_FILE"))
		} else {
			provider, err = kube.NewInCluster(cfg.Region)
		}
		if err != nil {
			return nil, err
		}
		if autoBootstrap {
			namespace, readErr := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/namespace")
			if readErr != nil {
				return nil, errors.New("cannot resolve plugin namespace")
			}
			ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
			var legacy [][]byte
			if cfg.GatewayKeyFile != "" {
				existing, readErr := os.ReadFile(cfg.GatewayKeyFile)
				if readErr == nil {
					legacy = append(legacy, existing)
				} else if !os.IsNotExist(readErr) {
					cancel()
					return nil, errors.New("cannot read existing gateway key for migration")
				}
			}
			key, err = provider.(*kube.Provider).EnsureGateway(ctx, strings.TrimSpace(string(namespace)), os.Getenv("CLEANUP_SOURCE_ENTERPRISE_ID"), legacy...)
			cancel()
			if err != nil {
				return nil, errors.New("plugin authentication initialization unavailable; check installation scope and bootstrap permissions")
			}
		}
		provider.(*kube.Provider).NodeReportDir = os.Getenv("CLEANUP_NODE_REPORT_DIR")
		provider.(*kube.Provider).NodeSystemNamespace = os.Getenv("CLEANUP_SYSTEM_NAMESPACE")
		if endpoint := os.Getenv("CLEANUP_LOKI_URL"); endpoint != "" {
			cfg := logpolicy.Config{ReadOnly: cfg.ScanOnly || os.Getenv("CLEANUP_LOKI_READ_ONLY") == "true", URL: endpoint, Namespace: os.Getenv("CLEANUP_LOKI_NAMESPACE"), ConfigMap: os.Getenv("CLEANUP_LOKI_RUNTIME_CONFIGMAP"), DataKey: os.Getenv("CLEANUP_LOKI_RUNTIME_KEY"), AllowHTTP: os.Getenv("CLEANUP_LOKI_ALLOW_HTTP") == "true"}
			if err = provider.(*kube.Provider).ConfigureLogs(cfg); err != nil {
				return nil, errors.New("invalid Loki policy adapter configuration")
			}
		}
		if endpoint := os.Getenv("CLEANUP_CONSOLE_URL"); endpoint != "" {
			cfg := business.Config{ObservationFile: cfg.StateFile + ".observations.json", EnableRetirement: !cfg.ScanOnly && os.Getenv("CLEANUP_RECORD_RETIREMENT") == "true", URL: endpoint, Enterprise: os.Getenv("CLEANUP_SOURCE_ENTERPRISE_ID"), Region: cfg.Region, KeyFile: cfg.GatewayKeyFile, Key: key, AllowHTTP: os.Getenv("CLEANUP_CONSOLE_ALLOW_HTTP") == "true"}
			if err = provider.(*kube.Provider).ConfigureBusiness(cfg); err != nil {
				return nil, errors.New("invalid business inventory configuration")
			}
		}
		coordination, coordinationEnabled, coordinationErr := coordinationConnection(cfg.Region, key, cfg.Mode == "live")
		if coordinationErr != nil {
			return nil, errors.New("invalid coordination connection configuration")
		}
		if endpoint := os.Getenv("CLEANUP_REGISTRY_URL"); endpoint != "" {
			receiptDir := ""
			if filepath.IsAbs(cfg.StateFile) {
				receiptDir = filepath.Dir(cfg.StateFile)
			}
			registryConfig := registry.Config{StorageRoot: os.Getenv("CLEANUP_REGISTRY_STORAGE_ROOT"), AcceptanceReceiptDir: receiptDir, URL: endpoint, UsernameFile: os.Getenv("CLEANUP_REGISTRY_USERNAME_FILE"), PasswordFile: os.Getenv("CLEANUP_REGISTRY_PASSWORD_FILE"), AllowHTTP: os.Getenv("CLEANUP_REGISTRY_ALLOW_HTTP") == "true"}
			registryURL, registryParseErr := url.Parse(endpoint)
			if registryParseErr != nil || registryURL.Host == "" {
				return nil, errors.New("invalid registry endpoint")
			}
			aliases := map[string]string{}
			for _, alias := range strings.Split(os.Getenv("CLEANUP_REGISTRY_ALIASES"), ",") {
				alias = strings.TrimSpace(alias)
				if alias == "" {
					continue
				}
				parsed, parseErr := url.Parse("http://" + alias)
				if parseErr != nil || parsed.Host != alias || parsed.Path != "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
					return nil, errors.New("invalid registry display alias")
				}
				aliases[alias] = registryURL.Host
			}
			provider.(*kube.Provider).RegistryAliases = aliases
			if err = provider.(*kube.Provider).ConfigureRegistry(registryConfig); err != nil {
				return nil, errors.New("invalid registry inventory configuration")
			}
			if coordinationEnabled && !cfg.ScanOnly && os.Getenv("CLEANUP_COORDINATION_STORAGE_ID") != "" && os.Getenv("CLEANUP_COORDINATION_GENERATION") != "" {
				coordinationConfig := registry.CoordinatedDeletionConfig{
					Endpoint: coordination.Endpoint, Token: coordination.Token, TLS: coordination.TLS, Console: coordination.Console,
					RegistryAllowHTTP: os.Getenv("CLEANUP_REGISTRY_ALLOW_HTTP") == "true", RegistryURL: endpoint, StorageID: os.Getenv("CLEANUP_COORDINATION_STORAGE_ID"), Generation: os.Getenv("CLEANUP_COORDINATION_GENERATION"),
					AllowHTTP: coordination.AllowHTTP,
				}
				if err = provider.(*kube.Provider).ConfigureRegistryCoordination(coordinationConfig); err != nil {
					return nil, errors.New("invalid registry coordination binding")
				}
			}
		}

		if coordinationEnabled && (!cfg.ScanOnly || cfg.StateFile != "" || provider.(*kube.Provider).NodeReportDir != "") {
			if provider.(*kube.Provider).NodeReportDir == "" && cfg.StateFile != "" {
				provider.(*kube.Provider).NodeReportDir = cfg.StateFile + ".node-reports"
			}
			if !cfg.ScanOnly && cfg.StateFile == "" {
				return nil, errors.New("node task recovery requires persistent state")
			}
			coordinator, err := nodeprobe.NewNodeCoordinator(coordination)
			if err != nil {
				return nil, errors.New("invalid node coordination configuration")
			}
			if provider.(*kube.Provider).NodeReportDir != "" {
				provider.(*kube.Provider).ConfigureNodeCollector(coordinator)
			}
			if !cfg.ScanOnly {
				directory := cfg.StateFile + ".node-tasks"
				if err := os.MkdirAll(directory, 0700); err != nil {
					return nil, errors.New("cannot initialize persistent node task directory")
				}
				store, err := nodeprobe.NewDispatchStore(directory, coordinator)
				if err != nil {
					return nil, errors.New("cannot load persistent node tasks")
				}
				provider.(*kube.Provider).ConfigureNodeTasks(store)
			}
		}
		if !cfg.ScanOnly && cfg.StateFile != "" {
			directory := cfg.StateFile + ".version-cleanup"
			if err := os.MkdirAll(directory, 0700); err != nil {
				return nil, errors.New("cannot initialize persistent version cleanup directory")
			}
			if err := provider.(*kube.Provider).ConfigureVersionCleanup(directory); err != nil {
				return nil, errors.New("cannot load persistent version cleanup tasks")
			}
		}
		if endpoint := os.Getenv("CLEANUP_S3_ENDPOINT"); endpoint != "" {
			cfg := objectstore.Config{Endpoint: endpoint, Bucket: os.Getenv("CLEANUP_S3_BUCKET"), Prefix: os.Getenv("CLEANUP_S3_TEMP_PREFIX"), AccessKeyFile: os.Getenv("CLEANUP_S3_ACCESS_KEY_FILE"), SecretKeyFile: os.Getenv("CLEANUP_S3_SECRET_KEY_FILE"), AllowHTTP: os.Getenv("CLEANUP_S3_ALLOW_HTTP") == "true"}
			if err = provider.(*kube.Provider).ConfigureObjects(cfg); err != nil {
				return nil, errors.New("invalid object inventory configuration")
			}
		}

	default:
		return nil, errors.New("unknown provider mode")
	}
	if cfg.ScanOnly {
		provider = cleanup.ReadOnlyProvider{Provider: provider}
	}
	engine, err := cleanup.NewEngine(provider, cfg.StateFile)
	if err != nil {
		return nil, err
	}
	queue, err := cleanup.NewQueue(engine, cfg.StateFile+".jobs.json")
	if err != nil {
		return nil, err
	}
	standaloneConsole := os.Getenv("CLEANUP_STANDALONE_CONSOLE_URL")
	if standaloneConsole != "" && (cfg.Mode != "live" || !cfg.ScanOnly || os.Getenv("CLEANUP_SOURCE_ENTERPRISE_ID") == "") {
		return nil, errors.New("standalone session access requires live scan-only mode and enterprise scope")
	}
	authorize := func(r *http.Request) bool {
		if localMode {
			if !loopbackHost(r.RemoteAddr) || !loopbackHost(r.Host) {
				return false
			}
			origin := r.Header.Get("Origin")
			if origin != "" {
				u, err := url.Parse(origin)
				if err != nil || !loopbackHost(u.Host) {
					return false
				}
			}
			return true
		}
		if (access.Validator{Key: key, Region: cfg.Region}).Authorize(r) {
			return true
		}
		return standaloneConsole != "" && (access.ConsoleSession{URL: standaloneConsole, PublicOrigin: os.Getenv("CLEANUP_PUBLIC_ORIGIN"), Enterprise: os.Getenv("CLEANUP_SOURCE_ENTERPRISE_ID"), Region: cfg.Region}).Authorize(r)
	}
	mux := http.NewServeMux()
	var installation *installationMonitor
	api := httpapi.New(engine, authorize, queue)
	if cfg.Mode == "live" && os.Getenv("CLEANUP_MANAGED_INSTALLATION") == "true" {
		installation, err = newInstallationMonitor(os.Getenv("CLEANUP_CONSOLE_URL"), coretransport.Console{Enterprise: os.Getenv("CLEANUP_SOURCE_ENTERPRISE_ID"), Region: cfg.Region, Key: key}, os.Getenv("CLEANUP_CONSOLE_ALLOW_HTTP") == "true")
		if err != nil {
			return nil, errors.New("managed installation connection is unavailable")
		}
		api = installation.guard(api, authorize)
	} else {
		mux.HandleFunc("GET /api/v1/installation", func(w http.ResponseWriter, r *http.Request) {
			if !authorize(r) {
				http.Error(w, "FORBIDDEN", http.StatusForbidden)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			json.NewEncoder(w).Encode(map[string]any{"code": 200, "data": installationStatus{Protocol: 1, Phase: "ready"}})
		})
	}
	mux.Handle("/api/", api)
	return &Runtime{handler: mux, queue: queue, installation: installation}, nil
}

func coordinationTLSFiles() coretransport.Files {
	return coretransport.Files{CAFile: os.Getenv("CLEANUP_COORDINATION_CA_FILE"), ClientCertFile: os.Getenv("CLEANUP_COORDINATION_CLIENT_CERT_FILE"), ClientKeyFile: os.Getenv("CLEANUP_COORDINATION_CLIENT_KEY_FILE")}
}

func coordinationConnection(region string, key []byte, automatic bool) (nodeprobe.NodeCoordinatorConfig, bool, error) {
	if endpoint := os.Getenv("CLEANUP_COORDINATION_URL"); endpoint != "" {
		data, err := os.ReadFile(os.Getenv("CLEANUP_COORDINATION_TOKEN_FILE"))
		if err != nil || len(data) == 0 || len(data) > 8192 {
			return nodeprobe.NodeCoordinatorConfig{}, false, coretransport.ErrConfiguration
		}
		return nodeprobe.NodeCoordinatorConfig{Endpoint: endpoint, Token: strings.TrimSpace(string(data)), AllowHTTP: os.Getenv("CLEANUP_COORDINATION_ALLOW_HTTP") == "true", TLS: coordinationTLSFiles()}, true, nil
	}
	endpoint, enterprise := os.Getenv("CLEANUP_CONSOLE_URL"), os.Getenv("CLEANUP_SOURCE_ENTERPRISE_ID")
	if automatic && endpoint != "" && enterprise != "" && len(key) >= 32 {
		return nodeprobe.NodeCoordinatorConfig{Endpoint: endpoint, Console: coretransport.Console{Enterprise: enterprise, Region: region, Key: key}, AllowHTTP: os.Getenv("CLEANUP_CONSOLE_ALLOW_HTTP") == "true"}, true, nil
	}
	return nodeprobe.NodeCoordinatorConfig{}, false, nil
}
