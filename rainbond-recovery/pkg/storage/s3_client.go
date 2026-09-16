package storage

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/credentials"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/aws/aws-sdk-go/service/s3/s3manager"
	"github.com/sirupsen/logrus"
)

// S3Client S3客户端封装
type S3Client struct {
	client   *s3.S3
	uploader *s3manager.Uploader
	bucket   string
	region   string
}

// S3Config S3配置
type S3Config struct {
	Endpoint  string
	Bucket    string
	AccessKey string
	SecretKey string
	Region    string
}

// NewS3Client 创建S3客户端
func NewS3Client(config S3Config) (*S3Client, error) {
	// 创建AWS配置
	awsConfig := &aws.Config{
		Region:      aws.String(config.Region),
		Credentials: credentials.NewStaticCredentials(config.AccessKey, config.SecretKey, ""),
	}

	// 如果有自定义endpoint（如MinIO），设置endpoint
	if config.Endpoint != "" {
		awsConfig.Endpoint = aws.String(config.Endpoint)
		awsConfig.S3ForcePathStyle = aws.Bool(true) // 使用路径风格（MinIO需要）
	}

	// 创建session
	sess, err := session.NewSession(awsConfig)
	if err != nil {
		return nil, fmt.Errorf("failed to create AWS session: %w", err)
	}

	// 创建S3客户端
	s3Client := s3.New(sess)

	// 创建上传器
	uploader := s3manager.NewUploader(sess)

	return &S3Client{
		client:   s3Client,
		uploader: uploader,
		bucket:   config.Bucket,
		region:   config.Region,
	}, nil
}

// UploadFile 上传文件到S3
func (c *S3Client) UploadFile(localPath, s3Key string) error {
	// 打开本地文件
	file, err := os.Open(localPath)
	if err != nil {
		return fmt.Errorf("failed to open file %s: %w", localPath, err)
	}
	defer file.Close()

	// 上传文件
	_, err = c.uploader.Upload(&s3manager.UploadInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(s3Key),
		Body:   file,
	})
	if err != nil {
		return fmt.Errorf("failed to upload file to S3: %w", err)
	}

	logrus.Infof("Uploaded file to s3://%s/%s", c.bucket, s3Key)
	return nil
}

// DownloadFile 从S3下载文件
func (c *S3Client) DownloadFile(s3Key, localPath string) error {
	// 创建本地文件
	file, err := os.Create(localPath)
	if err != nil {
		return fmt.Errorf("failed to create file %s: %w", localPath, err)
	}
	defer file.Close()

	// 下载文件
	downloader := s3manager.NewDownloaderWithClient(c.client)
	_, err = downloader.Download(file, &s3.GetObjectInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(s3Key),
	})
	if err != nil {
		return fmt.Errorf("failed to download file from S3: %w", err)
	}

	logrus.Infof("Downloaded file from s3://%s/%s to %s", c.bucket, s3Key, localPath)
	return nil
}

// GetObject 获取S3对象内容（作为字节）
func (c *S3Client) GetObject(s3Key string) ([]byte, error) {
	result, err := c.client.GetObject(&s3.GetObjectInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(s3Key),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to get object from S3: %w", err)
	}
	defer result.Body.Close()

	data, err := io.ReadAll(result.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read object body: %w", err)
	}

	return data, nil
}

// GetObjectStream 获取S3对象内容（作为流，用于大文件下载）
// 调用方负责关闭返回的 io.ReadCloser
func (c *S3Client) GetObjectStream(s3Key string) (io.ReadCloser, int64, error) {
	result, err := c.client.GetObject(&s3.GetObjectInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(s3Key),
	})
	if err != nil {
		return nil, 0, fmt.Errorf("failed to get object from S3: %w", err)
	}

	// 返回 Body 流和内容长度
	contentLength := int64(0)
	if result.ContentLength != nil {
		contentLength = *result.ContentLength
	}

	return result.Body, contentLength, nil
}

// PutObject 上传字节数据到S3
func (c *S3Client) PutObject(s3Key string, data []byte) error {
	_, err := c.client.PutObject(&s3.PutObjectInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(s3Key),
		Body:   bytes.NewReader(data),
	})
	if err != nil {
		return fmt.Errorf("failed to put object to S3: %w", err)
	}

	logrus.Debugf("Put object to s3://%s/%s", c.bucket, s3Key)
	return nil
}

// DeleteObject 删除S3对象
func (c *S3Client) DeleteObject(s3Key string) error {
	_, err := c.client.DeleteObject(&s3.DeleteObjectInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(s3Key),
	})
	if err != nil {
		return fmt.Errorf("failed to delete object from S3: %w", err)
	}

	logrus.Infof("Deleted object s3://%s/%s", c.bucket, s3Key)
	return nil
}

// ListObjects 列出S3对象
func (c *S3Client) ListObjects(prefix string) ([]*s3.Object, error) {
	result, err := c.client.ListObjectsV2(&s3.ListObjectsV2Input{
		Bucket: aws.String(c.bucket),
		Prefix: aws.String(prefix),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to list objects: %w", err)
	}

	return result.Contents, nil
}

// ObjectExists 检查对象是否存在
func (c *S3Client) ObjectExists(s3Key string) (bool, error) {
	_, err := c.client.HeadObject(&s3.HeadObjectInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(s3Key),
	})
	if err != nil {
		if strings.Contains(err.Error(), "NotFound") || strings.Contains(err.Error(), "404") {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// CreateBucket 创建存储桶
func (c *S3Client) CreateBucket() error {
	_, err := c.client.CreateBucket(&s3.CreateBucketInput{
		Bucket: aws.String(c.bucket),
	})
	if err != nil {
		return fmt.Errorf("failed to create bucket: %w", err)
	}

	logrus.Infof("Created bucket: %s", c.bucket)
	return nil
}

// BucketExists 检查存储桶是否存在
func (c *S3Client) BucketExists() (bool, error) {
	_, err := c.client.HeadBucket(&s3.HeadBucketInput{
		Bucket: aws.String(c.bucket),
	})
	if err != nil {
		if strings.Contains(err.Error(), "NotFound") || strings.Contains(err.Error(), "404") {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// BackupIndexEntry 备份索引条目
type BackupIndexEntry struct {
	BackupID         string    `json:"backup_id"`
	BackupName       string    `json:"backup_name"`
	BackupType       string    `json:"backup_type"`
	S3Path           string    `json:"s3_path"`
	BackupSize       int64     `json:"backup_size"`
	Checksum         string    `json:"checksum"`
	TenantCount      int64     `json:"tenant_count"`
	UserCount        int       `json:"user_count"`
	AppCount         int64     `json:"app_count"`
	ServiceCount     int64     `json:"service_count"`
	PVCCount         int       `json:"pvc_count"`
	PVCount          int       `json:"pv_count"`
	CreatedAt        time.Time `json:"created_at"`
}

// BackupIndex 备份索引文件结构
type BackupIndex struct {
	Version string              `json:"version"`
	Backups []*BackupIndexEntry `json:"backups"`
}

const (
	// BackupIndexFileName S3索引文件名
	BackupIndexFileName = "backup-index.json"
)

// GetBackupIndex 获取S3备份索引
func (c *S3Client) GetBackupIndex() (*BackupIndex, error) {
	// 检查索引文件是否存在
	exists, err := c.ObjectExists(BackupIndexFileName)
	if err != nil {
		return nil, err
	}

	// 如果不存在，返回空索引
	if !exists {
		logrus.Info("Backup index file does not exist, creating new index")
		return &BackupIndex{
			Version: "1.0",
			Backups: []*BackupIndexEntry{},
		}, nil
	}

	// 读取索引文件
	data, err := c.GetObject(BackupIndexFileName)
	if err != nil {
		return nil, fmt.Errorf("failed to get backup index: %w", err)
	}

	// 解析JSON
	var index BackupIndex
	if err := json.Unmarshal(data, &index); err != nil {
		return nil, fmt.Errorf("failed to unmarshal backup index: %w", err)
	}

	return &index, nil
}

// SaveBackupIndex 保存备份索引到S3
func (c *S3Client) SaveBackupIndex(index *BackupIndex) error {
	// 序列化为JSON
	data, err := json.MarshalIndent(index, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to marshal backup index: %w", err)
	}

	// 上传到S3
	if err := c.PutObject(BackupIndexFileName, data); err != nil {
		return fmt.Errorf("failed to save backup index: %w", err)
	}

	logrus.Infof("Saved backup index with %d entries", len(index.Backups))
	return nil
}

// UpdateBackupIndex 更新备份索引（添加或更新条目）
func (c *S3Client) UpdateBackupIndex(entry *BackupIndexEntry) error {
	// 获取现有索引
	index, err := c.GetBackupIndex()
	if err != nil {
		return err
	}

	// 检查是否已存在
	found := false
	for i, existing := range index.Backups {
		if existing.BackupID == entry.BackupID {
			// 更新现有条目
			index.Backups[i] = entry
			found = true
			break
		}
	}

	// 如果不存在，添加新条目
	if !found {
		index.Backups = append(index.Backups, entry)
	}

	// 保存索引
	return c.SaveBackupIndex(index)
}

// RemoveFromBackupIndex 从备份索引中移除条目
func (c *S3Client) RemoveFromBackupIndex(backupID string) error {
	// 获取现有索引
	index, err := c.GetBackupIndex()
	if err != nil {
		return err
	}

	// 查找并移除条目
	newBackups := []*BackupIndexEntry{}
	for _, entry := range index.Backups {
		if entry.BackupID != backupID {
			newBackups = append(newBackups, entry)
		}
	}

	index.Backups = newBackups

	// 保存索引
	return c.SaveBackupIndex(index)
}

// GetBackupsFromIndex 从索引获取所有备份
func (c *S3Client) GetBackupsFromIndex() ([]*BackupIndexEntry, error) {
	index, err := c.GetBackupIndex()
	if err != nil {
		return nil, err
	}

	return index.Backups, nil
}

// RebuildBackupIndex 重建备份索引（扫描S3中所有备份文件）
func (c *S3Client) RebuildBackupIndex(prefix string) error {
	logrus.Info("Rebuilding backup index from S3...")

	// 列出所有manifest.json文件
	objects, err := c.ListObjects(prefix)
	if err != nil {
		return err
	}

	newIndex := &BackupIndex{
		Version: "1.0",
		Backups: []*BackupIndexEntry{},
	}

	// 扫描所有备份
	for _, obj := range objects {
		key := *obj.Key
		// 只处理manifest.json文件
		if !strings.HasSuffix(key, "/manifest.json") {
			continue
		}

		// 读取manifest
		data, err := c.GetObject(key)
		if err != nil {
			logrus.Warnf("Failed to read manifest %s: %v", key, err)
			continue
		}

		// 解析manifest
		var manifest map[string]interface{}
		if err := json.Unmarshal(data, &manifest); err != nil {
			logrus.Warnf("Failed to unmarshal manifest %s: %v", key, err)
			continue
		}

		// 提取备份信息
		backupID, _ := manifest["backup_id"].(string)
		backupName, _ := manifest["backup_name"].(string)
		backupType, _ := manifest["backup_type"].(string)

		if backupID == "" {
			continue
		}

		// 查找对应的备份包文件（.tar.gz）
		backupDir := strings.TrimSuffix(key, "/manifest.json")
		tarGzKey := backupDir + ".tar.gz"

		// 获取备份包大小
		var backupSize int64
		if headResult, err := c.client.HeadObject(&s3.HeadObjectInput{
			Bucket: aws.String(c.bucket),
			Key:    aws.String(tarGzKey),
		}); err == nil {
			backupSize = *headResult.ContentLength
		}

		// 创建索引条目
		entry := &BackupIndexEntry{
			BackupID:   backupID,
			BackupName: backupName,
			BackupType: backupType,
			S3Path:     tarGzKey,
			BackupSize: backupSize,
			CreatedAt:  *obj.LastModified,
		}

		newIndex.Backups = append(newIndex.Backups, entry)
	}

	// 保存重建的索引
	if err := c.SaveBackupIndex(newIndex); err != nil {
		return err
	}

	logrus.Infof("Rebuilt backup index with %d entries", len(newIndex.Backups))
	return nil
}
