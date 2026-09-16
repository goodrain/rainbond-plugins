#!/bin/bash
# 环境变量配置测试脚本

echo "========================================="
echo "测试1: 使用环境变量配置"
echo "========================================="
HTTP_PORT=18080 \
UPLOAD_DIR=/tmp/backups \
PLUGIN_DB_HOST=14.103.232.255 \
PLUGIN_DB_PORT=32723 \
PLUGIN_DB_USER=root \
PLUGIN_DB_PASSWORD=52c6a7f2 \
PLUGIN_DB_NAME=mysql \
./disaster-backup-plugin &

SERVER_PID=$!
sleep 3
echo "测试健康检查..."
curl -s http://localhost:18080/health
echo ""
kill $SERVER_PID 2>/dev/null
sleep 1

echo ""
echo "========================================="
echo "测试2: 使用命令行参数配置"
echo "========================================="
./disaster-backup-plugin \
  --port=19080 \
  --upload-dir=/tmp/backups \
  --plugin-db-host=14.103.232.255 \
  --plugin-db-port=32723 \
  --plugin-db-user=root \
  --plugin-db-password=52c6a7f2 \
  --plugin-db-name=mysql &

SERVER_PID=$!
sleep 3
echo "测试健康检查..."
curl -s http://localhost:19080/health
echo ""
kill $SERVER_PID 2>/dev/null
sleep 1

echo ""
echo "========================================="
echo "测试3: 使用DSN字符串配置"
echo "========================================="
./disaster-backup-plugin \
  --port=20080 \
  --upload-dir=/tmp/backups \
  --plugin-db-dsn="root:52c6a7f2@tcp(14.103.232.255:32723)/mysql?charset=utf8mb4&parseTime=True&loc=Local" &

SERVER_PID=$!
sleep 3
echo "测试健康检查..."
curl -s http://localhost:20080/health
echo ""
kill $SERVER_PID 2>/dev/null
sleep 1

echo ""
echo "========================================="
echo "测试4: 优先级测试（命令行 > 环境变量）"
echo "========================================="
HTTP_PORT=18080 ./disaster-backup-plugin --port=21080 --upload-dir=/tmp/backups &
SERVER_PID=$!
sleep 3
echo "测试健康检查（应该在21080端口，不是18080）..."
curl -s http://localhost:21080/health
echo ""
kill $SERVER_PID 2>/dev/null
sleep 1

echo ""
echo "========================================="
echo "测试5: 无数据库配置（使用SQLite内存数据库）"
echo "========================================="
HTTP_PORT=22080 UPLOAD_DIR=/tmp/backups ./disaster-backup-plugin &
SERVER_PID=$!
sleep 2
echo "测试健康检查..."
curl -s http://localhost:22080/health
echo ""
kill $SERVER_PID 2>/dev/null

echo ""
echo "所有测试完成！"
