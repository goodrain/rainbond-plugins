package k8s

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// RainbondCluster is the Schema for the rainbondclusters API
type RainbondCluster struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   RainbondClusterSpec   `json:"spec,omitempty"`
	Status RainbondClusterStatus `json:"status,omitempty"`
}

// RainbondClusterSpec defines the desired state of RainbondCluster
type RainbondClusterSpec struct {
	// RegionDatabase region数据库配置
	RegionDatabase *DatabaseConfig `json:"regionDatabase,omitempty"`

	// UIDatabase console/ui数据库配置
	UIDatabase *DatabaseConfig `json:"uiDatabase,omitempty"`
}

// DatabaseConfig 数据库配置
type DatabaseConfig struct {
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	Name     string `json:"name,omitempty"`
}

// RainbondClusterStatus defines the observed state of RainbondCluster
type RainbondClusterStatus struct {
	// Add status fields as needed
}

// RainbondClusterList contains a list of RainbondCluster
type RainbondClusterList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []RainbondCluster `json:"items"`
}
