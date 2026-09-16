package config

// K8sConfig K8s备份恢复配置
// 备份时从 tenant_info 表获取业务命名空间列表，不需要排除系统命名空间
type K8sConfig struct {
}

// LoadK8sConfig 加载配置
func LoadK8sConfig() *K8sConfig {
	return &K8sConfig{}
}
