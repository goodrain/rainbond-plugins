// verify-web-assets checks the exact resources embedded and served by N9e.
package main

import (
	"crypto/sha256"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	_ "github.com/ccfos/nightingale/v6/front/statik"
	statikfs "github.com/rakyll/statik/fs"
)

type assetSummary struct {
	Files  int
	SHA256 string
}

type assetHashes map[string][sha256.Size]byte

func assetError(category string) error {
	return errors.New("web asset verification failed [" + category + "]")
}

func readSource(dir string) (assetHashes, error) {
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, assetError("source")
	}
	result := assetHashes{}
	err = filepath.WalkDir(dir, func(filename string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil || entry.Type()&os.ModeSymlink != 0 {
			return assetError("source")
		}
		if entry.IsDir() {
			return nil
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() {
			return assetError("source")
		}
		name, err := filepath.Rel(dir, filename)
		if err != nil {
			return assetError("source")
		}
		data, err := os.ReadFile(filename)
		if err != nil {
			return assetError("source")
		}
		result[filepath.ToSlash(name)] = sha256.Sum256(data)
		return nil
	})
	if _, exists := result["index.html"]; err != nil || !exists {
		return nil, assetError("source")
	}
	return result, nil
}

func readEmbedded(embedded http.FileSystem) (assetHashes, error) {
	result := assetHashes{}
	var walk func(string) error
	walk = func(name string) error {
		file, err := embedded.Open(name)
		if err != nil {
			return assetError("embedded")
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return assetError("embedded")
		}
		if info.IsDir() {
			children, err := file.Readdir(-1)
			if err != nil {
				return assetError("embedded")
			}
			for _, child := range children {
				if child.Name() == "." || child.Name() == ".." || path.Base(child.Name()) != child.Name() {
					return assetError("embedded")
				}
				if err := walk(path.Join(name, child.Name())); err != nil {
					return err
				}
			}
			return nil
		}
		if !info.Mode().IsRegular() {
			return assetError("embedded")
		}
		data, err := io.ReadAll(file)
		if err != nil {
			return assetError("embedded")
		}
		result[strings.TrimPrefix(name, "/")] = sha256.Sum256(data)
		return nil
	}
	if err := walk("/"); err != nil {
		return nil, err
	}
	return result, nil
}

func verifyAssets(dir string, embedded http.FileSystem) (assetSummary, error) {
	source, err := readSource(dir)
	if err != nil {
		return assetSummary{}, err
	}
	frozen, err := readEmbedded(embedded)
	if err != nil {
		return assetSummary{}, err
	}
	if len(source) != len(frozen) {
		return assetSummary{}, assetError("mismatch")
	}
	names := make([]string, 0, len(source))
	for name, expected := range source {
		actual, exists := frozen[name]
		if !exists || actual != expected {
			return assetSummary{}, assetError("mismatch")
		}
		names = append(names, name)
	}
	sort.Strings(names)
	handler := http.FileServer(embedded)
	digest := sha256.New()
	for _, name := range names {
		requestPath := "/" + name
		if path.Base(name) == "index.html" {
			requestPath = "/"
			if parent := path.Dir(name); parent != "." {
				requestPath += parent + "/"
			}
		}
		request := httptest.NewRequest(http.MethodGet, (&url.URL{Path: requestPath}).String(), nil)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusOK || sha256.Sum256(response.Body.Bytes()) != source[name] {
			return assetSummary{}, assetError("http")
		}
		digest.Write([]byte(name))
		digest.Write([]byte{0})
		hash := source[name]
		digest.Write(hash[:])
	}
	return assetSummary{Files: len(names), SHA256: fmt.Sprintf("%x", digest.Sum(nil))}, nil
}

func run(args []string, output, diagnostic io.Writer, newFS func() (http.FileSystem, error)) int {
	flags := flag.NewFlagSet("verify-web-assets", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	dir := flags.String("dir", "", "source web output directory")
	if err := flags.Parse(args); err != nil || *dir == "" || flags.NArg() != 0 {
		fmt.Fprintln(diagnostic, assetError("arguments"))
		return 1
	}
	embedded, err := newFS()
	if err != nil {
		fmt.Fprintln(diagnostic, assetError("embedded"))
		return 1
	}
	summary, err := verifyAssets(*dir, embedded)
	if err != nil {
		fmt.Fprintln(diagnostic, err)
		return 1
	}
	fmt.Fprintf(output, "verified web assets files=%d sha256=%s\n", summary.Files, summary.SHA256)
	return 0
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr, statikfs.New))
}
