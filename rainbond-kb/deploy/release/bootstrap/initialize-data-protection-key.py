"""Initialize a per-installation data protection key without logging its value."""
import base64
import json
import os
import pathlib
import secrets
import ssl
import urllib.error
import urllib.request

sa = pathlib.Path('/var/run/secrets/kubernetes.io/serviceaccount')
namespace = (sa / 'namespace').read_text().strip()
if namespace != 'rbd-plugins':
    raise RuntimeError('Unexpected plugin namespace')
name = os.environ.get('SECRET_NAME', 'kubeblocks-secret')
if name != 'kubeblocks-secret' and not name.startswith('kb-arm-bootstrap-check-'):
    raise RuntimeError('Unexpected secret name')
base = 'https://' + os.environ['KUBERNETES_SERVICE_HOST'] + ':' + os.environ.get('KUBERNETES_SERVICE_PORT_HTTPS', '443')
headers = {'Authorization': 'Bearer ' + (sa / 'token').read_text().strip(), 'Content-Type': 'application/json'}
context = ssl.create_default_context(cafile=str(sa / 'ca.crt'))
collection = '/api/v1/namespaces/' + namespace + '/secrets'

def request(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + path, method=method, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, context=context, timeout=20) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        if error.code in (404, 409):
            return error.code, {}
        raise RuntimeError('Kubernetes API returned status ' + str(error.code)) from None

status, existing = request('GET', collection + '/' + name)
created = False
if status == 404:
    value = base64.b64encode(secrets.token_bytes(24)).decode()
    body = {'apiVersion': 'v1', 'kind': 'Secret', 'metadata': {'name': name, 'namespace': namespace,
            'labels': {'app.kubernetes.io/part-of': 'rainbond-databases'}}, 'type': 'Opaque',
            'data': {'dataProtectionEncryptionKey': base64.b64encode(value.encode()).decode()}}
    status, existing = request('POST', collection, body)
    created = status == 201
    if status == 409:
        status, existing = request('GET', collection + '/' + name)
if status not in (200, 201) or not existing.get('data', {}).get('dataProtectionEncryptionKey'):
    raise RuntimeError('Data protection key initialization failed')
print(json.dumps({'namespace': namespace, 'secret_name': name, 'created': created, 'key_available': True}))
