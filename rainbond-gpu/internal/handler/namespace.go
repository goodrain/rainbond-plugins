package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rainbond/rainbond-gpu/internal/k8s"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// NamespaceInfo represents simplified namespace information
type NamespaceInfo struct {
	Name              string            `json:"name"`
	Status            string            `json:"status"`
	Labels            map[string]string `json:"labels"`
	Annotations       map[string]string `json:"annotations"`
	CreationTimestamp time.Time         `json:"creation_timestamp"`
}

// GetNamespaces handles GET /api/v1/namespaces
func GetNamespaces(c *gin.Context) {
	client := k8s.GetClient()
	if client == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "kubernetes client not initialized",
		})
		return
	}

	namespaces, err := client.CoreV1().Namespaces().List(context.Background(), metav1.ListOptions{})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	var namespaceInfos []NamespaceInfo
	for _, ns := range namespaces.Items {
		namespaceInfo := NamespaceInfo{
			Name:              ns.Name,
			Status:            string(ns.Status.Phase),
			Labels:            ns.Labels,
			Annotations:       ns.Annotations,
			CreationTimestamp: ns.CreationTimestamp.Time,
		}
		namespaceInfos = append(namespaceInfos, namespaceInfo)
	}

	c.JSON(http.StatusOK, gin.H{
		"namespaces": namespaceInfos,
		"count":      len(namespaceInfos),
	})
}

// GetNamespace handles GET /api/v1/namespaces/:name
func GetNamespace(c *gin.Context) {
	namespaceName := c.Param("name")
	client := k8s.GetClient()
	if client == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "kubernetes client not initialized",
		})
		return
	}

	ns, err := client.CoreV1().Namespaces().Get(context.Background(), namespaceName, metav1.GetOptions{})
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{
			"error": err.Error(),
		})
		return
	}

	namespaceInfo := NamespaceInfo{
		Name:              ns.Name,
		Status:            string(ns.Status.Phase),
		Labels:            ns.Labels,
		Annotations:       ns.Annotations,
		CreationTimestamp: ns.CreationTimestamp.Time,
	}

	c.JSON(http.StatusOK, namespaceInfo)
}
