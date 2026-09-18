package k8s

import (
	"bufio"
	"context"
	"fmt"
	"io"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// GetExecutorPodName 获取 Executor Pod 名称
// 通过 Workflow CR 名称找到对应的 Job，再找到 Pod
func (c *Client) GetExecutorPodName(ctx context.Context, workflowCRName string) (string, error) {
	// 创建标准 Kubernetes 客户端
	clientset, err := kubernetes.NewForConfig(c.config)
	if err != nil {
		return "", fmt.Errorf("failed to create clientset: %w", err)
	}

	// Job 名称就是 Workflow CR 名称（Operator 创建时直接使用）
	jobName := workflowCRName

	// 通过 Job 的 label 查找 Pod
	labelSelector := fmt.Sprintf("job-name=%s", jobName)
	pods, err := clientset.CoreV1().Pods(c.namespace).List(ctx, metav1.ListOptions{
		LabelSelector: labelSelector,
	})
	if err != nil {
		return "", fmt.Errorf("failed to list pods: %w", err)
	}

	if len(pods.Items) == 0 {
		return "", fmt.Errorf("no pod found for job %s", jobName)
	}

	// 返回第一个 Pod 的名称（Job 通常只有一个 Pod）
	return pods.Items[0].Name, nil
}

// GetPodLogs 获取 Pod 日志
// follow=true: 流式输出（用于实时日志）
// follow=false: 一次性返回所有日志（用于历史日志）
func (c *Client) GetPodLogs(ctx context.Context, podName string, follow bool) (io.ReadCloser, error) {
	// 创建标准 Kubernetes 客户端
	clientset, err := kubernetes.NewForConfig(c.config)
	if err != nil {
		return nil, fmt.Errorf("failed to create clientset: %w", err)
	}

	// 构建日志请求选项
	podLogOpts := &corev1.PodLogOptions{
		Follow:     follow,
		Timestamps: true,
	}

	// 获取日志流
	req := clientset.CoreV1().Pods(c.namespace).GetLogs(podName, podLogOpts)
	stream, err := req.Stream(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to open log stream: %w", err)
	}

	return stream, nil
}

// StreamPodLogs 流式输出 Pod 日志到 writer（用于 Server-Sent Events）
// 每行日志以 "data: {log-line}\n\n" 格式输出
func (c *Client) StreamPodLogs(ctx context.Context, podName string, writer io.Writer, flusher func()) error {
	stream, err := c.GetPodLogs(ctx, podName, true)
	if err != nil {
		return err
	}
	defer stream.Close()

	scanner := bufio.NewScanner(stream)
	for scanner.Scan() {
		line := scanner.Text()

		// Server-Sent Events 格式
		_, err := fmt.Fprintf(writer, "data: %s\n\n", line)
		if err != nil {
			return err
		}

		// 刷新缓冲区
		if flusher != nil {
			flusher()
		}

		// 检查上下文是否已取消
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
	}

	return scanner.Err()
}

// GetPodLogsAsString 获取 Pod 日志为字符串（用于历史日志）
func (c *Client) GetPodLogsAsString(ctx context.Context, podName string) (string, error) {
	stream, err := c.GetPodLogs(ctx, podName, false)
	if err != nil {
		return "", err
	}
	defer stream.Close()

	// 读取所有日志
	logBytes, err := io.ReadAll(stream)
	if err != nil {
		return "", fmt.Errorf("failed to read logs: %w", err)
	}

	return string(logBytes), nil
}
