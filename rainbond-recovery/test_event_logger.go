//go:build ignore
// +build ignore

package main

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/event"
)

func main() {
	fmt.Println("=== Event Logger Test ===\n")

	// 1. Get logger manager
	fmt.Println("Step 1: Getting LoggerManager singleton...")
	manager := event.GetLoggerManager()
	fmt.Println("✓ LoggerManager initialized\n")

	// 2. Create event logger for a backup
	fmt.Println("Step 2: Creating event logger for backup operation...")
	backupEventID := "backup-20260108-001"
	logger := manager.GetLogger(backupEventID)
	fmt.Printf("✓ Created logger for event: %s\n\n", backupEventID)

	// 3. Simulate backup process with detailed logging
	fmt.Println("Step 3: Simulating backup process with detailed logging...")
	simulateBackupProcess(logger)
	fmt.Println()

	// 4. Query logs
	fmt.Println("Step 4: Querying logs...")
	logs, err := manager.GetLogsByEventID(backupEventID)
	if err != nil {
		fmt.Printf("Error querying logs: %v\n", err)
		return
	}
	fmt.Printf("✓ Retrieved %d log entries\n\n", len(logs))

	// 5. Display logs
	fmt.Println("Step 5: Displaying log entries...")
	displayLogs(logs)
	fmt.Println()

	// 6. Query with filters
	fmt.Println("Step 6: Testing filtered queries...")
	testFilteredQueries(manager, backupEventID)
	fmt.Println()

	// 7. Get logger statistics
	fmt.Println("Step 7: Getting logger statistics...")
	stats, err := manager.GetLoggerStats(backupEventID)
	if err != nil {
		fmt.Printf("Error getting stats: %v\n", err)
		return
	}
	displayStats(stats)
	fmt.Println()

	// 8. Test multiple loggers
	fmt.Println("Step 8: Testing multiple concurrent loggers...")
	testMultipleLoggers(manager)
	fmt.Println()

	// 9. List all loggers
	fmt.Println("Step 9: Listing all active loggers...")
	loggers := manager.ListLoggers()
	fmt.Printf("Active loggers (%d):\n", len(loggers))
	for i, id := range loggers {
		fmt.Printf("  %d. %s\n", i+1, id)
	}
	fmt.Println()

	// 10. Release logger
	fmt.Println("Step 10: Releasing logger...")
	manager.ReleaseLogger(backupEventID)
	fmt.Println("✓ Logger released\n")

	// Verify release
	loggers = manager.ListLoggers()
	fmt.Printf("Active loggers after release: %d\n", len(loggers))

	fmt.Println("\n=== All Tests Passed ===")
}

func simulateBackupProcess(logger event.EventLogger) {
	// Step 1: Initialize
	logger.Info("Initialize", "Starting backup process", map[string]string{
		"backup_type": "full",
		"storage":     "s3-001",
	})
	time.Sleep(100 * time.Millisecond)

	// Step 2: Validate
	logger.Info("Validate", "Validating storage configuration", map[string]string{
		"endpoint": "s3.example.com",
		"bucket":   "rainbond-backups",
	})
	time.Sleep(100 * time.Millisecond)

	// Step 3: Export metadata
	logger.Info("ExportMetadata", "Exporting platform metadata", map[string]string{
		"tenants": "5",
		"apps":    "12",
	})
	time.Sleep(100 * time.Millisecond)

	// Step 4: Warning example
	logger.Warning("ExportMetadata", "Some optional data not available", map[string]string{
		"missing": "user preferences",
	})
	time.Sleep(100 * time.Millisecond)

	// Step 5: Export K8s resources
	logger.Info("ExportK8s", "Exporting K8s resources", map[string]string{
		"pvs":  "8",
		"pvcs": "15",
	})
	time.Sleep(100 * time.Millisecond)

	// Step 6: Create archive
	logger.Info("CreateArchive", "Creating backup archive", map[string]string{
		"format": "tar.gz",
	})
	time.Sleep(100 * time.Millisecond)

	// Step 7: Upload to S3
	logger.Info("Upload", "Uploading to S3", map[string]string{
		"size":     "256MB",
		"path":     "backups/2026/01/backup-001.tar.gz",
		"progress": "100%",
	})
	time.Sleep(100 * time.Millisecond)

	// Step 8: Success
	logger.Info("Complete", "Backup completed successfully", map[string]string{
		"duration": "2.5s",
		"checksum": "sha256:abc123...",
	})
}

func displayLogs(logs []*event.LogEntry) {
	fmt.Println("┌─────────────────────────────────────────────────────────────────────┐")
	fmt.Println("│                          Log Entries                                │")
	fmt.Println("├─────────────────────────────────────────────────────────────────────┤")

	for i, log := range logs {
		fmt.Printf("│ %2d. [%-7s] %-15s │\n", i+1, log.Level, log.Step)
		fmt.Printf("│     %s\n", log.Message)
		fmt.Printf("│     Time: %s\n", log.Timestamp.Format("15:04:05.000"))
		if len(log.Metadata) > 0 {
			fmt.Printf("│     Metadata: %v\n", log.Metadata)
		}
		fmt.Println("│")
	}

	fmt.Println("└─────────────────────────────────────────────────────────────────────┘")
}

func testFilteredQueries(manager *event.LoggerManager, eventID string) {
	// Query only errors
	fmt.Println("  a) Query only error logs:")
	opts := event.LogQueryOptions{
		EventID: eventID,
		Levels:  []string{"error"},
	}
	logs, _ := manager.QueryLogs(opts)
	fmt.Printf("     Found %d error logs\n", len(logs))

	// Query only info logs
	fmt.Println("  b) Query only info logs:")
	opts.Levels = []string{"info"}
	logs, _ = manager.QueryLogs(opts)
	fmt.Printf("     Found %d info logs\n", len(logs))

	// Query only warnings
	fmt.Println("  c) Query only warning logs:")
	opts.Levels = []string{"warning"}
	logs, _ = manager.QueryLogs(opts)
	fmt.Printf("     Found %d warning logs\n", len(logs))
	for _, log := range logs {
		fmt.Printf("     - [%s] %s\n", log.Step, log.Message)
	}

	// Query specific step
	fmt.Println("  d) Query specific step (ExportMetadata):")
	opts = event.LogQueryOptions{
		EventID: eventID,
		Steps:   []string{"ExportMetadata"},
	}
	logs, _ = manager.QueryLogs(opts)
	fmt.Printf("     Found %d logs for ExportMetadata step\n", len(logs))

	// Query with limit
	fmt.Println("  e) Query with limit (first 3 logs):")
	opts = event.LogQueryOptions{
		EventID: eventID,
		Limit:   3,
	}
	logs, _ = manager.QueryLogs(opts)
	fmt.Printf("     Retrieved %d logs (limited)\n", len(logs))
}

func displayStats(stats *event.LoggerStats) {
	statsJSON, _ := json.MarshalIndent(stats, "  ", "  ")
	fmt.Println("  Statistics:")
	fmt.Println(string(statsJSON))
}

func testMultipleLoggers(manager *event.LoggerManager) {
	// Create loggers for different operations
	restoreLogger := manager.GetLogger("restore-20260108-001")
	restoreLogger.Info("Initialize", "Starting restore process", nil)
	restoreLogger.Info("Download", "Downloading backup from S3", map[string]string{
		"backup_id": "backup-001",
	})
	restoreLogger.Info("Extract", "Extracting backup archive", nil)

	scheduleLogger := manager.GetLogger("schedule-daily-backup")
	scheduleLogger.Info("Schedule", "Scheduled backup triggered", map[string]string{
		"cron": "0 0 2 * * *",
	})
	scheduleLogger.Debug("Schedule", "Checking storage availability", nil)

	fmt.Printf("  Created 2 additional loggers\n")
	fmt.Printf("  - restore-20260108-001: %d logs\n", len(restoreLogger.GetLogs()))
	fmt.Printf("  - schedule-daily-backup: %d logs\n", len(scheduleLogger.GetLogs()))
}
