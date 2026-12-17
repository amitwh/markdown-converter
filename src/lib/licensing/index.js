'use strict'

/**
 * Zero-configuration ConcreteInfo licensing integration for Node.js / Electron
 * main-process code.
 *
 * The generated `config.json` beside this file carries the app slug, server
 * URL, pinned RS256 public key and call-home cadence. Optional environment
 * overrides: LICENSING_SERVER_URL, LICENSING_APP_SLUG, LICENSING_PUBLIC_KEY,
 * LICENSING_KEY (serial), LICENSING_API_KEY (server-side),
 * LICENSING_CALL_HOME_ENFORCED (boolean), LICENSING_STORAGE_PATH.
 *
 *   const licensing = require('./lib/licensing')
 *   const state = await licensing.checkState()
 *   if (!state.licensed) await licensing.activate(userEnteredKey)
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { LicenseClient } = require('./sdk')

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'))

function envBool(names) {
  for (const name of names) {
    const raw = process.env[name]
    if (raw === undefined || !raw.trim()) continue
    const value = raw.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(value)) return true
    if (['0', 'false', 'no', 'off'].includes(value)) return false
  }
  return undefined
}

const enforcedOverride = envBool([
  'LICENSING_CALL_HOME_ENFORCED',
  'CALL_HOME_ENFORCED',
  'call_home.enforced',
])
if (enforcedOverride !== undefined) {
  config.call_home = { ...(config.call_home || {}), enforced: enforcedOverride }
}

function resolved() {
  return {
    appSlug: process.env.LICENSING_APP_SLUG || config.app_slug,
    serverUrl: (process.env.LICENSING_SERVER_URL || config.server_url).replace(/\/+$/, ''),
    publicKeyPem: process.env.LICENSING_PUBLIC_KEY || config.public_key,
    apiKey: process.env.LICENSING_API_KEY || undefined,
    licenseKey: process.env.LICENSING_KEY || undefined,
    storagePath:
      process.env.LICENSING_STORAGE_PATH ||
      path.join(os.homedir(), '.applicense', `${config.app_slug}.json`),
    callHomeGraceSeconds:
      Number((config.call_home && config.call_home.grace_hours) || 72) * 3600,
  }
}

let client = null

function getClient() {
  if (client) return client
  const cfg = resolved()
  if (cfg.apiKey && cfg.licenseKey) {
    throw new Error('Set only one of LICENSING_API_KEY or LICENSING_KEY')
  }
  client = new LicenseClient({
    appSlug: cfg.appSlug,
    serverUrl: cfg.serverUrl,
    publicKeyPem: cfg.publicKeyPem,
    storagePath: cfg.storagePath,
    apiKey: cfg.apiKey,
    licenseKey: cfg.licenseKey,
    callHomeGraceSeconds: cfg.callHomeGraceSeconds,
  })
  return client
}

async function activate(licenseKey, deviceName) {
  const ok = await getClient().activate(licenseKey, deviceName)
  if (ok && !process.env.LICENSING_API_KEY && !process.env.LICENSING_KEY) {
    // The SDK retains the serial key for call-home state in this process.
  }
  return ok
}

async function verify() {
  try {
    return await getClient().verify()
  } catch (err) {
    return { valid: false, reason: err.message }
  }
}

async function checkState(options = {}) {
  return getClient().checkState(options)
}

async function bind(options = {}) {
  return getClient().bind(options)
}

async function status(options = {}) {
  try {
    return await checkState(options)
  } catch (err) {
    return {
      licensed: false,
      status: 'unavailable',
      app_slug: config.app_slug,
      features: [],
      reason: err.message,
    }
  }
}

async function requireLicensed(options = {}) {
  const state = await checkState(options)
  if (!state.licensed) {
    const reason = state.reason || state.status || 'License required'
    const error = new Error(`License required: ${reason}`)
    error.state = state
    throw error
  }
  return state
}

async function hasFeature(feature, options = {}) {
  try {
    const state = await checkState(options)
    return Boolean(state.licensed && Array.isArray(state.features) && state.features.includes(feature))
  } catch {
    return false
  }
}

async function deactivate() {
  try {
    return await getClient().deactivate()
  } catch {
    return false
  }
}

async function fetchIntegration(slug) {
  return getClient().fetchIntegration(slug)
}

module.exports = {
  config,
  LicenseClient,
  getClient,
  activate,
  verify,
  checkState,
  bind,
  status,
  requireLicensed,
  hasFeature,
  deactivate,
  fetchIntegration,
}
