package utils

import (
	"fmt"
	"os"
	"path/filepath"
	"time"

	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

var DB *gorm.DB

// InitDatabase initializes the database connection
func InitDatabase(config *Config) (*gorm.DB, error) {
	var dialector gorm.Dialector

	switch config.Database.Driver {
	case "sqlite", "sqlite3":
		dbPath := config.Database.Database
		if dbPath == "" {
			dbPath = "./data/rbd_pipeline.db"
		}

		// Create directory if it doesn't exist
		dbDir := filepath.Dir(dbPath)
		if err := os.MkdirAll(dbDir, 0755); err != nil {
			return nil, fmt.Errorf("failed to create database directory: %w", err)
		}

		dialector = sqlite.Open(dbPath)
		Logger.Infof("Using SQLite database: %s", dbPath)

	case "mysql":
		dsn := config.GetDatabaseDSN()
		dialector = mysql.Open(dsn)
		Logger.Infof("Using MySQL database: %s@%s:%d/%s",
			config.Database.Username, config.Database.Host, config.Database.Port, config.Database.Database)

	case "postgres", "postgresql":
		dsn := config.GetDatabaseDSN()
		dialector = postgres.Open(dsn)
		Logger.Infof("Using PostgreSQL database: %s@%s:%d/%s",
			config.Database.Username, config.Database.Host, config.Database.Port, config.Database.Database)

	default:
		return nil, fmt.Errorf("unsupported database driver: %s (supported: sqlite, mysql, postgres)", config.Database.Driver)
	}

	// Configure GORM logger
	gormLogger := logger.Default
	if config.Log.Level == "debug" {
		gormLogger = logger.Default.LogMode(logger.Info)
	} else {
		gormLogger = logger.Default.LogMode(logger.Silent)
	}

	db, err := gorm.Open(dialector, &gorm.Config{
		Logger: gormLogger,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to connect to database: %w", err)
	}

	// Set connection pool settings (not applicable for SQLite but won't cause error)
	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("failed to get database instance: %w", err)
	}

	if config.Database.Driver != "sqlite" && config.Database.Driver != "sqlite3" {
		sqlDB.SetMaxIdleConns(config.Database.MaxIdleConns)
		sqlDB.SetMaxOpenConns(config.Database.MaxOpenConns)
		sqlDB.SetConnMaxLifetime(time.Duration(config.Database.ConnMaxLifetime) * time.Second)
	}

	DB = db
	Logger.Info("Database connected successfully")

	return db, nil
}
