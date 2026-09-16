//go:build ignore
// +build ignore

package main

import (
	"fmt"
	"log"
	"os"

	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/sirupsen/logrus"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

func main() {
	// 设置日志级别
	logrus.SetLevel(logrus.InfoLevel)
	logrus.SetFormatter(&logrus.TextFormatter{
		FullTimestamp: true,
	})

	// 连接 Region 数据库
	regionDSN := "root:f0bd7b6b@tcp(14.103.232.255:30818)/region?charset=utf8mb4&parseTime=True&loc=Local"
	regionDB, err := gorm.Open(mysql.Open(regionDSN), &gorm.Config{})
	if err != nil {
		log.Fatalf("Failed to connect to Region DB: %v", err)
	}
	logrus.Info("Connected to Region database")

	// 连接 Console 数据库
	consoleDSN := "root:f0bd7b6b@tcp(14.103.232.255:30818)/console?charset=utf8mb4&parseTime=True&loc=Local"
	consoleDB, err := gorm.Open(mysql.Open(consoleDSN), &gorm.Config{})
	if err != nil {
		log.Fatalf("Failed to connect to Console DB: %v", err)
	}
	logrus.Info("Connected to Console database")

	// 创建元数据导出器
	exporter := service.NewMetadataExporter(regionDB, consoleDB)

	// 导出元数据并获取统计信息
	logrus.Info("Starting metadata export...")
	jsonData, stats, err := exporter.ExportToJSONWithStats()
	if err != nil {
		log.Fatalf("Failed to export metadata: %v", err)
	}

	// 显示统计信息
	fmt.Println("\n=== Export Statistics ===")
	fmt.Printf("Tenant count: %d\n", stats.TenantCount)
	fmt.Printf("Service count: %d\n", stats.ServiceCount)
	fmt.Printf("Application count: %d\n", stats.ApplicationCount)
	fmt.Printf("User count: %d\n", stats.UserCount)
	fmt.Printf("Total records: %d\n", stats.TotalRecords)

	// 保存到文件
	outputFile := "/tmp/metadata_export_test.json"
	if err := os.WriteFile(outputFile, jsonData, 0644); err != nil {
		log.Fatalf("Failed to write JSON file: %v", err)
	}

	fmt.Printf("\nMetadata exported to: %s\n", outputFile)
	fmt.Printf("File size: %d bytes (%.2f MB)\n", len(jsonData), float64(len(jsonData))/(1024*1024))

	// 显示JSON的前500个字符作为预览
	preview := string(jsonData)
	if len(preview) > 500 {
		preview = preview[:500] + "..."
	}
	fmt.Printf("\nJSON Preview:\n%s\n", preview)

	logrus.Info("Metadata export test completed successfully")
}
