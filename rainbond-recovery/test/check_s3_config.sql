-- 查看 S3 存储配置
SELECT
    storage_id,
    storage_name,
    endpoint,
    bucket,
    access_key,
    LENGTH(secret_key) as secret_key_length,
    region,
    is_default,
    enabled,
    created_at
FROM s3_storages
WHERE enabled = true
ORDER BY is_default DESC, created_at DESC;

-- 检查是否有备份记录关联到这个存储
SELECT
    s.storage_id,
    s.storage_name,
    COUNT(b.id) as backup_count
FROM s3_storages s
LEFT JOIN backups b ON s.storage_id = b.storage_id
WHERE s.enabled = true
GROUP BY s.storage_id, s.storage_name;
