# Restore Service Test

This test verifies the backup download and parsing functionality of the restore service.

## What It Tests

### Test 1: Download and Parse Backup from S3
1. **List Available Backups** - Gets all backups from S3 index
2. **Download Backup** - Downloads backup tar.gz from S3
3. **Extract Archive** - Extracts tar.gz to temporary directory
4. **Parse Manifest** - Reads and parses manifest.json
5. **Read Metadata** - Reads platform_metadata.json
6. **Read K8s Resources** - Reads pv-pvc.yaml
7. **Calculate Checksum** - Calculates SHA256 checksum
8. **Validate Integrity** - Verifies checksum matches expected value

### Test 2: Parse Local Backup File
1. **Parse Local File** - Parses already downloaded backup file
2. **Verify Consistency** - Ensures checksum matches first parse
3. **Check File Structure** - Verifies all expected files exist

## Prerequisites

### Required: Existing Backup in S3

**IMPORTANT**: This test requires an existing backup. Run the backup service test first:

```bash
./test/run_backup_service_test.sh
```

This will create a test backup that the restore service test can use.

### Required: MinIO or AWS S3

Same as backup service test:

#### Option 1: Local MinIO

```bash
# Start MinIO
minio server /tmp/minio-data

# Or with Docker
docker run -p 9000:9000 -p 9001:9001 \
  -e MINIO_ROOT_USER=minioadmin \
  -e MINIO_ROOT_PASSWORD=minioadmin \
  minio/minio server /data --console-address ":9001"
```

## Running the Test

### Method 1: Using Shell Script (Recommended)

```bash
# Default configuration
./test/run_restore_service_test.sh

# With custom S3 configuration
S3_ENDPOINT=https://s3.amazonaws.com \
S3_BUCKET=my-backup-bucket \
S3_ACCESS_KEY=AKIAXXXXXXXXXXXXXXXX \
S3_SECRET_KEY=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx \
S3_REGION=us-west-2 \
./test/run_restore_service_test.sh
```

### Method 2: Direct Execution

```bash
# Build
cd /path/to/rainbond-recovery
go build -o test_restore_service test/test_restore_service.go

# Run
S3_ENDPOINT=http://localhost:9000 \
S3_BUCKET=rainbond-backups \
S3_ACCESS_KEY=minioadmin \
S3_SECRET_KEY=minioadmin \
S3_REGION=us-east-1 \
./test_restore_service
```

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `S3_ENDPOINT` | Yes | `http://localhost:9000` | S3 endpoint URL |
| `S3_BUCKET` | Yes | `rainbond-backups` | S3 bucket name |
| `S3_ACCESS_KEY` | Yes | `minioadmin` | S3 access key |
| `S3_SECRET_KEY` | Yes | `minioadmin` | S3 secret key |
| `S3_REGION` | No | `us-east-1` | S3 region |

## Expected Output

```
=== Restore Service Test ===
=== Configuration ===
S3 Endpoint: http://localhost:9000
S3 Bucket: rainbond-backups

✓ S3 client created
✓ Database initialized

=== Listing Available Backups ===
Found 2 backup(s):
1. E2E Test Backup (backup-XXXXXXXX)
   Created: 2026-01-08 XX:XX:XX
   Size: X.XX MB
   S3 Path: backups/2026/01/backup-XXXXXXXX.tar.gz
2. Uploaded E2E Test Backup (backup-YYYYYYYY)
   Created: 2026-01-08 XX:XX:XX
   Size: X.XX MB
   S3 Path: backups/2026/01/backup-YYYYYYYY.tar.gz

Using backup for test: E2E Test Backup (backup-XXXXXXXX)
✓ Backup record created in database

=== Test 1: Download and Parse Backup from S3 ===
Downloading and parsing backup from S3: backup-XXXXXXXX
Backup storage path: backups/2026/01/backup-XXXXXXXX.tar.gz
Downloading backup to: /tmp/restore-test/backup-XXXXXXXX.tar.gz
Backup downloaded successfully
Parsing local backup file: /tmp/restore-test/backup-XXXXXXXX.tar.gz
Backup file format validated
Calculated checksum: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
Backup extracted to: /tmp/restore-test/backup-XXXXXXXX_extracted
✓ Manifest parsed: Version=1.0, BackupID=backup-XXXXXXXX
✓ Platform metadata read: XXXXX bytes
✓ K8s resources read: XXXX bytes
✓ Backup content validation passed
Backup content parsed successfully
✓ Backup integrity verified
Backup parsed successfully: backup-XXXXXXXX

=== Backup Content ===
✓ Manifest Version: 1.0
✓ Backup ID: backup-XXXXXXXX
✓ Backup Name: E2E Test Backup
✓ Backup Type: manual
✓ Backup Time: 2026-01-08 XX:XX:XX
✓ Checksum: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
✓ Backup Path: /tmp/restore-test/backup-XXXXXXXX_extracted

=== Statistics ===
✓ Tenant Count: 1
✓ App Count: 1
✓ Service Count: 2
✓ PVC Count: 0
✓ PV Count: 0
✓ Backup Size: XXXXX bytes (X.XX MB)

=== Content Details ===
✓ Metadata JSON: XXXXX bytes
✓ K8s Resources YAML: XXXX bytes

=== Validating Backup Integrity ===
✓ Backup integrity validated successfully

=== Test 2: Parse Local Backup File ===
Parsing local backup file: /tmp/restore-test/backup-XXXXXXXX.tar.gz
Backup file format validated
Calculated checksum: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
Backup extracted to: /tmp/restore-test/backup-XXXXXXXX_extracted
✓ Manifest parsed: Version=1.0, BackupID=backup-XXXXXXXX
✓ Platform metadata read: XXXXX bytes
✓ K8s resources read: XXXX bytes
✓ Backup content validation passed
Backup content parsed successfully
✓ Local backup parsed successfully
  Backup ID: backup-XXXXXXXX
  Backup Name: E2E Test Backup
  Checksum: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
✓ Checksums match between S3 and local parse

=== Backup File Structure ===
✓ manifest.json (XXX bytes)
✓ metadata/platform_metadata.json (XXXXX bytes)
✓ k8s-resources/pv-pvc.yaml (XXXX bytes)

=== Cleanup ===
Cleaning up backup directory: /tmp/restore-test/backup-XXXXXXXX_extracted
Cleaning up source file: /tmp/restore-test/backup-XXXXXXXX.tar.gz
✓ Local content cleaned up
Cleaning up backup directory: /tmp/restore-test/backup-XXXXXXXX_extracted
Cleaning up source file: /tmp/restore-test/backup-XXXXXXXX.tar.gz
✓ Backup content cleaned up

=== Test Summary ===
✓ Test 1: Download and Parse from S3 - PASSED
✓ Test 2: Parse Local Backup File - PASSED
✓ Backup Integrity Validation - PASSED
✓ Checksum Verification - PASSED

=== All Tests Passed ===

Cleanup:
  - Test database: /tmp/test_restore_service.db
```

## Verification Checklist

After running the test, verify:

- [ ] Test 1: S3 backup downloaded successfully
- [ ] Test 1: Backup extracted to temporary directory
- [ ] Test 1: Manifest parsed correctly
- [ ] Test 1: Metadata JSON read successfully
- [ ] Test 1: K8s resources YAML read successfully
- [ ] Test 1: Checksum calculated correctly
- [ ] Test 1: Integrity validation passed
- [ ] Test 2: Local backup parsed successfully
- [ ] Test 2: Checksums match between parses
- [ ] All expected files found in backup structure
- [ ] Cleanup completed successfully

## What Gets Tested

### RestoreService Methods

1. **ListAvailableBackups()**
   - Gets backups from S3 index
   - Returns list of available backups

2. **DownloadAndParseBackup()**
   - Downloads backup from S3
   - Extracts tar.gz
   - Parses content
   - Validates checksum

3. **ParseLocalBackup()**
   - Validates file format
   - Calculates checksum
   - Extracts archive
   - Parses content

4. **ValidateBackupIntegrity()**
   - Compares checksums
   - Ensures backup is not corrupted

5. **CleanupBackupContent()**
   - Removes extracted files
   - Removes downloaded archive

### File Operations

- **Download**: S3 → Local file
- **Extract**: tar.gz → directory
- **Parse**: Files → structured data
- **Validate**: Checksum verification
- **Cleanup**: Remove temporary files

## Inspecting Results

### View Downloaded Backup

Before cleanup runs, you can inspect:

```bash
# View extracted directory
ls -la /tmp/restore-test/backup-XXXXXXXX_extracted/

# View manifest
cat /tmp/restore-test/backup-XXXXXXXX_extracted/manifest.json | jq .

# View metadata
cat /tmp/restore-test/backup-XXXXXXXX_extracted/metadata/platform_metadata.json | jq .

# View K8s resources
cat /tmp/restore-test/backup-XXXXXXXX_extracted/k8s-resources/pv-pvc.yaml
```

### Manual Testing

You can also test manually:

```go
package main

import (
    "github.com/goodrain/rainbond-recovery/pkg/service"
    "github.com/goodrain/rainbond-recovery/pkg/storage"
)

func main() {
    // Create restore service
    s3Client, _ := storage.NewS3Client(s3Config)
    restoreService := service.NewRestoreService(service.RestoreServiceConfig{
        DB:       database,
        S3Client: s3Client,
        WorkDir:  "/tmp/restore",
    })

    // List backups
    backups, _ := restoreService.ListAvailableBackups()

    // Download and parse
    content, _ := restoreService.DownloadAndParseBackup(&service.DownloadAndParseBackupRequest{
        BackupID: "backup-12345678",
    })

    // Use content for restore
    // ...

    // Cleanup
    restoreService.CleanupBackupContent(content)
}
```

## Troubleshooting

### Error: "No backups found"

Run the backup service test first:
```bash
./test/run_backup_service_test.sh
```

### Error: "Failed to download backup from S3"

- Verify S3 is accessible: `curl http://localhost:9000`
- Check S3 credentials
- Verify backup exists: `mc ls local/rainbond-backups/backups/`

### Error: "Backup integrity check failed"

- Backup file may be corrupted
- Checksum in database doesn't match file
- Try downloading again

### Error: "Failed to extract backup"

- Backup file may be corrupted
- Not a valid tar.gz archive
- Check disk space in /tmp

### Warning: "platform_metadata.json not found"

- Normal if backup was created without metadata
- Test will continue with K8s resources only

## Performance Notes

- Download time depends on backup size and network speed
- Extraction typically takes 1-5 seconds
- Parsing is very fast (< 1 second)
- Checksum calculation time depends on file size

## Next Steps

After successful restore service test:

1. Implement metadata restore (task-4.2)
2. Implement K8s resource restore (task-4.3)
3. Integrate restore into HTTP API
4. Add restore validation
5. Implement rollback functionality

## Clean

up

```bash
# Remove test database
rm /tmp/test_restore_service.db

# Remove work directory
rm -rf /tmp/restore-test
```

## Integration with Backup Service

This restore service is designed to work seamlessly with the backup service:

```
Backup Service                    Restore Service
==============                    ===============
CreateBackup()                    ListAvailableBackups()
  ↓                                 ↓
PackageBackup()                   DownloadAndParseBackup()
  ↓                                 ↓
Upload to S3                      Download from S3
  ↓                                 ↓
Update Index                      Parse Content
                                    ↓
                                  Validate Integrity
                                    ↓
                                  Ready for Restore
```

The full workflow:
1. **Backup**: Create → Package → Upload → Index
2. **List**: Query Index → Show Available
3. **Restore**: Download → Parse → Validate → Restore
4. **Cleanup**: Remove Temporary Files

## Security Considerations

### Path Traversal Protection

The extract function includes path traversal protection:

```go
if !strings.HasPrefix(targetPath, filepath.Clean(extractPath)+string(os.PathSeparator)) {
    return fmt.Errorf("illegal file path in archive: %s", header.Name)
}
```

This prevents malicious archives from writing outside the extract directory.

### Checksum Validation

Always verify checksums to ensure:
- Backup integrity
- No corruption during transfer
- No tampering

### Temporary File Cleanup

The service automatically cleans up:
- Downloaded archives
- Extracted directories
- Prevents disk space exhaustion
