package k8s

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"rainbond-sourcescan/pkg/eventlog"

	"github.com/sirupsen/logrus"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

// Client wraps Kubernetes client
type Client struct {
	clientset *kubernetes.Clientset
	namespace string
}

// NewClient creates a new Kubernetes client
func NewClient(namespace string) (*Client, error) {
	config, err := rest.InClusterConfig()
	if err != nil {
		// Fallback to kubeconfig
		kubeconfig := os.Getenv("KUBECONFIG")
		if kubeconfig == "" {
			home, _ := os.UserHomeDir()
			kubeconfig = home + "/.kube/config"
		}
		config, err = clientcmd.BuildConfigFromFlags("", kubeconfig)
		if err != nil {
			return nil, fmt.Errorf("failed to build config: %w", err)
		}
	}

	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create clientset: %w", err)
	}

	return &Client{
		clientset: clientset,
		namespace: namespace,
	}, nil
}

// ScanJobConfig contains configuration for creating a scan job
type ScanJobConfig struct {
	ComponentID    string
	ProjectKey     string
	ProjectName    string // Human-readable project name
	SourceDir      string
	SonarQubeURL   string
	SonarQubeToken string
	PVCName        string
	NodeName       string // Node name for affinity (LocalPath requirement)
	ScannerImage   string // Scanner image to use
	// Resource limits
	MemoryRequest string
	MemoryLimit   string
	CPURequest    string
	CPULimit      string
}

// CreateScanJob creates a Kubernetes Job to run SonarQube scanner
func (c *Client) CreateScanJob(config ScanJobConfig) (*batchv1.Job, error) {
	// Validate configuration
	if config.SonarQubeURL == "" {
		return nil, fmt.Errorf("SonarQube URL is required")
	}
	if config.SonarQubeToken == "" {
		return nil, fmt.Errorf("SonarQube token is required")
	}
	if config.ProjectKey == "" {
		return nil, fmt.Errorf("Project key is required")
	}

	// Normalize SonarQube URL (remove trailing slash)
	sonarURL := strings.TrimSuffix(config.SonarQubeURL, "/")

	logrus.Infof("Creating scan job with SonarQube URL: %s", sonarURL)
	logrus.Infof("  Project Key: %s", config.ProjectKey)
	logrus.Infof("  Project Name: %s", config.ProjectName)

	jobName := fmt.Sprintf("sonar-scan-%s", config.ComponentID)

	// Delete existing job if it exists
	err := c.clientset.BatchV1().Jobs(c.namespace).Delete(
		context.Background(),
		jobName,
		metav1.DeleteOptions{
			PropagationPolicy: func() *metav1.DeletionPropagation {
				policy := metav1.DeletePropagationBackground
				return &policy
			}(),
		},
	)
	if err != nil {
		logrus.Debugf("No existing job to delete (this is fine): %v", err)
	}

	// Wait a bit for deletion to complete
	time.Sleep(time.Second * 2)

	// Create Job specification
	backoffLimit := int32(0)              // Don't retry on failure
	ttlSecondsAfterFinished := int32(300) // Cleanup after 5 minutes (as a backup, job is manually deleted)

	job := &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{
			Name:      jobName,
			Namespace: c.namespace,
			Labels: map[string]string{
				"app":          "source-scan",
				"component-id": config.ComponentID,
			},
		},
		Spec: batchv1.JobSpec{
			BackoffLimit:            &backoffLimit,
			TTLSecondsAfterFinished: &ttlSecondsAfterFinished,
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{
					Labels: map[string]string{
						"app":          "source-scan",
						"component-id": config.ComponentID,
					},
				},
				Spec: corev1.PodSpec{
					RestartPolicy: corev1.RestartPolicyNever,
					Containers: []corev1.Container{
						{
							Name:  "sonar-scanner",
							Image: config.ScannerImage,
							Env: []corev1.EnvVar{
								{
									Name:  "SONAR_SCANNER_OPTS",
									Value: "-Xmx1536m", // Set JVM heap size, will be adjusted based on memory limit
								},
							},
							Command: []string{"/bin/sh", "-c"},
							Args: []string{fmt.Sprintf(`
								# Create empty directory for Java binaries (source-only analysis)
								mkdir -p /tmp/empty-binaries

								# Run sonar-scanner for source code analysis (no compilation required)
								# Use empty directory for java.binaries to skip bytecode analysis
								sonar-scanner \
									-Dsonar.projectKey=%s \
									-Dsonar.projectName=%s \
									-Dsonar.projectBaseDir=/source \
									-Dsonar.sources=. \
									-Dsonar.java.binaries=/tmp/empty-binaries \
									-Dsonar.host.url=%s \
									-Dsonar.login=%s \
									-Dsonar.scm.disabled=true \
									-Dsonar.qualitygate.wait=true
							`, config.ProjectKey, config.ProjectName, sonarURL, config.SonarQubeToken)},
							VolumeMounts: []corev1.VolumeMount{
								{
									Name:      "source-code",
									MountPath: "/source",
									SubPath:   config.ComponentID,
									ReadOnly:  false, // Need write access for .scannerwork directory
								},
							},
							Resources: corev1.ResourceRequirements{
								Requests: corev1.ResourceList{},
								Limits:   corev1.ResourceList{},
							},
						},
					},
					Volumes: []corev1.Volume{
						{
							Name: "source-code",
							VolumeSource: corev1.VolumeSource{
								PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{
									ClaimName: config.PVCName,
									ReadOnly:  false, // Need write access for .scannerwork directory
								},
							},
						},
					},
				},
			},
		},
	}

	// Configure resource limits for scanner container
	container := &job.Spec.Template.Spec.Containers[0]

	// Parse and set memory request
	if config.MemoryRequest != "" {
		if memReq, err := resource.ParseQuantity(config.MemoryRequest); err == nil {
			container.Resources.Requests[corev1.ResourceMemory] = memReq
			logrus.Infof("Set memory request: %s", config.MemoryRequest)
		} else {
			logrus.Warnf("Invalid memory request '%s': %v", config.MemoryRequest, err)
		}
	}

	// Parse and set memory limit
	if config.MemoryLimit != "" {
		if memLimit, err := resource.ParseQuantity(config.MemoryLimit); err == nil {
			container.Resources.Limits[corev1.ResourceMemory] = memLimit
			logrus.Infof("Set memory limit: %s", config.MemoryLimit)
		} else {
			logrus.Warnf("Invalid memory limit '%s': %v", config.MemoryLimit, err)
		}
	}

	// Parse and set CPU request
	if config.CPURequest != "" {
		if cpuReq, err := resource.ParseQuantity(config.CPURequest); err == nil {
			container.Resources.Requests[corev1.ResourceCPU] = cpuReq
			logrus.Infof("Set CPU request: %s", config.CPURequest)
		} else {
			logrus.Warnf("Invalid CPU request '%s': %v", config.CPURequest, err)
		}
	}

	// Parse and set CPU limit
	if config.CPULimit != "" {
		if cpuLimit, err := resource.ParseQuantity(config.CPULimit); err == nil {
			container.Resources.Limits[corev1.ResourceCPU] = cpuLimit
			logrus.Infof("Set CPU limit: %s", config.CPULimit)
		} else {
			logrus.Warnf("Invalid CPU limit '%s': %v", config.CPULimit, err)
		}
	}

	// Adjust JVM heap size based on memory limit
	// Set heap to ~75% of memory limit to leave room for native memory
	if config.MemoryLimit != "" {
		if memLimit, err := resource.ParseQuantity(config.MemoryLimit); err == nil {
			memLimitMB := memLimit.Value() / (1024 * 1024)
			heapSizeMB := int64(float64(memLimitMB) * 0.75)
			if heapSizeMB > 0 {
				jvmOpts := fmt.Sprintf("-Xmx%dm", heapSizeMB)
				container.Env[0].Value = jvmOpts
				logrus.Infof("Set JVM heap size: %s (based on memory limit %s)", jvmOpts, config.MemoryLimit)
			}
		}
	}

	// Add node affinity if NodeName is specified (for LocalPath storage)
	if config.NodeName != "" {
		job.Spec.Template.Spec.Affinity = &corev1.Affinity{
			NodeAffinity: &corev1.NodeAffinity{
				RequiredDuringSchedulingIgnoredDuringExecution: &corev1.NodeSelector{
					NodeSelectorTerms: []corev1.NodeSelectorTerm{
						{
							MatchExpressions: []corev1.NodeSelectorRequirement{
								{
									Key:      "kubernetes.io/hostname",
									Operator: corev1.NodeSelectorOpIn,
									Values:   []string{config.NodeName},
								},
							},
						},
					},
				},
			},
		}
		logrus.Infof("Added node affinity for node: %s", config.NodeName)
	}

	// Create the Job
	createdJob, err := c.clientset.BatchV1().Jobs(c.namespace).Create(
		context.Background(),
		job,
		metav1.CreateOptions{},
	)
	if err != nil {
		return nil, fmt.Errorf("failed to create job: %w", err)
	}

	logrus.Infof("Created scan job: %s", jobName)
	return createdJob, nil
}

// WatchJobStatus watches a job until it completes or fails
func (c *Client) WatchJobStatus(jobName string, timeout time.Duration) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return false, fmt.Errorf("timeout waiting for job to complete")
		case <-ticker.C:
			job, err := c.clientset.BatchV1().Jobs(c.namespace).Get(
				context.Background(),
				jobName,
				metav1.GetOptions{},
			)
			if err != nil {
				return false, fmt.Errorf("failed to get job status: %w", err)
			}

			// Check if job succeeded
			if job.Status.Succeeded > 0 {
				logrus.Infof("Job %s succeeded", jobName)
				return true, nil
			}

			// Check if job failed
			if job.Status.Failed > 0 {
				logrus.Warnf("Job %s failed", jobName)
				// Get pod logs for debugging
				logs, _ := c.GetJobLogs(jobName)
				if logs != "" {
					logrus.Infof("Job logs:\n%s", logs)
				}
				return false, fmt.Errorf("job failed")
			}

			// Job is still running
			logrus.Debugf("Job %s is still running (Active: %d)", jobName, job.Status.Active)
		}
	}
}

// GetJobLogs retrieves logs from the job's pod
func (c *Client) GetJobLogs(jobName string) (string, error) {
	// List pods for this job
	pods, err := c.clientset.CoreV1().Pods(c.namespace).List(
		context.Background(),
		metav1.ListOptions{
			LabelSelector: fmt.Sprintf("job-name=%s", jobName),
		},
	)
	if err != nil || len(pods.Items) == 0 {
		return "", fmt.Errorf("failed to find pods for job: %w", err)
	}

	// Get logs from the first pod
	podName := pods.Items[0].Name
	req := c.clientset.CoreV1().Pods(c.namespace).GetLogs(podName, &corev1.PodLogOptions{
		TailLines: func() *int64 { lines := int64(100); return &lines }(),
	})

	logs, err := req.Stream(context.Background())
	if err != nil {
		return "", fmt.Errorf("failed to get logs: %w", err)
	}
	defer logs.Close()

	buf := make([]byte, 10000)
	n, _ := logs.Read(buf)
	return string(buf[:n]), nil
}

// GetCurrentNodeName gets the node name where the current pod is running
func (c *Client) GetCurrentNodeName() (string, error) {
	podName := os.Getenv("HOSTNAME")
	if podName == "" {
		return "", fmt.Errorf("HOSTNAME environment variable not set")
	}

	pod, err := c.clientset.CoreV1().Pods(c.namespace).Get(
		context.Background(),
		podName,
		metav1.GetOptions{},
	)
	if err != nil {
		return "", fmt.Errorf("failed to get current pod: %w", err)
	}

	return pod.Spec.NodeName, nil
}

// GetPVCNameForMountPath gets the PVC name mounted at the specified path in the current pod
func (c *Client) GetPVCNameForMountPath(mountPath string) (string, error) {
	podName := os.Getenv("HOSTNAME")
	if podName == "" {
		return "", fmt.Errorf("HOSTNAME environment variable not set")
	}

	pod, err := c.clientset.CoreV1().Pods(c.namespace).Get(
		context.Background(),
		podName,
		metav1.GetOptions{},
	)
	if err != nil {
		return "", fmt.Errorf("failed to get current pod: %w", err)
	}

	// Find the volume mount matching the path
	var volumeName string
	for _, container := range pod.Spec.Containers {
		for _, mount := range container.VolumeMounts {
			if mount.MountPath == mountPath {
				volumeName = mount.Name
				logrus.Infof("Found volume mount '%s' for path '%s'", volumeName, mountPath)
				break
			}
		}
		if volumeName != "" {
			break
		}
	}

	if volumeName == "" {
		return "", fmt.Errorf("no volume mount found for path: %s", mountPath)
	}

	// Find the PVC name from the volume
	for _, volume := range pod.Spec.Volumes {
		if volume.Name == volumeName {
			if volume.PersistentVolumeClaim != nil {
				pvcName := volume.PersistentVolumeClaim.ClaimName
				logrus.Infof("Found PVC '%s' for volume '%s' at path '%s'", pvcName, volumeName, mountPath)
				return pvcName, nil
			}
		}
	}

	return "", fmt.Errorf("volume '%s' is not a PVC", volumeName)
}

// DeleteJob deletes a job and its associated pods
func (c *Client) DeleteJob(jobName string) error {
	// Use Foreground propagation to ensure pods are deleted before the job
	propagationPolicy := metav1.DeletePropagationForeground

	logrus.Infof("Deleting job and associated pods: %s", jobName)

	err := c.clientset.BatchV1().Jobs(c.namespace).Delete(
		context.Background(),
		jobName,
		metav1.DeleteOptions{
			PropagationPolicy: &propagationPolicy,
		},
	)

	if err != nil {
		logrus.Warnf("Failed to delete job %s: %v", jobName, err)
		return err
	}

	logrus.Infof("Job %s and its pods deleted successfully", jobName)
	return nil
}
// WatchJobStatusWithLogs monitors job status and streams logs to EventLog in real-time
func (c *Client) WatchJobStatusWithLogs(jobName string, timeout time.Duration, eventLog *eventlog.Client) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	// Start log streaming in a goroutine
	logDone := make(chan struct{})
	go func() {
		defer close(logDone)
		if err := c.streamJobLogs(ctx, jobName, eventLog); err != nil {
			logrus.Errorf("Failed to stream job logs: %v", err)
		}
	}()

	// Monitor job status
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return false, fmt.Errorf("timeout waiting for job to complete")
		case <-ticker.C:
			job, err := c.clientset.BatchV1().Jobs(c.namespace).Get(
				context.Background(),
				jobName,
				metav1.GetOptions{},
			)
			if err != nil {
				return false, fmt.Errorf("failed to get job status: %w", err)
			}

			// Check job completion status
			if job.Status.Succeeded > 0 {
				logrus.Infof("Job %s succeeded", jobName)
				<-logDone // Wait for log streaming to complete
				return true, nil
			}

			if job.Status.Failed > 0 {
				logrus.Warnf("Job %s failed", jobName)
				<-logDone
				return false, fmt.Errorf("job failed")
			}

			logrus.Debugf("Job %s is still running (Active: %d)", jobName, job.Status.Active)
		}
	}
}

// streamJobLogs streams Pod logs from both InitContainer and main container to EventLog
func (c *Client) streamJobLogs(ctx context.Context, jobName string, eventLog *eventlog.Client) error {
	// Wait for Pod to be created
	var podName string
	for i := 0; i < 30; i++ {
		pods, err := c.clientset.CoreV1().Pods(c.namespace).List(
			context.Background(),
			metav1.ListOptions{
				LabelSelector: fmt.Sprintf("job-name=%s", jobName),
			},
		)
		if err == nil && len(pods.Items) > 0 {
			podName = pods.Items[0].Name
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}

	if podName == "" {
		return fmt.Errorf("failed to find pod for job %s", jobName)
	}

	logrus.Infof("Found pod %s for job %s, starting log streaming", podName, jobName)

	// Stream scanner container logs
	if err := c.streamContainerLogs(ctx, podName, "sonar-scanner", "scan-step", eventLog, false); err != nil {
		logrus.Warnf("Failed to stream main container logs: %v", err)
	}

	return nil
}

// streamContainerLogs streams a single container's logs line by line to EventLog
func (c *Client) streamContainerLogs(ctx context.Context, podName, containerName, step string, eventLog *eventlog.Client, isInitContainer bool) error {
	// Wait for container to be running or terminated
	if err := c.waitForContainerRunning(podName, containerName, isInitContainer, 5*time.Minute); err != nil {
		return err
	}

	logrus.Infof("Container %s is ready, streaming logs...", containerName)

	// Create log stream request
	req := c.clientset.CoreV1().Pods(c.namespace).GetLogs(podName, &corev1.PodLogOptions{
		Container: containerName,
		Follow:    true, // Stream logs in real-time
	})

	stream, err := req.Stream(ctx)
	if err != nil {
		return fmt.Errorf("failed to open log stream for container %s: %w", containerName, err)
	}
	defer stream.Close()

	// Read logs line by line and send to EventLog
	scanner := bufio.NewScanner(stream)
	for scanner.Scan() {
		line := scanner.Text()

		// Send to EventLog
		if eventLog != nil {
			eventLog.Info(step, line)
		}

		// Also output to local logs
		logrus.Infof("[%s] %s", containerName, line)
	}

	if err := scanner.Err(); err != nil && err != io.EOF {
		return fmt.Errorf("error reading logs from container %s: %w", containerName, err)
	}

	logrus.Infof("Finished streaming logs for container %s", containerName)
	return nil
}

// waitForContainerRunning waits for a container to enter Running or Terminated state
func (c *Client) waitForContainerRunning(podName, containerName string, isInitContainer bool, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("timeout waiting for container %s to start", containerName)
		case <-ticker.C:
			pod, err := c.clientset.CoreV1().Pods(c.namespace).Get(
				context.Background(),
				podName,
				metav1.GetOptions{},
			)
			if err != nil {
				continue
			}

			// Check InitContainer status
			if isInitContainer {
				for _, status := range pod.Status.InitContainerStatuses {
					if status.Name == containerName {
						if status.State.Running != nil {
							return nil
						}
						if status.State.Terminated != nil {
							return nil
						}
					}
				}
			} else {
				// Check main container status
				for _, status := range pod.Status.ContainerStatuses {
					if status.Name == containerName {
						if status.State.Running != nil {
							return nil
						}
						if status.State.Terminated != nil {
							return nil
						}
					}
				}
			}
		}
	}
}
