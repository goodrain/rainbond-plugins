package executor

import (
	"encoding/json"
	"fmt"
	"path"
	"time"

	"rainbond-sourcescan/internal/config"
	"rainbond-sourcescan/internal/git"
	"rainbond-sourcescan/internal/k8s"
	"rainbond-sourcescan/internal/model"
	"rainbond-sourcescan/internal/repository"
	"rainbond-sourcescan/mq/api/grpc/pb"
	"rainbond-sourcescan/mq/client"
	"rainbond-sourcescan/pkg/eventlog"

	"github.com/sirupsen/logrus"
	"github.com/tidwall/gjson"
)

// Executor handles source scan tasks
type Executor struct {
	config        *config.Config
	componentRepo repository.ComponentRepository
	mqClient      client.MQClient
	k8sClient     *k8s.Client
}

// NewExecutor creates a new executor
func NewExecutor(cfg *config.Config, repo repository.ComponentRepository, mqClient client.MQClient) (*Executor, error) {
	// Create Kubernetes client
	k8sClient, err := k8s.NewClient(cfg.Kubernetes.Namespace)
	if err != nil {
		return nil, fmt.Errorf("failed to create k8s client: %w", err)
	}

	return &Executor{
		config:        cfg,
		componentRepo: repo,
		mqClient:      mqClient,
		k8sClient:     k8sClient,
	}, nil
}

// HandleTask processes a source scan task
func (e *Executor) HandleTask(task *pb.TaskMessage) error {
	logrus.Infof("Processing task: type=%s, id=%s", task.TaskType, task.TaskId)

	// Parse task body
	taskBody := task.TaskBody

	// Log the raw task body (truncate if too long for security)
	taskBodyStr := string(taskBody)
	if len(taskBodyStr) > 500 {
		logrus.Infof("Task body (truncated): %s...", taskBodyStr[:500])
	} else {
		logrus.Infof("Task body: %s", taskBodyStr)
	}

	serviceID := gjson.GetBytes(taskBody, "service_alias").String()
	if serviceID == "" {
		logrus.Errorf("Failed to parse service_id from task body. Task body length: %d bytes", len(taskBody))
		return fmt.Errorf("service_id not found in task body")
	}

	logrus.Infof("Task for component: %s", serviceID)

	// Extract source_scan_event_id for EventLog
	eventID := gjson.GetBytes(taskBody, "source_scan_event_id").String()
	var eventLogClient *eventlog.Client
	if eventID != "" && e.config.EventLog.Address != "" {
		var err error
		eventLogClient, err = eventlog.NewClient(eventlog.Config{
			ServerAddr: e.config.EventLog.Address,
			EventID:    eventID,
		})
		if err != nil {
			logrus.Warnf("Failed to create EventLog client: %v, continuing without event logging", err)
		} else {
			defer eventLogClient.Close()
			eventLogClient.Info("source-scan-start", fmt.Sprintf("开始源码扫描任务 (组件: %s)", serviceID))
			logrus.Infof("EventLog client created for event: %s", eventID)
		}
	} else {
		logrus.Infof("EventLog not configured or event_id not found, skipping event logging")
	}

	// Update component status to "checking"
	component, err := e.componentRepo.FindByComponentID(serviceID)
	if err != nil {
		return fmt.Errorf("failed to get component %s: %w", serviceID, err)
	}

	logrus.Infof("Current component %s status: %s, updating to 'checking'", serviceID, component.Status)
	component.Status = model.ScanStatusChecking
	if err := e.componentRepo.Update(component); err != nil {
		logrus.Errorf("Failed to update component %s status to 'checking': %v", serviceID, err)
		if eventLogClient != nil {
			eventLogClient.Error("update-status", fmt.Sprintf("更新组件状态失败: %v", err))
		}
		return fmt.Errorf("failed to update component status: %w", err)
	}

	if eventLogClient != nil {
		eventLogClient.InfoWithStatus("update-status", "组件状态已更新为 checking", "success")
	}

	// Verify the update
	updatedComponent, verifyErr := e.componentRepo.FindByComponentID(serviceID)
	if verifyErr != nil {
		logrus.Warnf("Failed to verify component status update: %v", verifyErr)
	} else {
		logrus.Infof("Verified: component %s status updated to '%s'", serviceID, updatedComponent.Status)
	}

	// Extract build information
	buildInfo := e.extractBuildInfo(taskBody)

	// Log detailed build info (mask password if present)
	passwordMask := ""
	if buildInfo.Password != "" {
		passwordMask = "***"
	}
	logrus.Infof("=== Build Info Details ===")
	logrus.Infof("  Repository URL: %s", buildInfo.RepoURL)
	logrus.Infof("  Branch: %s", buildInfo.Branch)
	logrus.Infof("  Service ID: %s", buildInfo.ServiceID)
	logrus.Infof("  Tenant ID: %s", buildInfo.TenantID)
	logrus.Infof("  Deploy Version: %s", buildInfo.DeployVersion)
	logrus.Infof("  Username: %s", buildInfo.Username)
	logrus.Infof("  Password: %s", passwordMask)
	logrus.Infof("  Language: %s", buildInfo.Lang)
	logrus.Infof("  Event ID: %s", buildInfo.EventID)
	logrus.Infof("==========================")

	// Step 3: Pull source code
	sourceDir := e.getSourceDir(buildInfo.ServiceID)
	logrus.Infof("Target source directory: %s", sourceDir)

	gitOpts := git.CloneOptions{
		URL:      buildInfo.RepoURL,
		Branch:   buildInfo.Branch,
		Username: buildInfo.Username,
		Password: buildInfo.Password,
		Timeout:  10, // 10 minutes timeout
	}

	logrus.Infof("Starting git clone/pull operation...")
	if eventLogClient != nil {
		eventLogClient.Info("git-clone", fmt.Sprintf("正在拉取代码: %s (分支: %s)", buildInfo.RepoURL, buildInfo.Branch))
	}

	repo, err := git.CloneOrPull(gitOpts, sourceDir)
	if err != nil {
		logrus.Errorf("Failed to clone/pull source code: %v", err)
		if eventLogClient != nil {
			eventLogClient.Error("git-clone", fmt.Sprintf("代码拉取失败: %v", err))
		}
		// Update component status to failed
		component.Status = "failed"
		e.componentRepo.Update(component)
		return fmt.Errorf("failed to clone source code: %w", err)
	}

	logrus.Infof("Successfully cloned/pulled source code, repo: %v", repo != nil)
	if eventLogClient != nil {
		eventLogClient.InfoWithStatus("git-clone", "代码拉取成功", "success")
	}

	// Step 4: Create Kubernetes Job for scanning
	nodeName := ""
	if e.config.Kubernetes.UseNodeAffinity {
		var err error
		nodeName, err = e.k8sClient.GetCurrentNodeName()
		if err != nil {
			logrus.Warnf("Failed to get current node name: %v, continuing without node affinity", err)
		} else {
			logrus.Infof("Using node affinity for node: %s", nodeName)
		}
	}

	// Auto-detect PVC name if not configured
	pvcName := e.config.Source.PVCName
	if pvcName == "" {
		logrus.Info("PVC name not configured, auto-detecting from current pod...")
		detectedPVC, err := e.k8sClient.GetPVCNameForMountPath("/source-code")
		if err != nil {
			logrus.Errorf("Failed to auto-detect PVC name: %v", err)
			component.Status = "failed"
			e.componentRepo.Update(component)
			return fmt.Errorf("failed to auto-detect PVC name: %w", err)
		}
		pvcName = detectedPVC
		logrus.Infof("Auto-detected PVC name: %s", pvcName)
	} else {
		logrus.Infof("Using configured PVC name: %s", pvcName)
	}

	// Log SonarQube configuration (mask token)
	tokenMask := ""
	if e.config.SonarQube.Token != "" {
		tokenLen := len(e.config.SonarQube.Token)
		if tokenLen > 8 {
			tokenMask = e.config.SonarQube.Token[:8] + "***"
		} else {
			tokenMask = "***"
		}
	}
	logrus.Infof("=== SonarQube Job Configuration ===")
	logrus.Infof("  SonarQube URL: %s", e.config.SonarQube.URL)
	logrus.Infof("  SonarQube Token: %s", tokenMask)
	logrus.Infof("  Project Key: %s", component.SonarQubeProjectKey)
	logrus.Infof("  Project Name: %s", component.ComponentName)
	logrus.Infof("  PVC Name: %s", pvcName)
	logrus.Infof("  Node Name: %s", nodeName)
	logrus.Infof("====================================")

	jobConfig := k8s.ScanJobConfig{
		ComponentID:    buildInfo.ServiceID,
		ProjectKey:     component.SonarQubeProjectKey,
		ProjectName:    component.ComponentName,
		SourceDir:      sourceDir,
		SonarQubeURL:   e.config.SonarQube.URL,
		SonarQubeToken: e.config.SonarQube.Token,
		PVCName:        pvcName,
		NodeName:       nodeName,
		ScannerImage:   e.config.Kubernetes.ScannerImage,
		// Resource limits from config
		MemoryRequest:  e.config.Kubernetes.MemoryRequest,
		MemoryLimit:    e.config.Kubernetes.MemoryLimit,
		CPURequest:     e.config.Kubernetes.CPURequest,
		CPULimit:       e.config.Kubernetes.CPULimit,
	}

	if eventLogClient != nil {
		eventLogClient.Info("create-job", "正在创建扫描 Job")
	}

	job, err := e.k8sClient.CreateScanJob(jobConfig)
	if err != nil {
		logrus.Errorf("Failed to create scan job: %v", err)
		if eventLogClient != nil {
			eventLogClient.Error("create-job", fmt.Sprintf("创建 Job 失败: %v", err))
		}
		component.Status = "failed"
		e.componentRepo.Update(component)
		return fmt.Errorf("failed to create scan job: %w", err)
	}

	logrus.Infof("Created scan job: %s", job.Name)
	if eventLogClient != nil {
		eventLogClient.InfoWithStatus("create-job", fmt.Sprintf("扫描 Job 已创建: %s", job.Name), "success")
	}

	// Ensure job is deleted after completion (success or failure)
	defer func() {
		logrus.Infof("Deleting scan job: %s", job.Name)
		if delErr := e.k8sClient.DeleteJob(job.Name); delErr != nil {
			logrus.Warnf("Failed to delete job %s: %v", job.Name, delErr)
		} else {
			logrus.Infof("Successfully deleted scan job: %s", job.Name)
		}
	}()

	// Watch job status and stream logs
	if eventLogClient != nil {
		eventLogClient.Info("scan-job", "开始执行扫描任务...")
	}

	timeout := time.Duration(e.config.Kubernetes.JobTimeout) * time.Minute
	var success bool

	// Use streaming logs if EventLog client is available
	if eventLogClient != nil {
		success, err = e.k8sClient.WatchJobStatusWithLogs(job.Name, timeout, eventLogClient)
	} else {
		success, err = e.k8sClient.WatchJobStatus(job.Name, timeout)
	}

	// Determine scan result
	var scanPassed bool
	var componentStatus model.ScanStatus

	if err != nil {
		// Job failed or timeout - this is a real failure (can't even run the scan)
		logrus.Errorf("Job failed or timeout: %v", err)
		if eventLogClient != nil {
			eventLogClient.Error("scan-result", fmt.Sprintf("扫描任务失败: %v", err))
		}
		scanPassed = false
		componentStatus = model.ScanStatusFailed
		component.Status = componentStatus
		e.componentRepo.Update(component)
	} else if success {
		// Job completed with exit code 0 - scan succeeded and quality gate passed
		logrus.Infof("Scan job completed successfully (quality gate passed)")
		if eventLogClient != nil {
			eventLogClient.InfoWithStatus("scan-result", "扫描完成，质量门检查通过", "success")
		}
		scanPassed = true
		componentStatus = model.ScanStatusPassed
		component.Status = componentStatus
		e.componentRepo.Update(component)
	} else {
		// Job completed with non-zero exit code - scan finished but quality gate failed
		logrus.Warnf("Scan job completed but quality gate failed")

		// Mark component status as quality gate failed
		component.Status = model.ScanStatusQualityGateFailed
		e.componentRepo.Update(component)

		// Check configuration: should we block build on quality gate failure?
		if e.config.SonarQube.BlockBuildOnQualityGate {
			// Block build when quality gate fails
			logrus.Warnf("Quality gate failed and BLOCK_BUILD_ON_QUALITY_GATE=true, blocking build")
			if eventLogClient != nil {
				eventLogClient.ErrorWithStatus("scan-result", "扫描完成，但质量门检查未通过，构建将被阻止", "failure")
			}
			scanPassed = false
			componentStatus = model.ScanStatusQualityGateFailed
		} else {
			// Allow build to continue despite quality gate failure (default behavior)
			logrus.Infof("Quality gate failed but BLOCK_BUILD_ON_QUALITY_GATE=false, allowing build to continue")
			if eventLogClient != nil {
				eventLogClient.InfoWithStatus("scan-result", "扫描完成，质量门检查未通过，但允许继续构建", "success")
			}
			scanPassed = true
			componentStatus = model.ScanStatusQualityGateFailed
		}
	}

	// Step 5: ALWAYS send task back to builder with scan results
	// This ensures the build process can continue or stop appropriately
	logrus.Infof("Sending scan result back to builder: scanPassed=%v, status=%s", scanPassed, componentStatus)
	if err := e.SendTaskToBuilder(taskBody, task.Arch, scanPassed); err != nil {
		logrus.Errorf("Failed to send task back to builder: %v", err)
		if eventLogClient != nil {
			eventLogClient.Error("send-to-builder", fmt.Sprintf("发送结果到 Builder 失败: %v", err))
		}
		return fmt.Errorf("failed to send task back to builder: %w", err)
	}

	logrus.Infof("Successfully completed source scan for component %s (result: %s)", serviceID, componentStatus)
	if eventLogClient != nil {
		eventLogClient.InfoWithStatus("source-scan-complete", fmt.Sprintf("源码扫描任务完成 (结果: %s)", componentStatus), "success")
	}
	return nil
}

// getSourceDir returns the directory for storing source code for a component
func (e *Executor) getSourceDir(componentID string) string {
	return path.Join(e.config.Source.BaseDir, componentID)
}

// BuildInfo contains the information needed for source code scanning
type BuildInfo struct {
	ServiceID     string
	RepoURL       string
	Branch        string
	DeployVersion string
	TenantID      string
	Username      string
	Password      string
	EventID       string
	Lang          string
}

// extractBuildInfo extracts build information from task body
func (e *Executor) extractBuildInfo(taskBody []byte) *BuildInfo {
	// Extract all fields with logging
	info := &BuildInfo{
		ServiceID:     gjson.GetBytes(taskBody, "service_id").String(),
		RepoURL:       gjson.GetBytes(taskBody, "repo_url").String(),
		Branch:        gjson.GetBytes(taskBody, "branch").String(),
		DeployVersion: gjson.GetBytes(taskBody, "deploy_version").String(),
		TenantID:      gjson.GetBytes(taskBody, "tenant_id").String(),
		Username:      gjson.GetBytes(taskBody, "username").String(),
		Password:      gjson.GetBytes(taskBody, "password").String(),
		EventID:       gjson.GetBytes(taskBody, "event_id").String(),
		Lang:          gjson.GetBytes(taskBody, "lang").String(),
	}

	// Also try alternative field names in case of naming differences
	if info.Username == "" {
		info.Username = gjson.GetBytes(taskBody, "user").String()
		if info.Username != "" {
			logrus.Infof("Using 'user' field instead of 'username'")
		}
	}

	return info
}

// SendTaskToBuilder sends a task back to the builder topic with scan results
func (e *Executor) SendTaskToBuilder(taskBody []byte, arch string, scanPassed bool) error {
	// Parse the original task body
	var bodyMap map[string]interface{}
	if err := json.Unmarshal(taskBody, &bodyMap); err != nil {
		return fmt.Errorf("failed to unmarshal task body: %w", err)
	}

	// Add source scan results (keep source_scan_event_id from original task)
	bodyMap["source_scan_completed"] = true
	bodyMap["source_scan_passed"] = scanPassed

	// Log scan event ID being sent back
	scanEventID, _ := bodyMap["source_scan_event_id"].(string)
	logrus.Infof("Sending task back with scan_event_id: %s, passed: %v", scanEventID, scanPassed)

	// Send to builder topic
	if err := e.mqClient.SendTask("builder", "build_from_source_code", bodyMap, arch); err != nil {
		return fmt.Errorf("failed to send task to builder: %w", err)
	}

	logrus.Infof("Successfully sent task back to builder with source_scan_completed=true, passed=%v", scanPassed)
	return nil
}
