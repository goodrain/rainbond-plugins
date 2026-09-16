package database

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/rainbond/rainbond-gpu/internal/config"
	"github.com/rainbond/rainbond-gpu/internal/models"
	"gorm.io/driver/mysql"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

var DB *gorm.DB

// Initialize initializes the database connection
func Initialize(cfg *config.Config) error {
	var dialector gorm.Dialector
	var err error

	switch cfg.Database.Type {
	case "mysql":
		dsn := fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=%s&parseTime=%t&loc=%s",
			cfg.Database.MySQL.User,
			cfg.Database.MySQL.Password,
			cfg.Database.MySQL.Host,
			cfg.Database.MySQL.Port,
			cfg.Database.MySQL.DBName,
			cfg.Database.MySQL.Charset,
			cfg.Database.MySQL.ParseTime,
			cfg.Database.MySQL.Loc,
		)
		dialector = mysql.Open(dsn)

	case "sqlite":
		// Create directory if not exists
		dbPath := cfg.Database.SQLite.Path
		dir := filepath.Dir(dbPath)
		if err := os.MkdirAll(dir, 0755); err != nil {
			return fmt.Errorf("failed to create database directory: %w", err)
		}
		dialector = sqlite.Open(dbPath)

	default:
		return fmt.Errorf("unsupported database type: %s", cfg.Database.Type)
	}

	DB, err = gorm.Open(dialector, &gorm.Config{
		Logger: logger.Default.LogMode(logger.Info),
	})
	if err != nil {
		return fmt.Errorf("failed to connect to database: %w", err)
	}

	// Auto migrate schemas here
	if err := autoMigrate(); err != nil {
		return fmt.Errorf("failed to auto migrate: %w", err)
	}

	return nil
}

// autoMigrate runs auto migration for all models
func autoMigrate() error {
	// Auto migrate all models
	return DB.AutoMigrate(
		&models.NamespaceGPUQuota{},
		&models.ComponentGPUConfig{},
	)
}

// GetDB returns the database instance
func GetDB() *gorm.DB {
	return DB
}
