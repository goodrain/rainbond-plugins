"""Guard the shipped accounts and their separate discovery/license permissions."""
import json
from pathlib import Path
import unittest

import yaml

DEPLOY = Path(__file__).resolve().parents[2] / "rainbond-enterprise-logs" / "deploy"
ACCOUNT = "rainbond-enterprise-logs-promtail"
ROLE = ACCOUNT + "-pods"
FRONTEND_ACCOUNT = "rainbond-enterprise-logs-frontend"
LICENSE_ROLE = FRONTEND_ACCOUNT + "-license"
MANIFESTS = {
    "serviceaccount.yaml": ("v1", "ServiceAccount", ACCOUNT),
    "clusterrole.yaml": ("rbac.authorization.k8s.io/v1", "ClusterRole", ROLE),
    "clusterrolebinding.yaml": ("rbac.authorization.k8s.io/v1", "ClusterRoleBinding", ROLE),
    "frontend-serviceaccount.yaml": ("v1", "ServiceAccount", FRONTEND_ACCOUNT),
    "frontend-license-clusterrole.yaml": ("rbac.authorization.k8s.io/v1", "ClusterRole", LICENSE_ROLE),
    "frontend-license-clusterrolebinding.yaml": ("rbac.authorization.k8s.io/v1", "ClusterRoleBinding", LICENSE_ROLE),
}


def manifest(filename):
    return yaml.safe_load((DEPLOY / filename).read_text())


class LogsDiscoveryRBACTest(unittest.TestCase):
    def test_exactly_six_single_object_portable_manifests(self):
        files = {p.name for pattern in ("*.yaml", "*.yml") for p in DEPLOY.glob(pattern)}
        self.assertEqual(files, set(MANIFESTS))
        for filename, (api_version, kind, name) in MANIFESTS.items():
            with self.subTest(filename=filename):
                documents = list(yaml.safe_load_all((DEPLOY / filename).read_text()))
                self.assertEqual(len(documents), 1)
                self.assertEqual(documents[0]["apiVersion"], api_version)
                self.assertEqual(documents[0]["kind"], kind)
                self.assertEqual(documents[0]["metadata"], {"name": name})

    def test_role_grants_only_core_pods_list_watch(self):
        role = manifest("clusterrole.yaml")
        # An aggregationRule could add permissions despite the explicit rules.
        self.assertEqual(set(role), {"apiVersion", "kind", "metadata", "rules"})
        self.assertEqual(role["rules"], [{
            "apiGroups": [""],
            "resources": ["pods"],
            "verbs": ["list", "watch"],
        }])

    def test_binding_targets_only_the_dedicated_collector_account(self):
        account = manifest("serviceaccount.yaml")
        self.assertEqual(set(account), {"apiVersion", "kind", "metadata"})
        binding = manifest("clusterrolebinding.yaml")
        self.assertEqual(set(binding), {"apiVersion", "kind", "metadata", "roleRef", "subjects"})
        self.assertEqual(binding["roleRef"], {
            "apiGroup": "rbac.authorization.k8s.io",
            "kind": "ClusterRole",
            "name": ROLE,
        })
        self.assertEqual(binding["subjects"], [{
            "kind": "ServiceAccount",
            "name": ACCOUNT,
            "namespace": "rbd-plugins",
        }])

    def test_collector_attribute_uses_the_existing_string_schema(self):
        attribute = json.loads((DEPLOY / "collector-service-account-attribute.json").read_text())
        self.assertEqual(attribute, {
            "name": "serviceAccountName",
            "save_type": "string",
            "attribute_value": ACCOUNT,
        })

    def test_frontend_role_grants_only_named_configmap_get(self):
        role = manifest("frontend-license-clusterrole.yaml")
        # Reject aggregationRule as well as extra rules, verbs or resources.
        self.assertEqual(set(role), {"apiVersion", "kind", "metadata", "rules"})
        self.assertEqual(role["rules"], [{
            "apiGroups": [""],
            "resources": ["configmaps"],
            "resourceNames": ["rbd-license-info"],
            "verbs": ["get"],
        }])

    def test_frontend_binding_uses_a_separate_dedicated_account(self):
        account = manifest("frontend-serviceaccount.yaml")
        self.assertEqual(set(account), {"apiVersion", "kind", "metadata"})
        self.assertNotEqual(account["metadata"]["name"], "default")
        self.assertNotEqual(account["metadata"]["name"], manifest("serviceaccount.yaml")["metadata"]["name"])
        binding = manifest("frontend-license-clusterrolebinding.yaml")
        self.assertEqual(set(binding), {"apiVersion", "kind", "metadata", "roleRef", "subjects"})
        self.assertEqual(binding["roleRef"], {
            "apiGroup": "rbac.authorization.k8s.io",
            "kind": "ClusterRole",
            "name": LICENSE_ROLE,
        })
        self.assertEqual(binding["subjects"], [{
            "kind": "ServiceAccount",
            "name": FRONTEND_ACCOUNT,
            "namespace": "rbd-plugins",
        }])

    def test_frontend_attribute_uses_the_existing_string_schema(self):
        attribute = json.loads((DEPLOY / "frontend-service-account-attribute.json").read_text())
        self.assertEqual(attribute, {
            "name": "serviceAccountName",
            "save_type": "string",
            "attribute_value": FRONTEND_ACCOUNT,
        })
        collector = json.loads((DEPLOY / "collector-service-account-attribute.json").read_text())
        self.assertNotEqual(attribute["attribute_value"], collector["attribute_value"])


if __name__ == "__main__":
    unittest.main()
