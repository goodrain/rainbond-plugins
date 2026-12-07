// Command registry-acceptance creates uniquely owned A/B samples for manual
// cleanup acceptance. It never deletes resources or changes cleanup policy.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/registry"
)

func main() {
	receipt := flag.String("receipt", "", "absolute path for a new durable acceptance receipt; existing files are never reused")
	flag.Parse()
	if *receipt == "" {
		fmt.Fprintln(os.Stderr, "a new receipt path is required")
		os.Exit(2)
	}
	client, err := registry.New(registry.Config{URL: os.Getenv("CLEANUP_REGISTRY_URL"), UsernameFile: os.Getenv("CLEANUP_REGISTRY_USERNAME_FILE"), PasswordFile: os.Getenv("CLEANUP_REGISTRY_PASSWORD_FILE"), AllowHTTP: os.Getenv("CLEANUP_REGISTRY_ALLOW_HTTP") == "true"})
	if err != nil {
		fmt.Fprintln(os.Stderr, "registry configuration unavailable")
		os.Exit(1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	result, err := client.CreateAcceptanceFixture(ctx, *receipt)
	if err != nil {
		fmt.Fprintln(os.Stderr, "acceptance creation incomplete; retain the receipt and inspect original resources before any further write")
		os.Exit(1)
	}
	if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
		os.Exit(1)
	}
}
