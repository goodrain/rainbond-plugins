import copy
import unittest
from bundle_enterprise_cleanup import bundle


class EnterpriseBundleTests(unittest.TestCase):
    def template(self):
        return {'platform_plugin': {'plugin_id': 'rainbond-enterprise-base', 'frontend_component': 'base'},
                'apps': [{'service_cname': 'base', 'component_k8s_attributes': []}], 'k8s_resources': []}

    def test_complete_installation_is_idempotent_and_contains_no_signing_secret(self):
        original = self.template()
        result = bundle(original, 'plugins')
        self.assertEqual(original, self.template())
        self.assertTrue(result['platform_plugin']['bundled_disk_cleanup'])
        self.assertEqual(bundle(result, 'plugins'), result)
        resources = result['k8s_resources']
        self.assertTrue(any(r['kind'] == 'PersistentVolumeClaim' for r in resources))
        self.assertFalse(any(r['kind'] in ('Secret', 'RBDPlugin') for r in resources))
        component = result['apps'][0]
        self.assertEqual(component['extend_method_map']['min_node'], 1)
        self.assertEqual(component['extend_method'], 'state')
        attrs = {a['name']: a['attribute_value'] for a in component['component_k8s_attributes']}
        self.assertIn('enterprise-base-disk-state', attrs['volumes'])
        self.assertIn('rainbond-enterprise-base', attrs['serviceAccountName'])

    def test_foreign_or_ambiguous_component_is_rejected(self):
        for mutate in (lambda t: t['platform_plugin'].update(plugin_id='other'),
                       lambda t: t['apps'].append(copy.deepcopy(t['apps'][0]))):
            template = self.template()
            mutate(template)
            with self.assertRaises(ValueError):
                bundle(template, 'plugins')
