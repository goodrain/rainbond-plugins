//go:build ignore
// +build ignore

package main

import (
	"bytes"
	"fmt"
	"os"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/awserr"
	"github.com/aws/aws-sdk-go/aws/credentials"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/s3"
)

func main() {
	// 从环境变量或命令行参数读取配置
	endpoint := os.Getenv("S3_ENDPOINT")
	bucket := os.Getenv("S3_BUCKET")
	accessKey := os.Getenv("S3_ACCESS_KEY")
	secretKey := os.Getenv("S3_SECRET_KEY")
	region := os.Getenv("S3_REGION")

	if endpoint == "" || bucket == "" || accessKey == "" || secretKey == "" {
		fmt.Println("Usage: Set environment variables:")
		fmt.Println("  S3_ENDPOINT    - S3 endpoint URL")
		fmt.Println("  S3_BUCKET      - S3 bucket name")
		fmt.Println("  S3_ACCESS_KEY  - S3 access key")
		fmt.Println("  S3_SECRET_KEY  - S3 secret key")
		fmt.Println("  S3_REGION      - S3 region (optional, default: us-east-1)")
		os.Exit(1)
	}

	if region == "" {
		region = "us-east-1"
	}

	fmt.Println("=== S3 Permission Diagnostic Tool ===")
	fmt.Printf("Endpoint: %s\n", endpoint)
	fmt.Printf("Bucket: %s\n", bucket)
	fmt.Printf("Region: %s\n", region)
	fmt.Printf("AccessKey: %s...\n", accessKey[:min(8, len(accessKey))])
	fmt.Println()

	// 创建 AWS 配置
	awsConfig := &aws.Config{
		Region:           aws.String(region),
		Credentials:      credentials.NewStaticCredentials(accessKey, secretKey, ""),
		Endpoint:         aws.String(endpoint),
		S3ForcePathStyle: aws.Bool(true),
	}

	// 创建 session
	sess, err := session.NewSession(awsConfig)
	if err != nil {
		fmt.Printf("❌ Failed to create AWS session: %v\n", err)
		os.Exit(1)
	}
	fmt.Println("✅ AWS session created successfully")

	// 创建 S3 客户端
	s3Client := s3.New(sess)

	// 测试 1: HeadBucket (检查 bucket 是否存在及是否有访问权限)
	fmt.Println("\n--- Test 1: HeadBucket ---")
	_, err = s3Client.HeadBucket(&s3.HeadBucketInput{
		Bucket: aws.String(bucket),
	})
	if err != nil {
		printS3Error("HeadBucket", err)
	} else {
		fmt.Println("✅ HeadBucket succeeded - bucket exists and accessible")
	}

	// 测试 2: ListObjectsV2 (列出对象)
	fmt.Println("\n--- Test 2: ListObjectsV2 ---")
	listResult, err := s3Client.ListObjectsV2(&s3.ListObjectsV2Input{
		Bucket:  aws.String(bucket),
		MaxKeys: aws.Int64(10),
	})
	if err != nil {
		printS3Error("ListObjectsV2", err)
	} else {
		fmt.Printf("✅ ListObjectsV2 succeeded - found %d objects\n", len(listResult.Contents))
		for i, obj := range listResult.Contents {
			if i >= 5 {
				fmt.Printf("   ... and %d more\n", len(listResult.Contents)-5)
				break
			}
			fmt.Printf("   - %s (size: %d bytes)\n", *obj.Key, *obj.Size)
		}
	}

	// 测试 3: GetObject (读取 backup-index.json)
	fmt.Println("\n--- Test 3: GetObject (backup-index.json) ---")
	_, err = s3Client.GetObject(&s3.GetObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String("backup-index.json"),
	})
	if err != nil {
		printS3Error("GetObject", err)
	} else {
		fmt.Println("✅ GetObject succeeded - backup-index.json is readable")
	}

	// 测试 4: PutObject (测试写入权限)
	fmt.Println("\n--- Test 4: PutObject (test file) ---")
	testKey := "test-permissions.txt"
	_, err = s3Client.PutObject(&s3.PutObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(testKey),
		Body:   aws.ReadSeekCloser(bytes.NewReader([]byte("test"))),
	})
	if err != nil {
		printS3Error("PutObject", err)
	} else {
		fmt.Println("✅ PutObject succeeded - write permission OK")
		// 清理测试文件
		s3Client.DeleteObject(&s3.DeleteObjectInput{
			Bucket: aws.String(bucket),
			Key:    aws.String(testKey),
		})
	}

	fmt.Println("\n=== Diagnostic Complete ===")
}

func printS3Error(operation string, err error) {
	fmt.Printf("❌ %s failed: %v\n", operation, err)
	if awsErr, ok := err.(awserr.Error); ok {
		fmt.Printf("   Error Code: %s\n", awsErr.Code())
		fmt.Printf("   Error Message: %s\n", awsErr.Message())

		// 提供具体建议
		switch awsErr.Code() {
		case "AccessDenied", "Forbidden":
			fmt.Println("   💡 Suggestion: Check IAM permissions and bucket policy")
			fmt.Println("      Required permissions: s3:HeadBucket, s3:ListBucket, s3:GetObject")
		case "InvalidAccessKeyId":
			fmt.Println("   💡 Suggestion: Access Key is incorrect")
		case "SignatureDoesNotMatch":
			fmt.Println("   💡 Suggestion: Secret Key is incorrect")
		case "NoSuchBucket":
			fmt.Println("   💡 Suggestion: Bucket does not exist or region is incorrect")
		}
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
