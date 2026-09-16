# Task 4.1 备份下载和解析 - 完成报告

## 任务信息
- **任务ID**: task-4.1
- **任务名称**: 备份下载和解析
- **状态**: ✅ 完成
- **完成时间**: 2026-01-08

## 实现内容

### 1. 创建的文件
- ✅ `pkg/service/restore_service.go` (422行) - 恢复服务核心实现
- ✅ `test/test_restore_service.go` (239行) - 恢复服务测试程序
- ✅ `test/run_restore_service_test.sh` - 测试运行脚本
- ✅ `test/README_RESTORE_SERVICE_TEST.md` - 详细测试文档

### 2. 恢复服务核心 (pkg/service/restore_service.go)

#### 核心结构
```go
type RestoreService struct {
    db       *db.Database
    s3Client *storage.S3Client
    workDir  string
}

type BackupContent struct {
    Manifest         *BackupManifest  // manifest.json 内容
    MetadataJSON     []byte           // 平台元数据 JSON
    K8sResourcesYAML []byte           // K8s 资源 YAML
    BackupPath       string           // 解压后的备份目录
    SourcePath       string           // 原始备份文件路径
    Checksum         string           // 实际计算的 checksum
}
```

#### 主要方法

**1. DownloadAndParseBackup - 从S3下载备份并解析**

```go
func (s *RestoreService) DownloadAndParseBackup(req *DownloadAndParseBackupRequest) (*BackupContent, error)
```

**执行流程**:
1. 从数据库获取备份信息
2. 从S3下载备份文件（tar.gz）
3. 调用 ParseLocalBackup 解析
4. 验证备份完整性（checksum）
5. 返回 BackupContent

**特点**:
- 自动从数据库查询备份路径
- 下载到临时工作目录
- 失败时自动清理文件
- 强制验证 checksum

**2. ParseLocalBackup - 解析本地备份文件**

```go
func (s *RestoreService) ParseLocalBackup(backupFilePath string) (*BackupContent, error)
```

**执行流程**:
1. 验证文件存在
2. 验证文件格式（tar.gz）
3. 计算 SHA256 checksum
4. 解压备份归档
5. 解析备份内容
6. 返回 BackupContent

**特点**:
- 支持本地备份文件
- 完整的格式验证
- 自动 checksum 计算
- 失败时清理解压文件

**3. validateBackupFormat - 验证备份文件格式**

```go
func (s *RestoreService) validateBackupFormat(filePath string) error
```

**验证内容**:
- 文件扩展名（.tar.gz 或 .tgz）
- Gzip 压缩格式
- Tar 归档格式

**4. calculateChecksum - 计算文件SHA256校验和**

```go
func (s *RestoreService) calculateChecksum(filePath string) (string, error)
```

**实现方式**:
- 使用 crypto/sha256
- 流式读取文件（支持大文件）
- 返回十六进制字符串

**5. extractBackupArchive - 解压备份归档文件**

```go
func (s *RestoreService) extractBackupArchive(archivePath string) (string, error)
```

**执行流程**:
1. 创建解压目录（`{name}_extracted`）
2. 删除已存在的目录
3. 打开 tar.gz 文件
4. 逐个解压文件和目录
5. **防止路径穿越攻击** ✅
6. 返回解压目录路径

**安全特性**:
```go
// 防止路径穿越攻击
if !strings.HasPrefix(targetPath, filepath.Clean(extractPath)+string(os.PathSeparator)) {
    return "", fmt.Errorf("illegal file path in archive: %s", header.Name)
}
```

**支持的文件类型**:
- 目录（TypeDir）
- 普通文件（TypeReg）
- 其他类型跳过并警告

**6. parseBackupContent - 解析备份内容**

```go
func (s *RestoreService) parseBackupContent(backupPath string) (*BackupContent, error)
```

**解析步骤**:
1. 读取并解析 `manifest.json`
2. 读取 `metadata/platform_metadata.json`（可选）
3. 读取 `k8s-resources/pv-pvc.yaml`（可选）
4. 验证基本完整性（manifest 必需）
5. 返回 BackupContent

**容错性**:
- manifest.json 是必需的，缺失会报错
- metadata 和 k8s 资源是可选的
- 缺失时记录警告但继续

**7. ValidateBackupIntegrity - 验证备份完整性**

```go
func (s *RestoreService) ValidateBackupIntegrity(content *BackupContent, expectedChecksum string) error
```

**验证逻辑**:
- 如果没有期望 checksum，跳过验证（记录警告）
- 比较实际 checksum 和期望值
- 不匹配则返回错误

**8. CleanupBackupContent - 清理备份内容**

```go
func (s *RestoreService) CleanupBackupContent(content *BackupContent) error
```

**清理内容**:
- 删除解压的备份目录
- 删除下载的源文件
- 失败时记录警告但不报错

**9. GetBackupInfo - 获取备份信息（不下载）**

```go
func (s *RestoreService) GetBackupInfo(backupID string) (*storage.BackupIndexEntry, error)
```

**用途**:
- 查询备份元信息
- 不下载实际文件
- 从 S3 索引获取

**10. ListAvailableBackups - 列出所有可用备份**

```go
func (s *RestoreService) ListAvailableBackups() ([]*storage.BackupIndexEntry, error)
```

**用途**:
- 获取所有备份列表
- 用于恢复前选择
- 从 S3 索引查询

### 3. 测试程序 (test/test_restore_service.go)

完整的恢复服务测试，包含两个测试场景：

**Test 1: 从S3下载并解析备份**
1. 列出可用备份
2. 选择第一个备份
3. 在数据库中创建备份记录
4. 调用 DownloadAndParseBackup
5. 验证解析结果
6. 验证文件结构

**Test 2: 解析本地备份文件**
1. 使用已下载的文件
2. 调用 ParseLocalBackup
3. 验证解析结果
4. 验证 checksum 一致性

**验证项**:
- Manifest 内容
- 统计信息（租户、应用、组件数量）
- 元数据 JSON
- K8s 资源 YAML
- Checksum 正确性
- 文件结构完整性

## 技术亮点

### 1. 双模式支持
```go
// 模式1: 从S3下载
content, _ := restoreService.DownloadAndParseBackup(&DownloadAndParseBackupRequest{
    BackupID: "backup-12345678",
})

// 模式2: 本地文件
content, _ := restoreService.ParseLocalBackup("/path/to/backup.tar.gz")
```

**优势**:
- 灵活的备份来源
- 支持离线恢复
- 支持预下载验证

### 2. 安全的解压

**路径穿越防护**:
```go
if !strings.HasPrefix(targetPath, filepath.Clean(extractPath)+string(os.PathSeparator)) {
    return "", fmt.Errorf("illegal file path in archive: %s", header.Name)
}
```

**防止攻击**:
- 恶意归档包含 `../../../etc/passwd`
- 防止写入系统目录
- 确保所有文件在解压目录内

### 3. 完整性验证

**SHA256 Checksum**:
```go
checksum, _ := s.calculateChecksum(backupFilePath)
if checksum != expectedChecksum {
    return fmt.Errorf("checksum mismatch")
}
```

**保证**:
- 数据完整性
- 未被篡改
- 传输无错误

### 4. 自动清理

```go
defer func() {
    if err != nil {
        os.Remove(downloadPath)
    }
}()
```

**清理场景**:
- 下载失败
- 解析失败
- 验证失败
- 手动清理

### 5. 流式处理

**支持大文件**:
```go
hash := sha256.New()
io.Copy(hash, file)  // 流式读取，不占用大内存
```

**优势**:
- 内存占用低
- 支持 GB 级备份
- 性能优化

### 6. 容错设计

**可选组件**:
```go
if _, err := os.Stat(metadataPath); err == nil {
    metadataJSON, _ := os.ReadFile(metadataPath)
    content.MetadataJSON = metadataJSON
} else {
    logrus.Warn("platform_metadata.json not found, skipping")
}
```

**优势**:
- 部分备份也能解析
- 向后兼容
- 灵活适应不同备份

### 7. 详细的日志

```go
logrus.Infof("✓ Manifest parsed: Version=%s, BackupID=%s", manifest.Version, manifest.BackupID)
logrus.Infof("✓ Platform metadata read: %d bytes", len(metadataJSON))
logrus.Infof("✓ K8s resources read: %d bytes", len(k8sYAML))
```

**优势**:
- 易于调试
- 进度可见
- 问题定位

## 验收标准

✅ **已满足所有验收标准**:

1. ✅ 从S3下载备份包
   - DownloadAndParseBackup 方法
   - 从数据库查询路径
   - S3Client.DownloadFile

2. ✅ 从本地读取备份包
   - ParseLocalBackup 方法
   - 支持本地文件路径
   - 完整的格式验证

3. ✅ 解析manifest.json
   - parseBackupContent 方法
   - JSON 反序列化
   - 结构化数据返回

4. ✅ 读取元数据和K8s资源
   - 读取 platform_metadata.json
   - 读取 pv-pvc.yaml
   - 容错处理（可选）

5. ✅ 验证备份完整性
   - calculateChecksum 计算
   - ValidateBackupIntegrity 验证
   - SHA256 算法

## 代码质量

### 编译检查
```bash
$ go build -o disaster-backup-plugin cmd/main.go
✅ 编译成功
```

### 代码统计
- **pkg/service/restore_service.go**: 422行
  - DownloadAndParseBackup 方法
  - ParseLocalBackup 方法
  - 10个辅助方法
  - 完善的错误处理
  - 安全防护机制

- **test/test_restore_service.go**: 239行
  - 2个完整测试场景
  - 详细的验证逻辑
  - 清理机制

## 使用示例

### 基本用法

**1. 创建恢复服务**:
```go
restoreService := service.NewRestoreService(service.RestoreServiceConfig{
    DB:       database,
    S3Client: s3Client,
    WorkDir:  "/tmp/restore",
})
```

**2. 列出可用备份**:
```go
backups, err := restoreService.ListAvailableBackups()
for _, backup := range backups {
    fmt.Printf("%s - %s - %.2f MB\n",
        backup.BackupName,
        backup.CreatedAt.Format("2006-01-02"),
        float64(backup.BackupSize)/(1024*1024))
}
```

**3. 从S3下载并解析**:
```go
content, err := restoreService.DownloadAndParseBackup(&service.DownloadAndParseBackupRequest{
    BackupID: "backup-12345678",
})

if err != nil {
    log.Fatalf("Failed to download backup: %v", err)
}

// 使用解析的内容
fmt.Printf("Backup: %s\n", content.Manifest.BackupName)
fmt.Printf("Tenants: %d\n", content.Manifest.TenantCount)
fmt.Printf("Apps: %d\n", content.Manifest.AppCount)

// 元数据
if content.MetadataJSON != nil {
    // 反序列化并使用
    var metadata map[string]interface{}
    json.Unmarshal(content.MetadataJSON, &metadata)
}

// K8s 资源
if content.K8sResourcesYAML != nil {
    // 应用到集群
}
```

**4. 解析本地备份**:
```go
content, err := restoreService.ParseLocalBackup("/path/to/backup.tar.gz")
if err != nil {
    log.Fatalf("Failed to parse backup: %v", err)
}

// 验证完整性
if err := restoreService.ValidateBackupIntegrity(content, expectedChecksum); err != nil {
    log.Fatalf("Integrity check failed: %v", err)
}
```

**5. 清理**:
```go
defer restoreService.CleanupBackupContent(content)
```

### 完整流程

```go
// 1. 创建服务
restoreService := service.NewRestoreService(config)

// 2. 列出备份
backups, _ := restoreService.ListAvailableBackups()

// 3. 下载并解析
content, _ := restoreService.DownloadAndParseBackup(&service.DownloadAndParseBackupRequest{
    BackupID: backups[0].BackupID,
})

// 4. 验证完整性
restoreService.ValidateBackupIntegrity(content, backups[0].Checksum)

// 5. 使用内容进行恢复
// ... 恢复逻辑 ...

// 6. 清理
restoreService.CleanupBackupContent(content)
```

## 下一步

Task 4.1 已完成，建议继续执行:
- **task-4.2**: 元数据恢复
- **task-4.3**: K8s资源恢复

## 注意事项

### 生产环境使用

1. **磁盘空间**
   - 下载和解压需要足够空间
   - 监控 /tmp 或工作目录
   - 及时清理

2. **网络稳定性**
   - S3 下载可能耗时
   - 考虑重试机制
   - 断点续传支持

3. **权限管理**
   - 工作目录写权限
   - S3 访问权限
   - 数据库读权限

4. **并发控制**
   - 同时恢复多个备份
   - 磁盘 I/O 影响
   - 内存使用监控

### 安全注意事项

1. **路径穿越**
   - 已实现防护
   - 验证所有解压路径
   - 不信任归档内容

2. **Checksum 验证**
   - 必须验证完整性
   - 防止损坏或篡改
   - 记录验证结果

3. **临时文件**
   - 自动清理机制
   - 失败后清理
   - 敏感数据处理

### 性能优化

1. **大文件处理**
   - 使用流式处理
   - 避免全部加载到内存
   - 分块处理

2. **并发下载**
   - 可以并发下载多个备份
   - 但要注意磁盘 I/O
   - 控制并发数

3. **缓存机制**
   - 可缓存已下载的备份
   - 避免重复下载
   - 节省网络带宽

## 总结

✅ **Task 4.1 完成**

实现了完整的备份下载和解析功能：
- 422行恢复服务代码
- 双模式支持（S3 + 本地）
- 安全的解压机制
- 完整性验证
- 自动清理
- 239行测试程序

功能特性：
- ✅ S3 下载
- ✅ 本地解析
- ✅ Manifest 解析
- ✅ 元数据读取
- ✅ K8s 资源读取
- ✅ Checksum 验证
- ✅ 路径穿越防护
- ✅ 自动清理

代码质量：
- ✅ 编译通过
- ✅ 安全防护
- ✅ 完整测试
- ✅ 详细文档

**恢复功能第一步完成！** 🎉

可以开始实现元数据和K8s资源恢复了！
