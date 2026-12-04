const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function getEmbeddedWebVersion(source = path.resolve(__dirname, '../../n9e/front/statik/statik.go')) {
  const content = fs.readFileSync(source);
  if (!content.length) throw new Error(`Embedded alarm web bundle is empty: ${source}`);
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

module.exports = { getEmbeddedWebVersion };
