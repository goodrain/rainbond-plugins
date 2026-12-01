package builder

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestClickHouseCreatesNonEmptyGeneratedAccount(t *testing.T) {
	input := newTestClusterInput("clickhouse")
	input.Version = "24.8.3"
	cluster, err := (&Engine{Type: "clickhouse"}).BuildCluster(input)
	require.NoError(t, err)
	accounts := cluster.Spec.ComponentSpecs[0].SystemAccounts
	require.Len(t, accounts, 1, "the Addon default admin account has an empty password")
	require.Equal(t, "admin", accounts[0].Name)
	require.NotNil(t, accounts[0].PasswordConfig)
	require.GreaterOrEqual(t, accounts[0].PasswordConfig.Length, int32(16))
	require.Nil(t, accounts[0].SecretRef, "the operator must generate the credential")
}
