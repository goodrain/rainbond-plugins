// database-package is the release-side builder for customer offline bundles.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/database"
)

func main() {
	output := flag.String("output", "rainbond-security-database.tar", "output package path")
	db := flag.String("db-repository", database.DefaultSources["db"], "OCI main database repository and tag")
	java := flag.String("java-db-repository", database.DefaultSources["java-db"], "OCI Java index repository and tag")
	checks := flag.String("checks-repository", database.DefaultSources["checks"], "OCI checks repository and tag")
	flag.Parse()
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Minute)
	defer cancel()
	if err := database.FetchPackage(ctx, *output, map[string]string{"db": *db, "java-db": *java, "checks": *checks}); err != nil {
		fmt.Fprintln(os.Stderr, "database package build failed:", err)
		os.Exit(1)
	}
	fmt.Println("Database update package created:", *output)
}
