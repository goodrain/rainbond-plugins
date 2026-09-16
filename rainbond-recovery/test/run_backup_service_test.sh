#!/bin/bash

# Backup Service E2E Test Runner
#
# This script runs the end-to-end backup service test

# Default configuration
: ${S3_ENDPOINT:="http://localhost:9000"}
: ${S3_BUCKET:="rainbond-backups"}
: ${S3_ACCESS_KEY:="minioadmin"}
: ${S3_SECRET_KEY:="minioadmin"}
: ${S3_REGION:="us-east-1"}
: ${KUBECONFIG:=""}

# Display configuration
echo "=== Test Configuration ==="
echo "S3 Endpoint:    $S3_ENDPOINT"
echo "S3 Bucket:      $S3_BUCKET"
echo "S3 Access Key:  ${S3_ACCESS_KEY:0:3}***"
echo "S3 Region:      $S3_REGION"
echo "Kubeconfig:     ${KUBECONFIG:-"(default)"}"
echo ""

# Build the test program
echo "=== Building Test Program ==="
cd "$(dirname "$0")/.."
go build -o test/test_backup_service test/test_backup_service.go
if [ $? -ne 0 ]; then
    echo "Build failed!"
    exit 1
fi
echo "✓ Build successful"
echo ""

# Run the test
echo "=== Running E2E Test ==="
export S3_ENDPOINT
export S3_BUCKET
export S3_ACCESS_KEY
export S3_SECRET_KEY
export S3_REGION
export KUBECONFIG

./test/test_backup_service

# Capture exit code
EXIT_CODE=$?

# Clean up binary
rm -f test/test_backup_service

# Exit with test result
exit $EXIT_CODE
