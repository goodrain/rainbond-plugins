# RegionID Implementation for Multi-Cluster Support

## Overview
Implemented multi-cluster support by adding `region_id` and `target_region_id` fields to backup and restore operations. This allows the system to handle backups and restores for specific Rainbond clusters.

## Changes Made

### 1. API Layer (pkg/api/types.go)
- **CreateBackupRequest**: Added `RegionID string` field (required) - identifies which cluster to backup
- **BackupResponse**: Added `RegionID string` field - shows which cluster the backup is from
- **CreateRestoreRequest**: Added `TargetRegionID string` field (required) - identifies target cluster for restore
- **RestoreTaskResponse**: Added `TargetRegionID string` field - shows target cluster for restore

### 2. Model Layer (pkg/models/models.go)
- **Backup model**: Added `RegionID string` field with GORM tag `gorm:"column:region_id;size:64;index"`
- **RestoreTask model**: Added `TargetRegionID string` field with GORM tag `gorm:"column:target_region_id;size:64;index"`

### 3. Service Layer (pkg/service/backup_service.go)
- **CreateBackupRequest struct**:
  - Added `RegionID string` field
  - Removed `TenantIDs []string` field (full cluster backup only)
- **CreateBackup() method**: Updated to store `RegionID` in backup record

### 4. Handler Layer

#### pkg/api/backup_handler.go
- **CreateBackup()**: Extracts `req.RegionID` from API request
- **createAndExecuteBackup()**: Added `regionID` parameter and passes it to BackupService
- **toResponse()**: Includes `RegionID` in BackupResponse

#### pkg/api/restore_handler.go
- **CreateRestore()**: Stores `req.TargetRegionID` in RestoreTask record
- **toResponse()**: Includes `TargetRegionID` in RestoreTaskResponse

### 5. Database Migration (deploy/migration_add_region_id.sql)
Created SQL migration file to add:
- `region_id` column to `backups` table with index
- `target_region_id` column to `restore_tasks` table with index

## API Usage Examples

### Create Backup with RegionID
```bash
POST /api/backups
{
  "backup_name": "cluster-1-backup",
  "storage_id": "storage-001",
  "region_id": "abc123-region-uuid"
}
```

### Create Restore with TargetRegionID
```bash
POST /api/restores
{
  "backup_id": "backup-001",
  "target_region_id": "xyz789-region-uuid",
  "target_cluster_info": "Production Cluster 2"
}
```

## Database Migration

Run the migration script to add the new columns:
```bash
mysql -u user -p database_name < deploy/migration_add_region_id.sql
```

## Validation
- ✅ Code compiles successfully (`go build ./cmd/... ./pkg/...`)
- ✅ All API endpoints updated to handle region_id fields
- ✅ Database models updated with proper GORM tags
- ✅ Migration script created for database schema changes

## Future Work (Not Implemented Yet)

The following enhancements are planned but not yet implemented:
1. **Metadata Filtering**: Update `MetadataExporter` to filter Console database queries by `region_id`
   - Filter applications, teams, and users belonging to specific region
   - Ensure only relevant data is included in backups

2. **Restore Service**: Update restore logic to use `target_region_id` for proper data restoration to target cluster

3. **Validation**: Add validation to ensure region_id exists and is valid before creating backups

## Notes
- RegionID represents the cluster UUID from Rainbond
- All backups are now full cluster backups (no selective tenant backup)
- Both backup and restore operations require region identification for multi-cluster scenarios
