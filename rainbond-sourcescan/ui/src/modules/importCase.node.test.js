const assert = require('assert')
const fs = require('fs')
const path = require('path')

const importer = path.join(__dirname, 'root.js')
const source = fs.readFileSync(importer, 'utf8')
const relativeImports = Array.from(
  source.matchAll(/from\s+['"](\.[^'"]+)['"]/g),
  match => match[1]
)

const assertExactCaseImport = importPath => {
  const segments = importPath.split('/')
  let currentDirectory = path.dirname(importer)

  segments.slice(0, -1).forEach(segment => {
    if (segment === '.') return
    if (segment === '..') {
      currentDirectory = path.dirname(currentDirectory)
      return
    }

    assert(
      fs.readdirSync(currentDirectory).includes(segment),
      `${importPath} uses the wrong case for directory ${segment}`
    )
    currentDirectory = path.join(currentDirectory, segment)
  })

  const basename = segments[segments.length - 1]
  const candidates = [basename, `${basename}.js`, `${basename}.jsx`, `${basename}.json`]
  const entries = fs.readdirSync(currentDirectory)

  assert(
    candidates.some(candidate => entries.includes(candidate)),
    `${importPath} does not resolve with exact filename casing`
  )
}

assert(relativeImports.length > 0, 'root.js should contain relative imports')
relativeImports.forEach(assertExactCaseImport)

console.log('SourceScan module import casing tests passed')
