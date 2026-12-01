# Supported database engines

The adapter supports the four existing engines and five additional engines.
Database versions come from installed ComponentVersions. For additional engines,
the matching ComponentDefinition and implemented ClusterDefinition topology must
also exist. Installing an upstream Addon does not enable every upstream feature.

| Engine | Implemented topology | Replicas | Client ports | Parameters | Backup method |
|---|---|---|---|---|---|
| MySQL | Existing default | Existing behavior | 3306 | Yes | xtrabackup |
| PostgreSQL | Existing default | Existing behavior | 6432 | Yes | pg-basebackup |
| Redis | replication with Sentinel | Existing behavior | 6379 | Yes | datafile |
| RabbitMQ | Existing default | Existing behavior | 5672 | No | No |
| MongoDB | replicaset | 1, 3, 5, 7 | 27017 | No | dump |
| Kafka | KRaft combined | 1 or 3, fixed after creation | 9092 | server.properties | No |
| Elasticsearch | mdit, without Kibana | 3–7; scale-out only | 9200 | No | full-backup |
| MinIO | ComponentDefinition, without ClusterDefinition | 4, fixed | 9000, 9001 | No | No |
| ClickHouse | standalone ComponentDefinition, without Keeper | 1, fixed | 9000, 8123 | XML configuration | full |

Additional engines support start, stop, restart and vertical resource changes.
MongoDB and Elasticsearch support the horizontal changes shown above. Kafka's
combined brokers are also controllers, so changing their count is not exposed.
Distributed ClickHouse, MongoDB sharding and Kafka separated mode are not exposed.
The ClickHouse standalone profile uses a data ComponentDefinition directly:
the v1.0.1 ClusterDefinition's standalone topology declares shardings, so sending
componentSpecs to that topology would not create the intended standalone layout.
These are explicit capability limits enforced by the API as well as the UI.

Volume expansion is available for MongoDB, Kafka, Elasticsearch and ClickHouse
when the StorageClass and CSI driver allow it. Storage shrinking is rejected.
Kafka's metadata volume remains separate from its expandable data volume.
MinIO volume expansion and arbitrary scale-in are not exposed by this adapter.
Being an S3 BackupRepo does not make MinIO itself a supported backup target.

Backups require an installed matching BackupPolicyTemplate/ActionSet and a Ready
BackupRepo. Restore creates a new database cluster and Rainbond component. For
additional engines, the source backup must be Completed and belong to the source
cluster. Incremental backup and point-in-time restore are not exposed.

Connection records retain the existing user/password fields and additionally
describe host, authentication type, client ports and connection options. Kafka
uses no account in this topology; applications receive KAFKA_BOOTSTRAP_SERVERS.
Its advertised broker addresses must be reachable inside Kubernetes. Additional
client ports are registered as internal Rainbond ports; Internet exposure is not
provisioned automatically. Credentials must never be copied into documentation
or logs.

Use the accompanying Rainbond Go, Console and UI changes together. The Go changes
handle peer selectors and the compound kafka-combine component name; the Console
changes handle account-free connections, multiple ports and dependency variables;
the UI consumes profile capabilities and replica/topology constraints.

The compatibility baseline is KubeBlocks API v1.0.1 and the official
[Addon v1.0.1 definitions](https://github.com/apecloud/kubeblocks-addons/tree/42a57c9fa07d350cfa9cdb93c2e32d0c27ff58f3/addons).
Compilation and fake-client tests do not validate runtime image availability,
controller/CRD compatibility, data migration, HA or backup recovery. The release
operator must verify actual client reads/writes and the supported lifecycle,
scaling and backup/restore workflows against the installed versions before
claiming environment acceptance. This change does not install or upgrade Addons.

## Restore synchronization and ClickHouse parameter files

Restore responses distinguish accepted/waiting (HTTP 202), synchronized (HTTP
200), and explicit terminal failure (HTTP 409). Console persists the source,
backup, destination and synchronization steps. Repeating the same source/backup
request resumes that record; destination detail polling also resumes it. Temporary
connection failures never delete an accepted destination. Failed destinations
are retained for inspection. An ambiguous submission is not automatically sent
again: inspect its operation before manual intervention. No source endpoints or
credentials are copied. Console must run its normal startup schema generation,
repair and migration sequence to create console_kubeblocks_restore before use;
the required-schema gate checks this table.

The plugin exposes restore_phase separately from Cluster readiness: a Running
Cluster can still have an unfinished or failed Restore OpsRequest. Update the
plugin, Console and UI together to preserve these states in the user workflow.

ClickHouse parameters are read from the installed ComponentDefinition config
bindings and the ParamConfigRenderer file list, including the separate server
and user ConfigMaps. The adapter checks each existing scalar path against the
file's CUE ParametersDefinition (using the same CUE version as KubeBlocks 1.0.1).
The UI keeps paths relative to the XML root, such as profiles.default.max_threads;
OpsRequests target the clickhouse component with the canonical
clickhouse.profiles.default.max_threads key. Unknown, immutable or ambiguous
paths are rejected; missing bound files return an error rather than a partial
editable list. Other engines keep their existing parameter behavior.
