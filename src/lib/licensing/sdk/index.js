"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.LicenseClient = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const crypto = __importStar(require("crypto"));
/** Tolerance for system clock rollback before offline verification is rejected (5 minutes). */
const ROLLBACK_TOLERANCE_MS = 300000;
const DEFAULT_CALL_HOME_GRACE_SECONDS = 72 * 3600;
function toLicenseState(data) {
    return {
        licensed: typeof data.licensed === 'boolean' ? data.licensed : false,
        status: typeof data.status === 'string' ? data.status : '',
        app_slug: typeof data.app_slug === 'string' ? data.app_slug : '',
        subject_type: typeof data.subject_type === 'string' ? data.subject_type : '',
        subject_value: typeof data.subject_value === 'string' ? data.subject_value : '',
        plan: typeof data.plan === 'string' ? data.plan : null,
        features: Array.isArray(data.features)
            ? data.features.filter((f) => typeof f === 'string')
            : [],
        seats_used: typeof data.seats_used === 'number' && Number.isFinite(data.seats_used) ? data.seats_used : 0,
        seat_limit: typeof data.seat_limit === 'number' && Number.isFinite(data.seat_limit) ? data.seat_limit : null,
        expires_at: typeof data.expires_at === 'string' ? data.expires_at : null,
        grace_until: typeof data.grace_until === 'string' ? data.grace_until : null,
        next_check_seconds: typeof data.next_check_seconds === 'number' && Number.isFinite(data.next_check_seconds)
            ? data.next_check_seconds
            : 0,
        reason: typeof data.reason === 'string' ? data.reason : '',
        entitlement_id: typeof data.entitlement_id === 'string' ? data.entitlement_id : null,
        license_id: typeof data.license_id === 'string' ? data.license_id : null,
        state_token: typeof data.state_token === 'string' ? data.state_token : '',
    };
}
/** Parse an ISO-8601 timestamp (trailing "Z" accepted) to epoch milliseconds, or null if invalid. */
function parseTimestampMs(value) {
    if (typeof value !== 'string')
        return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
}
class LicenseClient {
    constructor(options) {
        this.token = null;
        this.lastSeenAt = null;
        this.stateToken = null;
        this.stateCheckedAt = null;
        this.state = null;
        this.heartbeatTimer = null;
        if (options.apiKey && options.licenseKey) {
            throw new Error('Configure exactly one of apiKey or licenseKey');
        }
        this.appSlug = options.appSlug;
        this.serverUrl = options.serverUrl.replace(/\/$/, '');
        this.publicKeyPem = options.publicKeyPem;
        this.storagePath = options.storagePath
            || path.join(os.homedir(), '.applicense', `${options.appSlug}.json`);
        this.apiKey = options.apiKey;
        this.licenseKey = options.licenseKey;
        this.callHomeGraceSeconds = options.callHomeGraceSeconds ?? DEFAULT_CALL_HOME_GRACE_SECONDS;
        this.deviceFingerprint = options.deviceFingerprint ?? LicenseClient.getDeviceFingerprint();
        this.loadStoredToken();
    }
    loadStoredToken() {
        try {
            const data = JSON.parse(fs.readFileSync(this.storagePath, 'utf-8'));
            // Type guards: only accept well-formed values, reject malformed/tampered files
            if (typeof data.token === 'string') {
                this.token = data.token;
            }
            if (typeof data.last_seen_at === 'number' && Number.isFinite(data.last_seen_at)) {
                this.lastSeenAt = data.last_seen_at;
            }
            if (typeof data.state_token === 'string') {
                this.stateToken = data.state_token;
            }
            if (typeof data.state_checked_at === 'number' && Number.isFinite(data.state_checked_at)) {
                this.stateCheckedAt = data.state_checked_at;
            }
            if (data.state && typeof data.state === 'object' && !Array.isArray(data.state)) {
                this.state = data.state;
            }
        }
        catch {
            // No stored token or invalid file — first run
        }
    }
    saveToken(token) {
        this.token = token;
        this.lastSeenAt = Date.now();
        this.persistState();
    }
    persistState() {
        fs.mkdirSync(path.dirname(this.storagePath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(this.storagePath, JSON.stringify({
            token: this.token,
            last_seen_at: this.lastSeenAt,
            state_token: this.stateToken,
            state_checked_at: this.stateCheckedAt,
            state: this.state,
        }), { encoding: 'utf-8', mode: 0o600 });
        // writeFileSync mode only applies at creation — enforce for pre-existing files too
        fs.chmodSync(this.storagePath, 0o600);
    }
    static getDeviceFingerprint() {
        const raw = `${os.hostname()}${os.platform()}${os.arch()}`;
        return crypto.createHash('sha256').update(raw).digest('hex');
    }
    async activate(licenseKey, deviceName) {
        const resp = await fetch(`${this.serverUrl}/api/verify/activate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                key: licenseKey,
                app_slug: this.appSlug,
                device_fingerprint: LicenseClient.getDeviceFingerprint(),
                device_name: deviceName ?? os.hostname(),
                device_os: os.platform(),
            }),
            signal: AbortSignal.timeout(10000),
        });
        const data = await resp.json();
        if (data.valid && data.license_jwt) {
            if (this.licenseKey === undefined && this.apiKey === undefined) {
                this.licenseKey = licenseKey;
            }
            this.saveToken(data.license_jwt);
            this.startHeartbeat();
            return true;
        }
        return false;
    }
    async verify() {
        if (!this.token)
            return { valid: false, reason: 'No license token stored' };
        try {
            const resp = await fetch(`${this.serverUrl}/api/verify/check`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.token}`,
                },
                body: JSON.stringify({ app_slug: this.appSlug }),
                signal: AbortSignal.timeout(10000),
            });
            const data = await resp.json();
            if (data.valid && data.license_jwt) {
                this.saveToken(data.license_jwt);
                return { valid: true };
            }
            return { valid: false, reason: data.message ?? 'License check failed' };
        }
        catch {
            return this.verifyOffline();
        }
    }
    /**
     * Read-only license status for UI display — no DB write, no heartbeat update.
     * Returns expiry countdown, feature flags, and grace window.
     * Use verify() for enforcement; use info() for display only.
     */
    async info() {
        if (!this.token)
            return { valid: false, message: 'No license token stored' };
        try {
            const resp = await fetch(`${this.serverUrl}/api/verify/info`, {
                headers: { Authorization: `Bearer ${this.token}` },
                signal: AbortSignal.timeout(10000),
            });
            return await resp.json();
        }
        catch {
            return { valid: false, message: 'License server unreachable' };
        }
    }
    /**
     * List all active device activations for this license.
     * Useful for "N of M seats in use" UI and presenting devices to deactivate.
     */
    async listActivations() {
        if (!this.token)
            return null;
        try {
            const resp = await fetch(`${this.serverUrl}/api/verify/activations`, {
                headers: { Authorization: `Bearer ${this.token}` },
                signal: AbortSignal.timeout(10000),
            });
            return await resp.json();
        }
        catch {
            return null;
        }
    }
    async deactivate() {
        if (!this.token)
            return false;
        try {
            const resp = await fetch(`${this.serverUrl}/api/verify/deactivate`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.token}`,
                },
                body: JSON.stringify({
                    app_slug: this.appSlug,
                    device_fingerprint: LicenseClient.getDeviceFingerprint(),
                }),
                signal: AbortSignal.timeout(10000),
            });
            if (resp.ok) {
                try {
                    fs.unlinkSync(this.storagePath);
                }
                catch { }
                this.token = null;
                this.stateToken = null;
                this.stateCheckedAt = null;
                this.state = null;
                return true;
            }
        }
        catch { }
        return false;
    }
    /**
     * Offline verification against the application-pinned public key.
     * The signature, algorithm, app slug, grace window and licence expiry are all checked;
     * a stored `last_seen_at` rejects system clock rollback. Never trusts a key from disk.
     */
    verifyOffline() {
        if (!this.token)
            return { valid: false, reason: 'No license token stored' };
        const now = Date.now();
        if (typeof this.lastSeenAt === 'number' && now < this.lastSeenAt - ROLLBACK_TOLERANCE_MS) {
            return { valid: false, reason: 'System clock moved backwards' };
        }
        const parts = this.token.split('.');
        if (parts.length !== 3)
            return { valid: false, reason: 'Malformed token' };
        let header;
        try {
            header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8'));
        }
        catch {
            return { valid: false, reason: 'Malformed token' };
        }
        if (header.alg !== 'RS256') {
            return { valid: false, reason: 'Unsupported token algorithm' };
        }
        const signatureOk = crypto
            .createVerify('RSA-SHA256')
            .update(`${parts[0]}.${parts[1]}`)
            .verify(this.publicKeyPem, Buffer.from(parts[2], 'base64url'));
        if (!signatureOk)
            return { valid: false, reason: 'Invalid token signature' };
        let payload;
        try {
            payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
        }
        catch {
            return { valid: false, reason: 'Malformed token' };
        }
        if (payload.app_slug !== this.appSlug) {
            return { valid: false, reason: 'Token issued for a different application' };
        }
        const graceUntilMs = parseTimestampMs(payload.grace_until);
        if (graceUntilMs === null)
            return { valid: false, reason: 'Invalid grace_until in token' };
        if (now >= graceUntilMs)
            return { valid: false, reason: 'Offline grace period expired' };
        const expiresAtMs = parseTimestampMs(payload.expires_at);
        if (expiresAtMs !== null && now >= expiresAtMs) {
            return { valid: false, reason: 'License expired' };
        }
        this.lastSeenAt = now;
        this.persistState();
        return { valid: true, offline: true };
    }
    callHomeAuth() {
        if (!this.apiKey && !this.licenseKey) {
            throw new Error('apiKey or licenseKey is required for call-home state');
        }
        if (this.apiKey) {
            return { prefix: '/api/v1/licensing', headers: { Authorization: `Bearer ${this.apiKey}` } };
        }
        return { prefix: '/api/verify', headers: { 'X-License-Key': this.licenseKey } };
    }
    storeCallHomeState(data) {
        this.stateToken = typeof data.state_token === 'string' ? data.state_token : null;
        this.stateCheckedAt = Date.now();
        this.state = data;
        this.persistState();
        return toLicenseState(data);
    }
    async callHome(action, options, errorLabel) {
        const { prefix, headers } = this.callHomeAuth();
        const subjectType = options.subjectType ?? 'device';
        const explicitFingerprint = options.deviceFingerprint;
        let subjectValue = options.subjectValue;
        if (subjectValue === undefined) {
            if (subjectType === 'device') {
                subjectValue = explicitFingerprint ?? this.deviceFingerprint;
            }
            else {
                throw new Error('subject_value is required for non-device subjects');
            }
        }
        const body = {
            app_slug: this.appSlug,
            subject: { type: subjectType, value: subjectValue },
        };
        if (explicitFingerprint !== undefined) {
            body.device_fingerprint = explicitFingerprint;
        }
        else if (subjectType === 'device') {
            body.device_fingerprint = this.deviceFingerprint;
        }
        if (options.appVersion !== undefined) {
            body.app_version = options.appVersion;
        }
        if (options.licenseKey !== undefined) {
            body.license_key = options.licenseKey;
        }
        const resp = await fetch(`${this.serverUrl}${prefix}/${action}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10000),
        });
        if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`Call-home ${errorLabel} failed: HTTP ${resp.status}`);
        }
        const data = await resp.json();
        return this.storeCallHomeState(data);
    }
    /** Fetch current licensing state from the server and cache it. */
    async getState(options = {}) {
        return this.callHome('state', options, 'state');
    }
    /** Bind a subject (optionally redeeming a licence key) and cache the new state. */
    async bind(options = {}) {
        return this.callHome('bind', options, 'bind');
    }
    /** Verify a signed state token offline against the pinned public key and return its claims. */
    verifyStateToken(token) {
        const candidate = token ?? this.stateToken;
        if (!candidate)
            throw new Error('No state token to verify');
        const parts = candidate.split('.');
        if (parts.length !== 3)
            throw new Error('Malformed state token');
        let header;
        try {
            header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8'));
        }
        catch {
            throw new Error('Malformed state token');
        }
        if (!header || typeof header !== 'object' || header.alg !== 'RS256') {
            throw new Error('Unsupported state token algorithm');
        }
        let signatureOk = false;
        try {
            signatureOk = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), this.publicKeyPem, Buffer.from(parts[2], 'base64url'));
        }
        catch {
            signatureOk = false;
        }
        if (!signatureOk)
            throw new Error('Invalid state token signature');
        let payload;
        try {
            payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
        }
        catch {
            throw new Error('Malformed state token');
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('Malformed state token');
        }
        if (payload.app_slug !== this.appSlug) {
            throw new Error('State token issued for a different application');
        }
        return payload;
    }
    verifiedCache() {
        if (!this.stateToken || !this.state || this.stateCheckedAt === null)
            return null;
        try {
            this.verifyStateToken(this.stateToken);
        }
        catch {
            return null;
        }
        const now = Date.now();
        if (now + ROLLBACK_TOLERANCE_MS < this.stateCheckedAt)
            return null;
        return { cached: toLicenseState(this.state), ageMs: now - this.stateCheckedAt };
    }
    effectiveCachedState(cached, ageMs) {
        const nextMs = cached.next_check_seconds * 1000;
        if (ageMs < nextMs)
            return cached;
        if (!cached.licensed)
            return cached;
        if (ageMs < nextMs + this.callHomeGraceSeconds * 1000) {
            return { ...cached, licensed: true, status: 'grace', reason: 'call_home_grace' };
        }
        return { ...cached, licensed: false, status: 'unlicensed', reason: 'call_home_overdue' };
    }
    /** Return cached state while fresh, refresh when due, degrade offline via grace. */
    async checkState(options = {}) {
        const { force = false, ...requestOptions } = options;
        const cache = this.verifiedCache();
        if (cache !== null) {
            if (!force && cache.ageMs < cache.cached.next_check_seconds * 1000) {
                return cache.cached;
            }
        }
        try {
            return await this.getState(requestOptions);
        }
        catch (err) {
            if (cache !== null) {
                return this.effectiveCachedState(cache.cached, cache.ageMs);
            }
            throw err;
        }
    }
    /** Fetch the public integration metadata for an application. */
    async fetchIntegration(slug) {
        const resp = await fetch(`${this.serverUrl}/api/public/apps/${slug ?? this.appSlug}/integration`, { signal: AbortSignal.timeout(10000) });
        if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`Integration fetch failed: HTTP ${resp.status}`);
        }
        return await resp.json();
    }
    startHeartbeat() {
        if (this.heartbeatTimer)
            return;
        this.heartbeatTimer = setInterval(() => { this.verify().catch(() => { }); }, 86400 * 1000);
    }
    stopHeartbeat() {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }
}
exports.LicenseClient = LicenseClient;
