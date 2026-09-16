# Backup Service E2E Test

This test verifies the complete backup service integration, including full backup creation and backup file upload functionality.

## What It Tests

### Test 1: CreateBackup (Full Backup)
1. **Database Initialization** - Creates test SQLite database
2. **Test Data Insertion** - Inserts test tenants, applications, and services
3. **Metadata Export** - Exports platform metadata to JSON
4. **K8s Resource Export** - Exports PVCs and PVs to YAML
5. **Backup Packaging** - Creates tar.gz archive
6. **S3 Upload** - Uploads backup to S3 with time-based path
7. **S3 Index Update** - Updates backup-index.json automatically
8. **Status Management** - Tracks backup status through lifecycle
9. **Event Logging** - Records backup events to database

### Test 2: UploadBackup (Upload Existing Backup)
1. **File Validation** - Validates tar.gz format
2. **Manifest Extraction** - Extracts and parses manifest.json
3. **Checksum Calculation** - Calculates SHA256 checksum
4. **S3 Upload** - Uploads backup file to S3
5. **Manifest Upload** - Uploads manifest.json to S3
6. **S3 Index Update** - Updates backup-index.json automatically
7. **Database Update** - Updates backup record with metadata

## Prerequisites

### Required: MinIO or AWS S3

#### Option 1: Local MinIO (Recommended)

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

Create bucket:
```bash
brew install minio/stable/mc
mc alias set local http://localhost:9000 minioadmin minioadmin
mc mb local/rainbond-backups
```

#### Option 2: AWS S3

1. Create S3 bucket in AWS Console
2. Get AWS access credentials
3. Set environment variables

### Optional: Kubernetes Cluster

For K8s resource export to work:
- Running Kubernetes cluster
- PVCs with label `creator=Rainbond`
- Kubeconfig file configured

**Note**: The test will still pass without K8s - it will export 0 PVCs/PVs.

## Running the Test

### Method 1: Using Shell Script (Easiest)

```bash
# Default configuration (MinIO on localhost:9000)
./test/run_backup_service_test.sh

# With custom S3 configuration
S3_ENDPOINT=https://s3.amazonaws.com \
S3_BUCKET=my-backup-bucket \
S3_ACCESS_KEY=AKIAXXXXXXXXXXXXXXXX \
S3_SECRET_KEY=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx \
S3_REGION=us-west-2 \
./test/run_backup_service_test.sh

# With custom Kubeconfig
KUBECONFIG=/path/to/kubeconfig ./test/run_backup_service_test.sh
```

### Method 2: Direct Execution

```bash
# Build
cd /path/to/rainbond-recovery
go build -o test_backup_service test/test_backup_service.go

# Run
S3_ENDPOINT=http://localhost:9000 \
S3_BUCKET=rainbond-backups \
S3_ACCESS_KEY=minioadmin \
S3_SECRET_KEY=minioadmin \
S3_REGION=us-east-1 \
./test_backup_service
```

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `S3_ENDPOINT` | Yes | `http://localhost:9000` | S3 endpoint URL |
| `S3_BUCKET` | Yes | `rainbond-backups` | S3 bucket name |
| `S3_ACCESS_KEY` | Yes | `minioadmin` | S3 access key |
| `S3_SECRET_KEY` | Yes | `minioadmin` | S3 secret key |
| `S3_REGION` | No | `us-east-1` | S3 region |
| `KUBECONFIG` | No | _(default)_ | Path to kubeconfig file |

## Expected Output

```
=== Backup Service E2E Test ===
=== Configuration ===
S3 Endpoint: http://localhost:9000
S3 Bucket: rainbond-backups

✓ S3 client created
✓ Database initialized
✓ Test data inserted
✓ Backup service created

=== Test 1: CreateBackup (Full Backup) ===
✓ Backup task created: backup-XXXXXXXX
  Status: pending
  Message: Backup task created and started in background

Waiting for backup to complete...
  [running] Starting backup process
  [running] Exporting platform metadata
  [running] Platform metadata exported
  [running] Exporting K8s resources
  [running] K8s resources exported
  [running] Packaging backup
  [running] Backup uploaded to S3
  [running] Updating backup record
✓ Backup completed successfully

=== Backup Results ===
✓ Backup ID: backup-XXXXXXXX
✓ Backup Name: E2E Test Backup
✓ Status: completed
✓ Message: Backup completed successfully
✓ Storage Path: backups/2026/01/backup-XXXXXXXX.tar.gz
✓ Backup Size: X.XX MB
✓ Checksum: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
✓ Tenant Count: 1
✓ App Count: 1
✓ Service Count: 2
✓ PVC Count: 0
✓ PV Count: 0

=== Verifying S3 Index ===
✓ Backup found in S3 index
  S3 Path: backups/2026/01/backup-XXXXXXXX.tar.gz
  Size: X.XX MB
  Checksum: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
✓ Backup file exists in S3: backups/2026/01/backup-XXXXXXXX.tar.gz

=== Backup Events ===
1. [XX:XX:XX] completed - Backup completed successfully

=== Test 2: UploadBackup (Upload Existing Backup) ===
Downloading backup for upload test...
✓ Test backup file downloaded
✓ Upload task created: backup-YYYYYYYY
  Status: pending
  Message: Backup file upload processing started

Waiting for upload to complete...
  [running] Validating uploaded backup file
  [running] Uploading to S3
✓ Backup completed successfully

=== Upload Results ===
✓ Backup ID: backup-YYYYYYYY
✓ Backup Name: Uploaded E2E Test Backup
✓ Status: completed
✓ Storage Path: backups/2026/01/backup-YYYYYYYY.tar.gz
✓ Backup Size: X.XX MB
✓ Checksum: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
✓ Uploaded backup found in S3 index

=== Test Summary ===
✓ Test 1: CreateBackup (Full Backup) - PASSED
✓ Test 2: UploadBackup (Upload Existing Backup) - PASSED

Total backups in S3 index: 2

=== All Tests Passed ===

Cleanup:
  - Test database: /tmp/test_backup_service.db
  - Backup 1 S3 path: backups/2026/01/backup-XXXXXXXX.tar.gz
  - Backup 2 S3 path: backups/2026/01/backup-YYYYYYYY.tar.gz
```

## Verification Checklist

After running the test, verify:

- [ ] Test 1: Full backup created successfully
- [ ] Test 2: Upload backup processed successfully
- [ ] Both backups appear in S3
- [ ] Both backups appear in S3 index (backup-index.json)
- [ ] Database records created and updated correctly
- [ ] Backup events logged
- [ ] Status transitions tracked (pending → running → completed)
- [ ] Metadata exported correctly
- [ ] K8s resources exported correctly (if cluster available)
- [ ] Checksums calculated
- [ ] Backup sizes recorded

## Inspecting Results

### View backups in MinIO Console

Open http://localhost:9001 and login with minioadmin/minioadmin

### View backup index

```bash
mc cat local/rainbond-backups/backup-index.json | jq .
```

### Download and inspect backup

```bash
mc cp local/rainbond-backups/backups/2026/01/backup-XXXXXXXX.tar.gz ./
tar -xzf backup-XXXXXXXX.tar.gz
tree
```

Expected structure:
```
.
├── manifest.json
├── metadata/
│   └── platform_metadata.json
└── k8s-resources/
    └── pv-pvc.yaml
```

### View test database

```bash
sqlite3 /tmp/test_backup_service.db

.tables
.schema backups
SELECT * FROM backups;
SELECT * FROM backup_events;
```

## Cleanup

```bash
# Remove test database
rm /tmp/test_backup_service.db

# Remove test backups from S3
mc rm --recursive local/rainbond-backups/backups/

# Remove backup index
mc rm local/rainbond-backups/backup-index.json
```

## Troubleshooting

### Error: "Failed to create S3 client"
- Verify MinIO is running: `curl http://localhost:9000`
- Check S3 credentials
- Verify bucket exists: `mc ls local/rainbond-backups`

### Error: "Failed to export K8s resources"
- This is expected if no Kubernetes cluster is available
- Test should still pass with 0 PVCs/PVs
- To test K8s export: configure KUBECONFIG and create PVCs with `creator=Rainbond` label

### Error: "Failed to migrate database"
- Check write permissions for /tmp
- Try removing old database: `rm /tmp/test_backup_service.db`

### Test hangs at "Waiting for backup to complete"
- Check logs for errors
- Verify S3 connectivity
- Check database file for backup status:
  ```bash
  sqlite3 /tmp/test_backup_service.db "SELECT status, message FROM backups;"
  ```

## Performance Notes

- Full backup typically takes 10-30 seconds
- Upload backup typically takes 5-15 seconds
- Time depends on:
  - Database size
  - K8s resource count
  - S3 upload speed
  - System performance

## Next Steps

After successful test:
1. Integrate BackupService into HTTP API
2. Add scheduled backup functionality
3. Implement backup retention policies
4. Add backup verification
5. Implement restore functionality
