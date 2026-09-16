# Backup Package Test

This test verifies the complete backup packaging and S3 upload functionality.

## What It Tests

1. **S3 Client Creation** - Creates and configures S3 client (MinIO/AWS S3 compatible)
2. **Backup Directory Structure** - Creates backup directory with metadata/ and k8s-resources/ subdirectories
3. **Metadata Files** - Writes platform_metadata.json and pv-pvc.yaml
4. **Manifest Generation** - Generates manifest.json with backup statistics
5. **Tar.gz Compression** - Compresses entire backup directory into tar.gz
6. **Checksum Calculation** - Calculates SHA256 checksum for integrity verification
7. **S3 Upload** - Uploads backup to S3 with time-based path structure: `backups/{year}/{month}/{backup_id}.tar.gz`
8. **S3 Index Management** - Updates backup-index.json with new backup entry
9. **Index Verification** - Verifies the backup appears correctly in the index
10. **Index Rebuild** - Tests the index rebuild functionality

## Prerequisites

### Option 1: Local MinIO (Recommended for Testing)

1. Install and run MinIO:
```bash
# macOS
brew install minio/stable/minio
minio server /tmp/minio-data

# Or use Docker
docker run -p 9000:9000 -p 9001:9001 \
  -e MINIO_ROOT_USER=minioadmin \
  -e MINIO_ROOT_PASSWORD=minioadmin \
  minio/minio server /data --console-address ":9001"
```

2. Create bucket:
```bash
# Install mc (MinIO Client)
brew install minio/stable/mc  # macOS
# or download from https://min.io/docs/minio/linux/reference/minio-mc.html

# Configure mc
mc alias set local http://localhost:9000 minioadmin minioadmin

# Create bucket
mc mb local/rainbond-backups
```

### Option 2: AWS S3

1. Create an S3 bucket in AWS Console
2. Get your AWS access key and secret key
3. Set appropriate environment variables (see below)

## Running the Test

### Method 1: Using the Shell Script (Easiest)

```bash
# Default configuration (MinIO on localhost:9000)
./test/run_backup_package_test.sh

# Or with custom configuration
S3_ENDPOINT=https://s3.amazonaws.com \
S3_BUCKET=my-backup-bucket \
S3_ACCESS_KEY=AKIAXXXXXXXXXXXXXXXX \
S3_SECRET_KEY=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx \
S3_REGION=us-west-2 \
./test/run_backup_package_test.sh
```

### Method 2: Direct Execution

```bash
# Build
cd /path/to/rainbond-recovery
go build -o test_backup_package test/test_backup_package.go

# Run with environment variables
S3_ENDPOINT=http://localhost:9000 \
S3_BUCKET=rainbond-backups \
S3_ACCESS_KEY=minioadmin \
S3_SECRET_KEY=minioadmin \
S3_REGION=us-east-1 \
./test_backup_package
```

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `S3_ENDPOINT` | Yes | - | S3 endpoint URL (e.g., `http://localhost:9000` for MinIO or `https://s3.amazonaws.com` for AWS) |
| `S3_BUCKET` | Yes | - | S3 bucket name (e.g., `rainbond-backups`) |
| `S3_ACCESS_KEY` | Yes | - | S3 access key |
| `S3_SECRET_KEY` | Yes | - | S3 secret key |
| `S3_REGION` | No | `us-east-1` | S3 region (e.g., `us-west-2`) |

## Expected Output

```
=== Backup Packaging Test ===
S3 Configuration:
  Endpoint: http://localhost:9000
  Bucket: rainbond-backups
  Region: us-east-1
✓ S3 client created
✓ Work directory: /tmp/backup-test-XXXXXXXX
✓ BackupPackager created

=== Starting Backup Packaging ===
Created backup directory: /tmp/backup-test-XXXXXXXX/backup-XXXXXXXX
Wrote platform metadata: ...
Wrote K8s resources: ...
Generated manifest.json
Created tar.gz: /tmp/backup-test-XXXXXXXX/backup-XXXXXXXX.tar.gz
Calculated checksum: ...
Backup size: XXXX bytes (X.XX MB)
Uploaded to S3: backups/2026/01/backup-XXXXXXXX.tar.gz
Updated S3 backup index
Backup packaging completed successfully

=== Backup Packaging Completed ===
✓ Backup ID: backup-XXXXXXXX
✓ Backup Name: Test Backup 2026-01-08 XX:XX:XX
✓ S3 Key: backups/2026/01/backup-XXXXXXXX.tar.gz

=== Verifying S3 Index ===
✓ Total backups in index: 1
✓ Backup found in index:
  - Backup ID: backup-XXXXXXXX
  - Backup Name: Test Backup 2026-01-08 XX:XX:XX
  - Backup Type: manual
  - S3 Path: backups/2026/01/backup-XXXXXXXX.tar.gz
  - Size: XXXX bytes (X.XX MB)
  - Checksum: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
  - Tenant Count: 1
  - App Count: 1
  - Service Count: 1
  - PVC Count: 1
  - PV Count: 1
  - Created At: 2026-01-08 XX:XX:XX
✓ S3 path structure correct: backups/2026/01/backup-XXXXXXXX.tar.gz
✓ Backup file exists in S3: backups/2026/01/backup-XXXXXXXX.tar.gz
✓ Manifest file exists in S3: backups/2026/01/backup-XXXXXXXX/manifest.json

=== All Backups in Index ===
1. Test Backup 2026-01-08 XX:XX:XX (backup-XXXXXXXX) - 2026-01-08 XX:XX:XX - X.XX MB

=== Testing Index Rebuild ===
Rebuilding backup index from S3...
Rebuilt backup index with 1 entries
✓ Index rebuilt successfully
✓ Backups after rebuild: 1

=== Test Completed Successfully ===
```

## Verification Checklist

After running the test, verify:

- [ ] Backup tar.gz file created in S3
- [ ] S3 path follows structure: `backups/{year}/{month}/{backup_id}.tar.gz`
- [ ] Manifest.json created in S3
- [ ] backup-index.json created and updated
- [ ] Backup appears in index with correct metadata
- [ ] Checksum calculated correctly
- [ ] Backup size reported
- [ ] Index rebuild works correctly

## Inspecting Results

### View backup in MinIO Console

Open http://localhost:9001 in your browser and login with minioadmin/minioadmin

### Download and inspect backup

```bash
# Using MinIO Client
mc cp local/rainbond-backups/backups/2026/01/backup-XXXXXXXX.tar.gz ./

# Extract
tar -xzf backup-XXXXXXXX.tar.gz

# Inspect structure
tree backup-XXXXXXXX/
# Expected:
# backup-XXXXXXXX/
# ├── manifest.json
# ├── metadata/
# │   └── platform_metadata.json
# └── k8s-resources/
#     └── pv-pvc.yaml
```

### View backup index

```bash
mc cat local/rainbond-backups/backup-index.json | jq .
```

### View manifest

```bash
mc cat local/rainbond-backups/backups/2026/01/backup-XXXXXXXX/manifest.json | jq .
```

## Cleanup

```bash
# Remove test backup from S3
mc rm --recursive local/rainbond-backups/backups/

# Remove index
mc rm local/rainbond-backups/backup-index.json
```

## Troubleshooting

### Error: "Missing required S3 configuration"
- Ensure all required environment variables are set
- Check that S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY are not empty

### Error: "Failed to create S3 client"
- Verify S3 endpoint is accessible
- For MinIO, ensure it's running: `curl http://localhost:9000`
- Check access key and secret key are correct

### Error: "Failed to upload to S3"
- Verify bucket exists: `mc ls local/rainbond-backups`
- Check bucket permissions
- For AWS S3, verify IAM permissions for PutObject

### Error: "Backup not found in index"
- Check S3 connectivity
- Verify backup-index.json was created: `mc cat local/rainbond-backups/backup-index.json`

## Next Steps

After successful test, you can:
1. Integrate backup packaging into the main application
2. Add scheduled backup functionality
3. Implement backup restoration
4. Add backup retention policies
