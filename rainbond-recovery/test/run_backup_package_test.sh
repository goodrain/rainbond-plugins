#!/bin/bash

# Backup Package Test Runner
#
# This script runs the backup packaging test with S3 configuration.
# You can either:
# 1. Set environment variables before running this script
# 2. Modify the default values below
# 3. Pass them as command line arguments

# Default configuration (modify these or set environment variables)
: ${S3_ENDPOINT:="http://localhost:9000"}
: ${S3_BUCKET:="rainbond-backups"}
: ${S3_ACCESS_KEY:="minioadmin"}
: ${S3_SECRET_KEY:="minioadmin"}
: ${S3_REGION:="us-east-1"}

# Display configuration
echo "=== S3 Configuration ==="
echo "Endpoint:    $S3_ENDPOINT"
echo "Bucket:      $S3_BUCKET"
echo "Access Key:  ${S3_ACCESS_KEY:0:3}***"
echo "Region:      $S3_REGION"
echo ""

# Build the test program
echo "=== Building Test Program ==="
cd "$(dirname "$0")/.."
go build -o test/test_backup_package test/test_backup_package.go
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

./test/test_backup_package

# Clean up binary
rm -f test/test_backup_package
