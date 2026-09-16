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
	regionDSN := "root:f0bd7b6b@tcp(14.103.232.255:30818)/region?charset=utf8mb4&parseTime=True&loc=Local"
	regionDB, err := gorm.Open(mysql.Open(regionDSN), &gorm.Config{})
	if err != nil {
		log.Fatalf("Failed to connect to region DB: %v", err)
	}

	consoleDSN := "root:f0bd7b6b@tcp(14.103.232.255:30818)/console?charset=utf8mb4&parseTime=True&loc=Local"
	consoleDB, err := gorm.Open(mysql.Open(consoleDSN), &gorm.Config{})
	if err != nil {
		log.Fatalf("Failed to connect to console DB: %v", err)
	}

	// 查看 Region 数据库中的租户数量
	var tenantCount int64
	regionDB.Table("tenants").Count(&tenantCount)
	fmt.Printf("=== Region Database ===\n")
	fmt.Printf("Tenant count: %d\n", tenantCount)

	// 查看前3个租户
	var tenants []map[string]interface{}
	regionDB.Table("tenants").Limit(3).Find(&tenants)
	for _, t := range tenants {
		fmt.Printf("  - Tenant: uuid=%v, name=%v\n", t["uuid"], t["name"])
	}

	// 查看服务数量
	var serviceCount int64
	regionDB.Table("tenant_services").Count(&serviceCount)
	fmt.Printf("\nService count: %d\n", serviceCount)

	// 查看前3个服务
	var services []map[string]interface{}
	regionDB.Table("tenant_services").Limit(3).Find(&services)
	for _, s := range services {
		fmt.Printf("  - Service: service_id=%v, service_alias=%v, tenant_id=%v\n",
			s["service_id"], s["service_alias"], s["tenant_id"])
	}

	// 查看应用数量
	var appCount int64
	regionDB.Table("applications").Count(&appCount)
	fmt.Printf("\nApplication count: %d\n", appCount)

	// 查看 Console 数据库
	fmt.Printf("\n=== Console Database ===\n")

	// 查看用户数量
	var userCount int64
	consoleDB.Table("auth_user").Count(&userCount)
	fmt.Printf("User count: %d\n", userCount)

	// 查看租户信息数量
	var tenantInfoCount int64
	consoleDB.Table("tenant_info").Count(&tenantInfoCount)
	fmt.Printf("Tenant info count: %d\n", tenantInfoCount)

	// 查看前3个租户信息
	var tenantInfos []map[string]interface{}
	consoleDB.Table("tenant_info").Limit(3).Find(&tenantInfos)
	for _, ti := range tenantInfos {
		fmt.Printf("  - TenantInfo: tenant_id=%v, tenant_name=%v\n",
			ti["tenant_id"], ti["tenant_name"])
	}

	// 查看企业数量
	var enterpriseCount int64
	consoleDB.Table("tenant_enterprise").Count(&enterpriseCount)
	fmt.Printf("\nEnterprise count: %d\n", enterpriseCount)
}
