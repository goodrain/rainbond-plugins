-- 添加 checksum 字段到 backups 表
-- 执行前请备份数据库

USE your_database_name;  -- 修改为你的数据库名

-- 添加 checksum 字段（如果不存在）
ALTER TABLE backups
ADD COLUMN IF NOT EXISTS checksum VARCHAR(128) COMMENT '备份文件SHA256校验和';

-- 验证字段已添加
DESCRIBE backups;
