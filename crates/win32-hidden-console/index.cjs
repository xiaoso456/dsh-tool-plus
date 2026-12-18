'use strict'

const fs = require('node:fs')
const path = require('node:path')

if (process.platform !== 'win32') {
  throw new Error('@xiaoso/win32-hidden-console only supports Windows')
}
const arch = process.arch
if (arch !== 'x64' && arch !== 'arm64') {
  throw new Error(`@xiaoso/win32-hidden-console: unsupported Windows architecture ${arch}`)
}

const addon = path.join(__dirname, 'bin', `win32-${arch}`, 'hidden-console.node')
if (!fs.existsSync(addon)) {
  throw new Error(`@xiaoso/win32-hidden-console: missing native addon ${addon}`)
}
module.exports = require(addon)
