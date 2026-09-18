package handler

import (
	"context"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rainbond/rainbond-gpu/internal/k8s"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// NodeInfo represents simplified node information
type NodeInfo struct {
	Name              string            `json:"name"`
	Status            string            `json:"status"`
	InternalIP        string            `json:"internal_ip"`
	Labels            map[string]string `json:"labels"`
	Capacity          map[string]string `json:"capacity"`
	Allocatable       map[string]string `json:"allocatable"`
	KubeletVersion    string            `json:"kubelet_version"`
	ContainerRuntime  string            `json:"container_runtime"`
	OperatingSystem   string            `json:"operating_system"`
	Architecture      string            `json:"architecture"`
}

// GetNodes handles GET /api/v1/nodes
func GetNodes(c *gin.Context) {
	client := k8s.GetClient()
	if client == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "kubernetes client not initialized",
		})
		return
	}

	nodes, err := client.CoreV1().Nodes().List(context.Background(), metav1.ListOptions{})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	var nodeInfos []NodeInfo
	for _, node := range nodes.Items {
		// Get node status
		status := "Unknown"
		for _, condition := range node.Status.Conditions {
			if condition.Type == "Ready" {
				if condition.Status == "True" {
					status = "Ready"
				} else {
					status = "NotReady"
				}
				break
			}
		}

		// Get internal IP
		internalIP := ""
		for _, address := range node.Status.Addresses {
			if address.Type == "InternalIP" {
				internalIP = address.Address
				break
			}
		}

		// Convert resource lists to string maps
		capacity := make(map[string]string)
		for key, value := range node.Status.Capacity {
			capacity[string(key)] = value.String()
		}

		allocatable := make(map[string]string)
		for key, value := range node.Status.Allocatable {
			allocatable[string(key)] = value.String()
		}

		nodeInfo := NodeInfo{
			Name:             node.Name,
			Status:           status,
			InternalIP:       internalIP,
			Labels:           node.Labels,
			Capacity:         capacity,
			Allocatable:      allocatable,
			KubeletVersion:   node.Status.NodeInfo.KubeletVersion,
			ContainerRuntime: node.Status.NodeInfo.ContainerRuntimeVersion,
			OperatingSystem:  node.Status.NodeInfo.OperatingSystem,
			Architecture:     node.Status.NodeInfo.Architecture,
		}

		nodeInfos = append(nodeInfos, nodeInfo)
	}

	c.JSON(http.StatusOK, gin.H{
		"nodes": nodeInfos,
		"count": len(nodeInfos),
	})
}

// GetNode handles GET /api/v1/nodes/:name
func GetNode(c *gin.Context) {
	nodeName := c.Param("name")
	client := k8s.GetClient()
	if client == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "kubernetes client not initialized",
		})
		return
	}

	node, err := client.CoreV1().Nodes().Get(context.Background(), nodeName, metav1.GetOptions{})
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{
			"error": err.Error(),
		})
		return
	}

	// Get node status
	status := "Unknown"
	for _, condition := range node.Status.Conditions {
		if condition.Type == "Ready" {
			if condition.Status == "True" {
				status = "Ready"
			} else {
				status = "NotReady"
			}
			break
		}
	}

	// Get internal IP
	internalIP := ""
	for _, address := range node.Status.Addresses {
		if address.Type == "InternalIP" {
			internalIP = address.Address
			break
		}
	}

	// Convert resource lists to string maps
	capacity := make(map[string]string)
	for key, value := range node.Status.Capacity {
		capacity[string(key)] = value.String()
	}

	allocatable := make(map[string]string)
	for key, value := range node.Status.Allocatable {
		allocatable[string(key)] = value.String()
	}

	nodeInfo := NodeInfo{
		Name:             node.Name,
		Status:           status,
		InternalIP:       internalIP,
		Labels:           node.Labels,
		Capacity:         capacity,
		Allocatable:      allocatable,
		KubeletVersion:   node.Status.NodeInfo.KubeletVersion,
		ContainerRuntime: node.Status.NodeInfo.ContainerRuntimeVersion,
		OperatingSystem:  node.Status.NodeInfo.OperatingSystem,
		Architecture:     node.Status.NodeInfo.Architecture,
	}

	c.JSON(http.StatusOK, nodeInfo)
}
