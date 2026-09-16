//go:build ignore
// +build ignore

package main

import (
	"fmt"
	"log"
	"os"

	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/sirupsen/logrus"
)

func main() {
	// 设置日志级别
	logrus.SetLevel(logrus.InfoLevel)
	logrus.SetFormatter(&logrus.TextFormatter{
		FullTimestamp: true,
	})

	// 获取 kubeconfig 路径（从环境变量或默认路径）
	kubeconfigPath := os.Getenv("KUBECONFIG")
	if kubeconfigPath == "" {
		homeDir, err := os.UserHomeDir()
		if err != nil {
			log.Fatalf("Failed to get home directory: %v", err)
		}
		kubeconfigPath = fmt.Sprintf("%s/.kube/config", homeDir)
	}

	logrus.Infof("Using kubeconfig: %s", kubeconfigPath)

	// 检查 kubeconfig 文件是否存在
	if _, err := os.Stat(kubeconfigPath); os.IsNotExist(err) {
		logrus.Warnf("Kubeconfig file not found at %s", kubeconfigPath)
		logrus.Info("This test requires access to a K8s cluster with kubeconfig")
		logrus.Info("To run this test:")
		logrus.Info("  1. Ensure you have a K8s cluster running")
		logrus.Info("  2. Set KUBECONFIG environment variable or place config at ~/.kube/config")
		logrus.Info("  3. Label some PVCs with 'creator=Rainbond'")
		return
	}

	// 创建K8s资源导出器
	exporter, err := service.NewK8sExporter(kubeconfigPath)
	if err != nil {
		log.Fatalf("Failed to create K8s exporter: %v", err)
	}

	logrus.Info("K8s exporter created successfully")

	// 导出K8s资源并获取统计信息
	logrus.Info("Starting K8s resources export...")
	yamlData, stats, err := exporter.ExportToYAMLWithStats()
	if err != nil {
		log.Fatalf("Failed to export K8s resources: %v", err)
	}

	// 显示统计信息
	fmt.Println("\n=== Export Statistics ===")
	fmt.Printf("PVC count: %d\n", stats.PVCCount)
	fmt.Printf("PV count: %d\n", stats.PVCount)

	if stats.PVCCount == 0 {
		logrus.Warn("No PVCs found with label 'creator=Rainbond'")
		logrus.Info("To test this functionality, create some PVCs with the label:")
		logrus.Info("  kubectl label pvc <pvc-name> creator=Rainbond")
		return
	}

	// 保存到文件
	outputFile := "/tmp/k8s_resources_export_test.yaml"
	if err := os.WriteFile(outputFile, yamlData, 0644); err != nil {
		log.Fatalf("Failed to write YAML file: %v", err)
	}

	fmt.Printf("\nK8s resources exported to: %s\n", outputFile)
	fmt.Printf("File size: %d bytes (%.2f KB)\n", len(yamlData), float64(len(yamlData))/1024)

	// 显示YAML的前500个字符作为预览
	preview := string(yamlData)
	if len(preview) > 500 {
		preview = preview[:500] + "..."
	}
	fmt.Printf("\nYAML Preview:\n%s\n", preview)

	logrus.Info("K8s resources export test completed successfully")
}
