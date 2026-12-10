package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/coretransport"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

func readBounded(path string, limit int64) ([]byte, error) {
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("invalid configuration file")
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("configuration exceeds limit")
	}
	return data, nil
}
func decodePlan(data []byte) (nodeprobe.NodeTaskPlan, error) {
	var plan nodeprobe.NodeTaskPlan
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&plan) != nil || decoder.Decode(&struct{}{}) != io.EOF || plan.Protocol != 1 || len(plan.Config.Roots) != 1 {
		return plan, errors.New("invalid node task descriptor")
	}
	if plan.Resource.ResourceType == "images" {
		if _, err := nodeprobe.ResolveCRIResource(plan.Config, plan.Resource); err != nil {
			return plan, errors.New("invalid native image task descriptor")
		}
		return plan, nil
	}
	if plan.Config.RuntimeEndpoint != "" {
		return plan, errors.New("invalid directory runtime endpoint")
	}
	root := plan.Config.Roots[0]
	managed := root.Path == "/managed-root" && (root.Kind == "cache" || root.Kind == "upload_events" || root.Kind == "upload_components")
	legacy := root.Kind == "cache" && root.Path == "/cache/build"
	if !managed && !legacy {
		return plan, errors.New("invalid node task descriptor")
	}
	if _, _, err := nodeprobe.ResolveManagedResource(plan.Config, plan.Resource); err != nil {
		return plan, errors.New("invalid saved node selection")
	}
	return plan, nil
}
func executorCoordinator(endpoint string, credential []byte, enterprise, region string, allowHTTP bool, transport http.RoundTripper) (*nodeprobe.NodeCoordinator, error) {
	config := nodeprobe.NodeCoordinatorConfig{Endpoint: endpoint, AllowHTTP: allowHTTP, Transport: transport}
	if enterprise != "" {
		config.Console = coretransport.Console{Enterprise: enterprise, Region: region, Key: bytes.TrimSpace(credential)}
	} else {
		config.Token = strings.TrimSpace(string(credential))
	}
	return nodeprobe.NewNodeCoordinator(config)
}
func run(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("node-cleanup", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	recoverOnly := flags.Bool("recover", false, "report and finalize saved outcome without deleting")
	originalPod := flags.String("original-pod", "", "original executor Pod name for recovery")
	originalUID := flags.String("original-pod-uid", "", "original executor Pod UID for recovery")
	descriptor := flags.String("descriptor", "", "trusted task descriptor file")
	endpoint := flags.String("core-endpoint", "", "coordination origin")
	enterprise := flags.String("console-enterprise", "", "installation enterprise for signed Console coordination")
	credential := flags.String("credential-file", "", "mounted Core credential file")
	allowHTTP := flags.Bool("allow-internal-http", false, "allow operator-configured internal HTTP")
	caFile := flags.String("ca-file", "", "trusted CA bundle")
	certFile := flags.String("client-cert-file", "", "client TLS certificate")
	keyFile := flags.String("client-key-file", "", "client TLS private key")
	serverName := flags.String("server-name", "", "verified TLS server name")
	if flags.Parse(args) != nil || flags.NArg() != 0 || *endpoint == "" || *credential == "" {
		return errors.New("invalid executor configuration")
	}
	if (*recoverOnly && (*originalPod == "" || *originalUID == "")) || (!*recoverOnly && (*originalPod != "" || *originalUID != "")) {
		return errors.New("invalid recovery executor identity")
	}
	encoded := os.Getenv("CLEANUP_NODE_OPERATION_BASE64")
	if (encoded == "") == (*descriptor == "") {
		return errors.New("exactly one descriptor source is required")
	}
	var data []byte
	var err error
	if encoded != "" {
		if len(encoded) > 90000 {
			return errors.New("descriptor exceeds limit")
		}
		data, err = base64.StdEncoding.DecodeString(encoded)
	} else {
		data, err = readBounded(*descriptor, 65536)
	}
	if err != nil || len(data) > 65536 {
		return errors.New("cannot load descriptor")
	}
	plan, err := decodePlan(data)
	if err != nil {
		return err
	}
	credentialBytes, err := readBounded(*credential, 65536)
	if err != nil {
		return errors.New("cannot read mounted credential")
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: *serverName}
	if *caFile != "" {
		bundle, err := readBounded(*caFile, 1<<20)
		if err != nil {
			return errors.New("cannot read trusted CA")
		}
		roots := x509.NewCertPool()
		if !roots.AppendCertsFromPEM(bundle) {
			return errors.New("invalid trusted CA")
		}
		tlsConfig.RootCAs = roots
	}
	if (*certFile == "") != (*keyFile == "") {
		return errors.New("incomplete TLS identity")
	}
	if *certFile != "" {
		certData, err := readBounded(*certFile, 1<<20)
		if err != nil {
			return errors.New("cannot read TLS certificate")
		}
		keyData, err := readBounded(*keyFile, 1<<20)
		if err != nil {
			return errors.New("cannot read TLS key")
		}
		identity, err := tls.X509KeyPair(certData, keyData)
		if err != nil {
			return errors.New("invalid TLS identity")
		}
		tlsConfig.Certificates = []tls.Certificate{identity}
	}
	transport := &http.Transport{TLSClientConfig: tlsConfig, DisableKeepAlives: true, TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 10 * time.Second}
	defer transport.CloseIdleConnections()
	client, err := executorCoordinator(*endpoint, credentialBytes, *enterprise, plan.Config.Region, *allowHTTP, transport)
	if err != nil {
		return errors.New("invalid coordinator configuration")
	}
	locator := nodeprobe.NodeExecutorLocator{Pod: os.Getenv("POD_NAME"), PodUID: os.Getenv("POD_UID")}
	if *recoverOnly {
		original := nodeprobe.NodeExecutorLocator{Pod: *originalPod, PodUID: *originalUID}
		receipt, err := nodeprobe.RecoverCoordinatedNodeDeletion(ctx, plan, client, original)
		if err != nil || !receipt.Released {
			return errors.New("original node task finalization was not confirmed")
		}
		log.Print("original node task finalized from saved outcome")
		return nil
	}
	receipt, err := nodeprobe.RunCoordinatedNodeDeletion(ctx, plan, client, locator)
	if err != nil {
		return errors.New("node execution or outcome reporting was not confirmed: " + executionFailureReason(err))
	}
	if receipt.State != "deleted" {
		return errors.New("node deletion did not succeed")
	}
	log.Print("node deletion outcome recorded; awaiting controller finalization")
	return nil
}
func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Args[1:]); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

// Return fixed diagnostic codes only; coordinator and filesystem errors can
// contain deployment paths or request details that must not enter container logs.
func executionFailureReason(err error) string {
	for _, item := range []struct {
		err  error
		code string
	}{
		{nodeprobe.ErrNodeStateChanged, "coordination_changed"},
		{nodeprobe.ErrNodeUncertain, "coordination_uncertain"},
		{nodeprobe.ErrNodeBusy, "coordination_busy"},
		{nodeprobe.ErrNodeCoordination, "coordination_unavailable"},
		{context.DeadlineExceeded, "deadline_exceeded"},
		{context.Canceled, "canceled"},
		{os.ErrPermission, "local_permission_denied"},
	} {
		if errors.Is(err, item.err) {
			return item.code
		}
	}
	return "unconfirmed"
}
