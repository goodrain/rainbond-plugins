package main

import (
	"context"
	"fmt"
	"os"

	"github.com/goodrain/rbd-pipeline/executor/internal/executor"
	"github.com/sirupsen/logrus"
)

func main() {
	logger := logrus.New()
	logger.SetFormatter(&logrus.TextFormatter{
		FullTimestamp: true,
	})

	// Get workflow CR name and namespace from environment variables
	workflowName := os.Getenv("WORKFLOW_CR_NAME")
	namespace := os.Getenv("WORKFLOW_CR_NAMESPACE")

	if workflowName == "" {
		logger.Fatal("WORKFLOW_CR_NAME environment variable is required")
	}
	if namespace == "" {
		namespace = "rbd-pipeline" // Default namespace
	}

	logger.Infof("Starting executor for workflow: %s in namespace: %s", workflowName, namespace)

	// Create workflow executor
	exec, err := executor.NewWorkflowExecutor(workflowName, namespace)
	if err != nil {
		logger.Fatalf("Failed to create workflow executor: %v", err)
	}

	// Execute workflow
	ctx := context.Background()
	if err := exec.Execute(ctx); err != nil {
		logger.Fatalf("Workflow execution failed: %v", err)
		os.Exit(1)
	}

	logger.Info("Workflow execution completed successfully")
	fmt.Println("SUCCESS")
}
