package coordinator

import "testing"

func TestAdditionalEngineParameterFormats(t *testing.T) {
	for _, tc := range []struct{ engine, file, data, key string }{
		{"kafka", "server.properties", "# comment\nnum.partitions=3\nlog.retention.hours=168\n", "num.partitions"},
		{"clickhouse", "00_default_overrides.xml", "<clickhouse><max_connections>100</max_connections></clickhouse>", "max_connections"},
	} {
		entries, err := (&Engine{Type: tc.engine}).ParseParameters(map[string]string{tc.file: tc.data})
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, entry := range entries {
			if entry.Name == tc.key {
				found = true
			}
		}
		if !found {
			t.Fatalf("parameter not parsed for %s", tc.engine)
		}
	}
	if _, err := (&Engine{Type: "clickhouse"}).ParseParameters(map[string]string{"user.xml": "<broken>"}); err == nil {
		t.Fatal("malformed XML accepted")
	}
}

func TestAdditionalEngineParameterConfigurationNames(t *testing.T) {
	for kind, want := range map[string]string{"kafka": "db-kafka-combine-kafka-configuration-tpl", "clickhouse": "db-clickhouse-clickhouse-tpl"} {
		name := (&Engine{Type: kind}).GetParametersConfigMap("db")
		if name == nil || *name != want {
			t.Fatalf("incorrect parameter configuration mapping for %s", kind)
		}
	}
	if (&Engine{Type: "minio"}).GetParametersConfigMap("db") != nil {
		t.Fatal("unsupported parameters must have no configuration target")
	}
}
