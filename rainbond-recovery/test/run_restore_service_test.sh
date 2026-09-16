#!/bin/bash

# Restore Service Test Runner
#
# This script runs the restore service test
# IMPORTANT: You must run test_backup_service.go first to create a backup

# Default configuration
: ${S3_ENDPOINT:="http://localhost:9000"}
: ${S3_BUCKET:="rainbond-backups"}
: ${S3_ACCESS_KEY:="minioadmin"}
: ${S3_SECRET_KEY:="minioadmin"}
: ${S3_REGION:="us-east-1"}

# Display configuration
echo "=== Test Configuration ==="
echo "S3 Endpoint:    $S3_ENDPOINT"
echo "S3 Bucket:      $S3_BUCKET"
echo "S3 Access Key:  ${S3_ACCESS_KEY:0:3}***"
echo "S3 Region:      $S3_REGION"
echo ""

echo "IMPORTANT: This test requires an existing backup in S3."
echo "If you haven't created a backup yet, run:"
echo "  ./test/run_backup_service_test.sh"
echo ""
read -p "Press Enter to continue or Ctrl+C to abort..."

# Build the test program
echo ""
echo "=== Building Test Program ==="
cd "$(dirname "$0")/.."
go build -o test/test_restore_service test/test_restore_service.go
if [ $? -ne 0 ]; then
    echo "Build failed!"
    exit 1
fi
echo "✓ Build successful"
echo ""

# Run the test
echo "=== Running Test ==="
export S3_ENDPOINT
export S3_BUCKET
export S3_ACCESS_KEY
export S3_SECRET_KEY
export S3_REGION

./test/test_restore_service

# Capture exit code
EXIT_CODE=$?

# Clean up binary
rm -f test/test_restore_service

# Exit with test result
exit $EXIT_CODE
