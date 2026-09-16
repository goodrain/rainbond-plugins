//go:build ignore
// +build ignore

package main

import (
	"fmt"
	"log"

	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

func main() {
	dsn := "root:f0bd7b6b@tcp(14.103.232.255:30818)/?charset=utf8mb4&parseTime=True&loc=Local"
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	if err != nil {
		log.Fatalf("Failed to connect: %v", err)
	}

	// 列出所有数据库
	var databases []string
	db.Raw("SHOW DATABASES").Scan(&databases)
	fmt.Println("=== Databases ===")
	for _, dbName := range databases {
		fmt.Println(dbName)
	}

	// 查看 console 数据库的表
	fmt.Println("\n=== Console Database Tables ===")
	db.Exec("USE console")
	var consoleTables []string
	db.Raw("SHOW TABLES").Scan(&consoleTables)
	for _, table := range consoleTables {
		fmt.Println(table)
	}

	// 查看 region 数据库的表
	fmt.Println("\n=== Region Database Tables ===")
	db.Exec("USE region")
	var regionTables []string
	db.Raw("SHOW TABLES").Scan(&regionTables)
	for _, table := range regionTables {
		fmt.Println(table)
	}
}
