package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/kube"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

type limitedOutput struct{ bytes.Buffer }

func (b *limitedOutput) Write(data []byte) (int, error) {
	if b.Len()+len(data) > 32<<20 {
		return 0, errors.New("runtime output limit")
	}
	return b.Buffer.Write(data)
}

func main() {
	configPath := flag.String("config", "", "operator supplied node inventory config")
	output := flag.String("output", "", "report path on the shared report volume")
	tool := flag.String("crictl", "", "optional trusted crictl binary path; empty uses the native read-only CRI client")
	interval := flag.Duration("interval", 0, "optional repeat interval; zero performs one scan")
	sharedReport := flag.Bool("shared-report", false, "allow the container group to read inventory reports")
	flag.Parse()
	if *output == "" || (*interval != 0 && *interval < 10*time.Second) {
		log.Fatal("config and output are required; interval must be zero or at least ten seconds")
	}
	config, err := loadInventoryConfig(*configPath, os.Getenv("CLEANUP_NODE_INVENTORY_BASE64"))
	if err != nil {
		log.Fatal("invalid node scanner configuration")
	}
	if *output != "-" && !outputOutsideRoots(*output, config.Roots) {
		log.Fatal("report output must be outside all scanned roots")
	}
	if config.Node == "" {
		config.Node = os.Getenv("NODE_NAME")
	}
	if config.Region == "" {
		config.Region = os.Getenv("REGION_NAME")
	}
	if config.NodeUID == "" {
		p, err := kube.NewInCluster(config.Region)
		if err != nil {
			log.Fatal("node identity requires in-cluster configuration")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		var node struct {
			Metadata struct {
				UID string `json:"uid"`
			} `json:"metadata"`
		}
		err = p.ReadJSON(ctx, "/api/v1/nodes/"+url.PathEscape(config.Node), &node)
		cancel()
		if err != nil || node.Metadata.UID == "" {
			log.Fatal("cannot verify node identity")
		}
		config.NodeUID = node.Metadata.UID
	}
	var run nodeprobe.Command
	closeRuntime := func() error { return nil }
	if config.RuntimeEndpoint != "" {
		if *tool == "" {
			run, closeRuntime, err = nodeprobe.NewCRICommand(context.Background(), config.RuntimeEndpoint)
			if err != nil {
				log.Print("runtime inventory unavailable; filesystem sources remain enabled")
				run = func(context.Context, ...string) ([]byte, error) { return nil, errors.New("runtime unavailable") }
				closeRuntime = func() error { return nil }
			}
		} else {
			run = func(ctx context.Context, args ...string) ([]byte, error) {
				cmd := exec.CommandContext(ctx, *tool, args...)
				var out limitedOutput
				cmd.Stdout = &out
				cmd.Stderr = io.Discard
				err := cmd.Run()
				return out.Bytes(), err
			}
		}
	}
	defer closeRuntime()
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		report, err := nodeprobe.Collect(ctx, config, run)
		cancel()
		if err != nil {
			log.Print("node inventory failed; previous report will expire")
		} else {
			payload, marshalErr := json.Marshal(report)
			err = marshalErr
			if err == nil {
				err = emitInventoryReport(*output, payload, *sharedReport, os.Stdout)
			}
			if err != nil {
				log.Print("cannot persist node inventory report")
			}
		}
		if *interval == 0 {
			if err != nil {
				os.Exit(1)
			}
			return
		}
		time.Sleep(*interval)
	}
}

func outputOutsideRoots(output string, roots []nodeprobe.Root) bool {
	path, err := filepath.Abs(output)
	if err != nil {
		return false
	}
	for _, root := range roots {
		base := filepath.Clean(root.Path)
		if path == base || strings.HasPrefix(path, base+string(os.PathSeparator)) {
			return false
		}
	}
	return true
}

func writeReport(path string, data []byte, shared bool) error {
	dirMode, fileMode := os.FileMode(0700), os.FileMode(0600)
	if shared {
		dirMode, fileMode = 0750, 0640
	}
	if err := os.MkdirAll(filepath.Dir(path), dirMode); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".node-inventory-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(fileMode); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

// The installer can supply a verified descriptor without an extra ConfigMap.
// A file and environment descriptor are mutually exclusive; invalid input never
// falls back to a different configuration or a wider filesystem scope.
func loadInventoryConfig(path, encoded string) (nodeprobe.Config, error) {
	var denied nodeprobe.Config
	if (path == "") == (encoded == "") {
		return denied, errors.New("exactly one config source required")
	}
	var data []byte
	var err error
	if encoded != "" {
		if len(encoded) > base64.StdEncoding.EncodedLen(64<<10) {
			return denied, errors.New("config too large")
		}
		data, err = base64.StdEncoding.DecodeString(encoded)
	} else {
		f, openErr := os.Open(path)
		if openErr != nil {
			return denied, errors.New("cannot open config")
		}
		defer f.Close()
		data, err = io.ReadAll(io.LimitReader(f, (64<<10)+1))
	}
	if err != nil {
		return denied, errors.New("cannot read config")
	}
	return decodeInventoryConfig(data)
}

func decodeInventoryConfig(data []byte) (nodeprobe.Config, error) {
	var denied nodeprobe.Config
	if len(data) == 0 || len(data) > 64<<10 {
		return denied, errors.New("invalid config size")
	}
	var config *nodeprobe.Config
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&config) != nil || config == nil {
		return denied, errors.New("invalid config")
	}
	var trailing interface{}
	if decoder.Decode(&trailing) != io.EOF {
		return denied, errors.New("extra config document")
	}
	return *config, nil
}

func emitInventoryReport(path string, data []byte, shared bool, stdout io.Writer) error {
	if len(data) > 32<<20 {
		return errors.New("report too large")
	}
	if path != "-" {
		return writeReport(path, data, shared)
	}
	_, err := stdout.Write(append(data, '\n'))
	return err
}
