/**
 * @jest-environment jsdom
 *
 * Tests for the CAMS2 Diagnostics & Error Reports dialog (v5, M7.5). Exercises
 * the real modal DOM with an injected `invoke` adapter that mirrors the main
 * process IPC contract.
 */

require('../src/utils/ModalManager'); // sets window.ModalManager for the dialog
window.Lucide = { createIcons: jest.fn() };

const fs = require('fs');
const path = require('path');

const {
  showDiagnosticsDialog,
  closeDiagnosticsDialog,
  isDiagnosticsDialogOpen,
} = require('../src/renderer/diagnostics-dialog');

const CONSENT_COPY =
  'Diagnostics are off by default. When enabled, app errors are stored only on this device in a redacted form (emails, API keys, tokens and home paths removed). Nothing is uploaded automatically.';

const flush = async () => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sampleStats(overrides = {}) {
  return {
    enabled: false,
    eventCount: 0,
    maxEvents: 100,
    oldest: null,
    newest: null,
    ...overrides,
  };
}

function sampleEvent(overrides = {}) {
  return {
    id: 'evt-1',
    timestamp: '2027-01-01T10:00:00+05:30',
    level: 'error',
    message: 'TypeError: boom',
    stack: 'TypeError: boom\n    at render (app.js:10:5)',
    context: { source: 'renderer', code: 'E_BOOM' },
    appVersion: '5.0.0',
    platform: 'linux',
    ...overrides,
  };
}

function makeInvoke(handlers = {}) {
  return jest.fn((channel, payload) => {
    if (Object.prototype.hasOwnProperty.call(handlers, channel)) {
      const handler = handlers[channel];
      return Promise.resolve(typeof handler === 'function' ? handler(payload) : handler);
    }
    switch (channel) {
      case 'diagnostics:status':
        return Promise.resolve({ enabled: false, stats: null });
      case 'diagnostics:list':
        return Promise.resolve([]);
      case 'diagnostics:set-enabled':
        return Promise.resolve({
          enabled: payload === true,
          stats: sampleStats({ enabled: payload === true }),
        });
      case 'diagnostics:report':
        return Promise.resolve('MarkdownConverter Diagnostics Report');
      case 'diagnostics:export':
        return Promise.resolve('{"enabled":false,"events":[]}');
      case 'diagnostics:clear':
        return Promise.resolve({ success: true, stats: sampleStats({ enabled: true }) });
      case 'save-text-file':
        return Promise.resolve({ canceled: true });
      default:
        return Promise.reject(new Error(`Unexpected channel: ${channel}`));
    }
  });
}

function dialogEl() {
  return document.getElementById('diagnostics-dialog');
}

function q(role) {
  const modal = dialogEl();
  return modal ? modal.querySelector(`[data-role="${role}"]`) : null;
}

function click(role) {
  q(role).click();
}

afterEach(async () => {
  jest.useRealTimers();
  closeDiagnosticsDialog();
  await flush();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  delete window.__xss;
});

describe('Diagnostics dialog shell and loading', () => {
  it('opens the CAMS2 modal shell and renders status, stats, and events safely', async () => {
    const tsOldest = '2027-01-01T10:00:00+05:30';
    const tsNewest = '2027-01-01T10:05:00+05:30';
    const xssMessage = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
    const events = [
      sampleEvent({
        id: 'evt-new',
        timestamp: tsNewest,
        level: 'error',
        message: xssMessage,
        context: {
          source: '<b>renderer</b>',
          token: '[REDACTED]',
          path: '/home/u/app',
          extra: 'fourth',
        },
        stack: '<script>window.__xss=3</script>\n  at render',
      }),
      sampleEvent({
        id: 'evt-warn',
        timestamp: tsOldest,
        level: 'warn',
        message: 'Slow render',
        stack: '',
        context: {},
      }),
      sampleEvent({
        id: 'evt-info',
        timestamp: tsOldest,
        level: 'info',
        message: 'Info note',
        stack: '',
        context: null,
      }),
    ];
    const invoke = makeInvoke({
      'diagnostics:status': {
        enabled: true,
        stats: {
          enabled: true,
          eventCount: 3,
          maxEvents: 100,
          oldest: tsOldest,
          newest: tsNewest,
        },
      },
      'diagnostics:list': events,
    });
    const deps = { invoke, copyText: jest.fn(() => Promise.resolve()), notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    const modal = dialogEl();
    expect(modal).not.toBeNull();
    expect(modal.classList.contains('modal')).toBe(true);
    expect(modal.classList.contains('open')).toBe(true);
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');
    expect(modal.getAttribute('aria-labelledby')).toBe('diagnostics-title');
    expect(document.getElementById('diagnostics-title').textContent).toBe(
      'Diagnostics & Error Reports'
    );
    expect(modal.querySelector('.modal-content').classList.contains('large')).toBe(true);
    expect(modal.querySelector('.modal-close i[data-lucide="x"]')).not.toBeNull();
    expect(modal.querySelector('.modal-backdrop[data-close]')).not.toBeNull();
    expect(window.Lucide.createIcons).toHaveBeenCalled();

    expect(invoke).toHaveBeenCalledWith('diagnostics:status');
    expect(invoke).toHaveBeenCalledWith('diagnostics:list');

    expect(document.getElementById('diagnostics-consent-copy').textContent).toBe(CONSENT_COPY);
    const enabled = q('enabled');
    expect(enabled.type).toBe('checkbox');
    expect(enabled.checked).toBe(true);
    expect(enabled.closest('label').textContent).toContain('Enable local diagnostics capture');
    expect(enabled.getAttribute('aria-describedby')).toBe('diagnostics-consent-copy');
    expect(document.activeElement).toBe(enabled);

    expect(q('summary').textContent).toBe(
      `3 / 100 events stored · Oldest: ${tsOldest} · Newest: ${tsNewest}`
    );
    expect(q('status').classList.contains('hidden')).toBe(true);
    expect(q('report-preview').classList.contains('hidden')).toBe(true);

    const rows = Array.from(q('events').querySelectorAll('[data-role="event"]'));
    expect(rows).toHaveLength(3);

    const first = rows[0];
    expect(first.dataset.eventId).toBe('evt-new');
    expect(first.dataset.level).toBe('error');
    expect(first.querySelector('.diagnostics-event-time').textContent).toBe(tsNewest);
    expect(first.querySelector('.diagnostics-event-level').textContent).toBe('error');
    const message = first.querySelector('.diagnostics-event-message');
    expect(message.textContent).toBe(xssMessage);
    expect(message.title).toBe(xssMessage);
    expect(first.querySelector('.diagnostics-event-context').textContent).toBe(
      'source: <b>renderer</b> · token: [REDACTED] · path: /home/u/app · +1 more'
    );
    const details = first.querySelector('details.diagnostics-event-stack');
    expect(details.querySelector('summary').textContent).toBe('Stack');
    expect(details.querySelector('pre').textContent).toBe(
      '<script>window.__xss=3</script>\n  at render'
    );

    expect(q('events').querySelector('script')).toBeNull();
    expect(q('events').querySelector('img')).toBeNull();
    expect(q('events').querySelector('b')).toBeNull();
    expect(window.__xss).toBeUndefined();

    expect(rows[1].querySelector('.diagnostics-event-level').textContent).toBe('warn');
    expect(rows[1].querySelector('details')).toBeNull();
    expect(rows[1].querySelector('.diagnostics-event-context')).toBeNull();
    expect(rows[2].querySelector('.diagnostics-event-level').textContent).toBe('info');

    expect(q('clear').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('caps long event messages at 300 characters and keeps the full text in the title', async () => {
    const longMessage = 'x'.repeat(400);
    const invoke = makeInvoke({
      'diagnostics:status': {
        enabled: true,
        stats: sampleStats({ enabled: true, eventCount: 1 }),
      },
      'diagnostics:list': [sampleEvent({ message: longMessage })],
    });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    const message = q('events').querySelector('.diagnostics-event-message');
    expect(message.textContent.length).toBe(300);
    expect(message.textContent.endsWith('…')).toBe(true);
    expect(message.title).toBe(longMessage);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows disabled summary and empty state when diagnostics are off', async () => {
    const invoke = makeInvoke({
      'diagnostics:status': { enabled: false, stats: null },
      'diagnostics:list': [],
    });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    expect(q('summary').textContent).toBe('Diagnostics disabled');
    expect(q('events').textContent).toBe('Enable diagnostics to start capturing errors.');
    expect(q('enabled').checked).toBe(false);
    expect(q('clear').disabled).toBe(true);
    expect(q('refresh').disabled).toBe(false);
    expect(q('copy-report').disabled).toBe(false);
    expect(q('export-json').disabled).toBe(false);
    expect(q('report-preview').classList.contains('hidden')).toBe(true);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows the enabled empty state with a zero-count summary', async () => {
    const invoke = makeInvoke({
      'diagnostics:status': {
        enabled: true,
        stats: sampleStats({ enabled: true, eventCount: 0, maxEvents: 100 }),
      },
      'diagnostics:list': [],
    });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    expect(q('summary').textContent).toBe('0 / 100 events stored');
    expect(q('events').textContent).toBe('No events recorded yet.');
    expect(q('enabled').checked).toBe(true);
    expect(q('clear').disabled).toBe(true);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('falls back to window.electronAPI.invoke when deps.invoke is omitted', async () => {
    const original = window.electronAPI.invoke;
    const invoke = makeInvoke();
    window.electronAPI.invoke = invoke;
    try {
      const promise = showDiagnosticsDialog({});
      await flush();
      expect(invoke).toHaveBeenCalledWith('diagnostics:status');
      expect(invoke).toHaveBeenCalledWith('diagnostics:list');
      expect(q('summary').textContent).toBe('Diagnostics disabled');
      closeDiagnosticsDialog();
      await expect(promise).resolves.toBe(false);
    } finally {
      window.electronAPI.invoke = original;
    }
  });
});

describe('Consent toggle', () => {
  it('enables and disables capture through IPC and updates summary and status', async () => {
    const invoke = makeInvoke();
    const deps = { invoke, notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    const enabled = q('enabled');
    expect(enabled.checked).toBe(false);
    expect(q('summary').textContent).toBe('Diagnostics disabled');

    enabled.checked = true;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    expect(invoke).toHaveBeenCalledWith('diagnostics:set-enabled', true);
    expect(enabled.disabled).toBe(true);
    expect(q('refresh').disabled).toBe(true);
    expect(q('status').textContent).toBe('Enabling diagnostics…');
    await flush();

    expect(enabled.disabled).toBe(false);
    expect(enabled.checked).toBe(true);
    expect(q('summary').textContent).toBe('0 / 100 events stored');
    expect(q('status').textContent).toBe('Diagnostics enabled.');
    expect(q('status').classList.contains('diagnostics-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Diagnostics enabled.', 'success');
    expect(q('events').textContent).toBe('No events recorded yet.');

    enabled.checked = false;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    expect(invoke).toHaveBeenCalledWith('diagnostics:set-enabled', false);
    await flush();

    expect(enabled.checked).toBe(false);
    expect(q('summary').textContent).toBe('Diagnostics disabled');
    expect(q('status').textContent).toBe('Diagnostics disabled.');
    expect(q('events').textContent).toBe('Enable diagnostics to start capturing errors.');
    expect(deps.notify).toHaveBeenCalledWith('Diagnostics disabled.', 'success');

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('reverts the checkbox and reports a sanitized error when enabling fails', async () => {
    const invoke = makeInvoke({
      'diagnostics:set-enabled': () => Promise.reject(new Error('  <b>denied</b>\n   reason\t')),
    });
    const deps = { invoke, notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    const enabled = q('enabled');
    enabled.checked = true;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(enabled.checked).toBe(false);
    expect(enabled.disabled).toBe(false);
    expect(q('status').textContent).toBe('<b>denied</b> reason');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('status').querySelector('b')).toBeNull();
    expect(deps.notify).toHaveBeenCalledWith('<b>denied</b> reason', 'error');
    expect(q('summary').textContent).toBe('Diagnostics disabled');
    expect(q('refresh').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('keeps diagnostics enabled and reverts the checkbox when disabling fails', async () => {
    const stats = sampleStats({ enabled: true, eventCount: 1 });
    const invoke = makeInvoke({
      'diagnostics:status': { enabled: true, stats },
      'diagnostics:list': [sampleEvent()],
      'diagnostics:set-enabled': () => Promise.reject({ code: 'E_IO' }),
    });
    const promise = showDiagnosticsDialog({ invoke, notify: jest.fn() });
    await flush();

    const enabled = q('enabled');
    expect(enabled.checked).toBe(true);
    enabled.checked = false;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(enabled.checked).toBe(true);
    expect(q('summary').textContent).toBe('1 / 100 events stored');
    expect(q('status').textContent).toBe('Could not update diagnostics setting.');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('events').querySelectorAll('[data-role="event"]')).toHaveLength(1);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('handles a synchronous throw from invoke gracefully', async () => {
    const invoke = jest.fn((channel) => {
      if (channel === 'diagnostics:status') return Promise.resolve({ enabled: false, stats: null });
      if (channel === 'diagnostics:list') return Promise.resolve([]);
      if (channel === 'diagnostics:set-enabled') throw new Error('sync\nfailure');
      return Promise.reject(new Error('unexpected'));
    });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    const enabled = q('enabled');
    enabled.checked = true;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(enabled.checked).toBe(false);
    expect(enabled.disabled).toBe(false);
    expect(q('status').textContent).toBe('sync failure');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Refresh', () => {
  it('reloads status and events and announces the refresh', async () => {
    let enabled = false;
    let stats = null;
    let events = [];
    const invoke = makeInvoke({
      'diagnostics:status': () => ({ enabled, stats }),
      'diagnostics:list': () => events,
    });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();
    expect(q('summary').textContent).toBe('Diagnostics disabled');

    enabled = true;
    stats = sampleStats({
      enabled: true,
      eventCount: 1,
      oldest: '2027-01-01T10:00:00+05:30',
      newest: '2027-01-01T10:00:00+05:30',
    });
    events = [sampleEvent()];

    click('refresh');
    expect(q('status').textContent).toBe('Refreshing diagnostics…');
    expect(q('refresh').disabled).toBe(true);
    expect(q('copy-report').disabled).toBe(true);
    expect(q('export-json').disabled).toBe(true);
    expect(q('clear').disabled).toBe(true);
    expect(q('enabled').disabled).toBe(false);
    await flush();

    expect(q('summary').textContent).toBe(
      '1 / 100 events stored · Oldest: 2027-01-01T10:00:00+05:30 · Newest: 2027-01-01T10:00:00+05:30'
    );
    expect(q('events').querySelectorAll('[data-role="event"]')).toHaveLength(1);
    expect(q('enabled').checked).toBe(true);
    expect(q('clear').disabled).toBe(false);
    expect(q('refresh').disabled).toBe(false);
    expect(q('status').textContent).toBe('Diagnostics refreshed.');
    expect(q('status').classList.contains('diagnostics-status--success')).toBe(true);
    expect(invoke.mock.calls.filter(([channel]) => channel === 'diagnostics:status')).toHaveLength(
      2
    );
    expect(invoke.mock.calls.filter(([channel]) => channel === 'diagnostics:list')).toHaveLength(2);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Copy report', () => {
  it('copies the report through deps.copyText', async () => {
    const invoke = makeInvoke({ 'diagnostics:report': 'REPORT BODY' });
    const deps = { invoke, copyText: jest.fn(() => Promise.resolve()), notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    click('copy-report');
    expect(q('copy-report').disabled).toBe(true);
    expect(q('status').textContent).toBe('Preparing report…');
    await flush();

    expect(invoke).toHaveBeenCalledWith('diagnostics:report');
    expect(deps.copyText).toHaveBeenCalledWith('REPORT BODY');
    expect(q('report-preview').classList.contains('hidden')).toBe(true);
    expect(q('report-preview').textContent).toBe('');
    expect(q('status').textContent).toBe('Report copied to clipboard.');
    expect(q('status').classList.contains('diagnostics-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Report copied to clipboard.', 'success');
    expect(q('copy-report').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('shows a report preview when copyText is unavailable', async () => {
    const invoke = makeInvoke({ 'diagnostics:report': 'REPORT BODY\nline two' });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    click('copy-report');
    await flush();

    const preview = q('report-preview');
    expect(preview.classList.contains('hidden')).toBe(false);
    expect(preview.textContent).toBe('REPORT BODY\nline two');
    expect(q('status').textContent).toBe('Report ready — preview shown below.');
    expect(q('status').classList.contains('diagnostics-status--info')).toBe(true);
    expect(q('copy-report').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports copyText failures and re-enables controls', async () => {
    const invoke = makeInvoke({ 'diagnostics:report': 'REPORT BODY' });
    const deps = {
      invoke,
      copyText: jest.fn(() => Promise.reject(new Error(' clipboard\nlocked '))),
      notify: jest.fn(),
    };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    click('copy-report');
    await flush();

    expect(q('status').textContent).toBe('clipboard locked');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('clipboard locked', 'error');
    expect(q('copy-report').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports report request failures and empty reports', async () => {
    const failing = makeInvoke({
      'diagnostics:report': () => Promise.reject(new Error('report\n failed')),
    });
    const p1 = showDiagnosticsDialog({ invoke: failing });
    await flush();
    click('copy-report');
    await flush();
    expect(q('status').textContent).toBe('report failed');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('copy-report').disabled).toBe(false);
    closeDiagnosticsDialog();
    await expect(p1).resolves.toBe(false);

    const empty = makeInvoke({ 'diagnostics:report': '' });
    const p2 = showDiagnosticsDialog({ invoke: empty });
    await flush();
    click('copy-report');
    await flush();
    expect(q('status').textContent).toBe('Could not build diagnostics report.');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('copy-report').disabled).toBe(false);
    closeDiagnosticsDialog();
    await expect(p2).resolves.toBe(false);
  });
});

describe('Export JSON', () => {
  it('saves through save-text-file with an IST-dated filename and resolves changed on close', async () => {
    const exportJson = '{"enabled":false,"events":[]}';
    const invoke = makeInvoke({
      'diagnostics:export': exportJson,
      'save-text-file': { canceled: false, path: '/tmp/diagnostics.json' },
    });
    const deps = { invoke, notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    click('export-json');
    expect(q('export-json').disabled).toBe(true);
    expect(q('status').textContent).toBe('Preparing export…');
    await flush();

    const expectedDate = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
    expect(invoke).toHaveBeenCalledWith('diagnostics:export');
    expect(invoke).toHaveBeenCalledWith('save-text-file', {
      content: exportJson,
      defaultName: `diagnostics-${expectedDate}.json`,
      title: 'Export Diagnostics',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    expect(q('status').textContent).toBe('Diagnostics exported to /tmp/diagnostics.json');
    expect(q('status').classList.contains('diagnostics-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Diagnostics exported.', 'success');
    expect(q('export-json').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('treats a canceled save dialog as informational and not a state change', async () => {
    const invoke = makeInvoke({ 'save-text-file': { canceled: true } });
    const deps = { invoke, notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    click('export-json');
    await flush();

    expect(q('status').textContent).toBe('Export canceled.');
    expect(q('status').classList.contains('diagnostics-status--info')).toBe(true);
    expect(deps.notify).not.toHaveBeenCalled();
    expect(q('export-json').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports errors from diagnostics:export and save-text-file', async () => {
    const exportFail = makeInvoke({
      'diagnostics:export': () => Promise.reject(new Error(' export\n broke ')),
    });
    const p1 = showDiagnosticsDialog({ invoke: exportFail });
    await flush();
    click('export-json');
    await flush();
    expect(q('status').textContent).toBe('export broke');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('export-json').disabled).toBe(false);
    closeDiagnosticsDialog();
    await expect(p1).resolves.toBe(false);

    const saveFail = makeInvoke({
      'save-text-file': () => Promise.reject(new Error('disk full')),
    });
    const p2 = showDiagnosticsDialog({ invoke: saveFail });
    await flush();
    click('export-json');
    await flush();
    expect(q('status').textContent).toBe('disk full');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('export-json').disabled).toBe(false);
    closeDiagnosticsDialog();
    await expect(p2).resolves.toBe(false);
  });

  it('reports an error for empty export content or a malformed save result', async () => {
    const emptyExport = makeInvoke({ 'diagnostics:export': '' });
    const p1 = showDiagnosticsDialog({ invoke: emptyExport });
    await flush();
    click('export-json');
    await flush();
    expect(q('status').textContent).toBe('Could not export diagnostics.');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('export-json').disabled).toBe(false);
    closeDiagnosticsDialog();
    await expect(p1).resolves.toBe(false);

    const malformedSave = makeInvoke({ 'save-text-file': {} });
    const p2 = showDiagnosticsDialog({ invoke: malformedSave });
    await flush();
    click('export-json');
    await flush();
    expect(q('status').textContent).toBe('Could not export diagnostics.');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('export-json').disabled).toBe(false);
    closeDiagnosticsDialog();
    await expect(p2).resolves.toBe(false);
  });
});

describe('Clear events', () => {
  it('requires two clicks before calling diagnostics:clear and resolves changed on close', async () => {
    const stats = sampleStats({
      enabled: true,
      eventCount: 2,
      oldest: '2027-01-01T10:00:00+05:30',
      newest: '2027-01-01T10:05:00+05:30',
    });
    const invoke = makeInvoke({
      'diagnostics:status': { enabled: true, stats },
      'diagnostics:list': [sampleEvent(), sampleEvent({ id: 'evt-2' })],
      'diagnostics:clear': {
        success: true,
        stats: sampleStats({ enabled: true, eventCount: 0 }),
      },
    });
    const deps = { invoke, notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    const clear = q('clear');
    expect(clear.disabled).toBe(false);
    expect(clear.textContent).toBe('Clear events');

    clear.click();
    expect(invoke.mock.calls.some(([channel]) => channel === 'diagnostics:clear')).toBe(false);
    expect(clear.textContent).toBe('Confirm clear?');
    expect(q('status').textContent).toBe(
      'Click again within 3 seconds to clear all stored events.'
    );
    expect(q('status').classList.contains('diagnostics-status--info')).toBe(true);

    clear.click();
    expect(invoke).toHaveBeenCalledWith('diagnostics:clear');
    expect(clear.disabled).toBe(true);
    expect(clear.textContent).toBe('Clear events');
    await flush();

    expect(q('events').textContent).toBe('No events recorded yet.');
    expect(q('summary').textContent).toBe('0 / 100 events stored');
    expect(q('status').textContent).toBe('Diagnostics events cleared.');
    expect(q('status').classList.contains('diagnostics-status--success')).toBe(true);
    expect(deps.notify).toHaveBeenCalledWith('Diagnostics events cleared.', 'success');
    expect(clear.disabled).toBe(true);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('resets the confirmation after 3 seconds and on close', async () => {
    jest.useFakeTimers();
    const invoke = makeInvoke({
      'diagnostics:status': {
        enabled: true,
        stats: sampleStats({ enabled: true, eventCount: 1 }),
      },
      'diagnostics:list': [sampleEvent()],
    });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    const clear = q('clear');
    clear.click();
    expect(clear.textContent).toBe('Confirm clear?');
    jest.advanceTimersByTime(2999);
    expect(clear.textContent).toBe('Confirm clear?');
    jest.advanceTimersByTime(1);
    expect(clear.textContent).toBe('Clear events');
    expect(invoke.mock.calls.some(([channel]) => channel === 'diagnostics:clear')).toBe(false);

    clear.click();
    expect(clear.textContent).toBe('Confirm clear?');
    closeDiagnosticsDialog();
    expect(clear.textContent).toBe('Clear events');
    await expect(promise).resolves.toBe(false);
    jest.advanceTimersByTime(5000);
    expect(clear.textContent).toBe('Clear events');
  });

  it('keeps events and reports an error when clear fails', async () => {
    const invoke = makeInvoke({
      'diagnostics:status': {
        enabled: true,
        stats: sampleStats({ enabled: true, eventCount: 1 }),
      },
      'diagnostics:list': [sampleEvent()],
      'diagnostics:clear': { success: false },
    });
    const deps = { invoke, notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    q('clear').click();
    q('clear').click();
    await flush();

    expect(q('status').textContent).toBe('Could not clear diagnostics events.');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('events').querySelectorAll('[data-role="event"]')).toHaveLength(1);
    expect(q('clear').disabled).toBe(false);
    expect(q('clear').textContent).toBe('Clear events');

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('reports a rejected clear call and re-enables the button', async () => {
    const invoke = makeInvoke({
      'diagnostics:status': {
        enabled: true,
        stats: sampleStats({ enabled: true, eventCount: 1 }),
      },
      'diagnostics:list': [sampleEvent()],
      'diagnostics:clear': () => Promise.reject(new Error('clear\n failed')),
    });
    const promise = showDiagnosticsDialog({ invoke, notify: jest.fn() });
    await flush();

    q('clear').click();
    q('clear').click();
    await flush();

    expect(q('status').textContent).toBe('clear failed');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    expect(q('events').querySelectorAll('[data-role="event"]')).toHaveLength(1);
    expect(q('clear').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });
});

describe('Busy state and races', () => {
  it('disables action controls while the initial load is pending and keeps the checkbox focused', async () => {
    const statusDeferred = deferred();
    const listDeferred = deferred();
    const invoke = jest.fn((channel) => {
      if (channel === 'diagnostics:status') return statusDeferred.promise;
      if (channel === 'diagnostics:list') return listDeferred.promise;
      return Promise.reject(new Error('unexpected'));
    });
    const promise = showDiagnosticsDialog({ invoke });

    expect(isDiagnosticsDialogOpen()).toBe(true);
    expect(q('refresh').disabled).toBe(true);
    expect(q('copy-report').disabled).toBe(true);
    expect(q('export-json').disabled).toBe(true);
    expect(q('clear').disabled).toBe(true);
    expect(q('enabled').disabled).toBe(false);
    expect(document.activeElement).toBe(q('enabled'));
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');

    statusDeferred.resolve({
      enabled: true,
      stats: sampleStats({ enabled: true, eventCount: 0 }),
    });
    listDeferred.resolve([]);
    await flush();

    expect(q('refresh').disabled).toBe(false);
    expect(q('copy-report').disabled).toBe(false);
    expect(q('export-json').disabled).toBe(false);
    expect(q('clear').disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');
    expect(q('summary').textContent).toBe('0 / 100 events stored');

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('disables controls while a toggle is being saved', async () => {
    const toggleDeferred = deferred();
    const invoke = makeInvoke({ 'diagnostics:set-enabled': () => toggleDeferred.promise });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    const enabled = q('enabled');
    enabled.checked = true;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));

    expect(enabled.disabled).toBe(true);
    expect(q('refresh').disabled).toBe(true);
    expect(q('copy-report').disabled).toBe(true);
    expect(q('export-json').disabled).toBe(true);
    expect(q('clear').disabled).toBe(true);
    expect(dialogEl().getAttribute('aria-busy')).toBe('true');

    toggleDeferred.resolve({
      enabled: true,
      stats: sampleStats({ enabled: true, eventCount: 0 }),
    });
    await flush();

    expect(enabled.disabled).toBe(false);
    expect(q('refresh').disabled).toBe(false);
    expect(dialogEl().getAttribute('aria-busy')).toBe('false');

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(true);
  });

  it('ignores a pending load that resolves after the dialog closes', async () => {
    const statusDeferred = deferred();
    const listDeferred = deferred();
    const invoke = jest.fn((channel) => {
      if (channel === 'diagnostics:status') return statusDeferred.promise;
      if (channel === 'diagnostics:list') return listDeferred.promise;
      return Promise.reject(new Error('unexpected'));
    });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);

    statusDeferred.resolve({
      enabled: true,
      stats: sampleStats({ enabled: true, eventCount: 1 }),
    });
    listDeferred.resolve([sampleEvent({ message: '<script>window.__xss = 1</script>' })]);
    await flush();

    expect(q('enabled').checked).toBe(false);
    expect(q('summary').textContent).toBe('Diagnostics disabled');
    expect(q('events').querySelectorAll('[data-role="event"]')).toHaveLength(0);
    expect(isDiagnosticsDialogOpen()).toBe(false);
    expect(q('status').classList.contains('hidden')).toBe(true);
  });

  it('ignores a pending toggle that resolves after the dialog closes', async () => {
    const toggleDeferred = deferred();
    const invoke = makeInvoke({ 'diagnostics:set-enabled': () => toggleDeferred.promise });
    const deps = { invoke, notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    const enabled = q('enabled');
    enabled.checked = true;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);

    toggleDeferred.resolve({
      enabled: true,
      stats: sampleStats({ enabled: true, eventCount: 0 }),
    });
    await flush();

    expect(deps.notify).not.toHaveBeenCalled();
    expect(isDiagnosticsDialogOpen()).toBe(false);
    expect(q('status').textContent).not.toBe('Diagnostics enabled.');

    const second = showDiagnosticsDialog({ invoke: makeInvoke() });
    await flush();
    expect(q('enabled').checked).toBe(false);
    expect(q('summary').textContent).toBe('Diagnostics disabled');
    closeDiagnosticsDialog();
    await expect(second).resolves.toBe(false);
  });

  it('does not let an in-flight load overwrite a toggle that started after it', async () => {
    const statusDeferred = deferred();
    const listDeferred = deferred();
    const invoke = makeInvoke({
      'diagnostics:status': () => statusDeferred.promise,
      'diagnostics:list': () => listDeferred.promise,
      'diagnostics:set-enabled': {
        enabled: true,
        stats: sampleStats({ enabled: true, eventCount: 0 }),
      },
    });
    const promise = showDiagnosticsDialog({ invoke });
    await flush();

    const enabled = q('enabled');
    enabled.checked = true;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    expect(q('summary').textContent).toBe('0 / 100 events stored');
    expect(enabled.checked).toBe(true);

    statusDeferred.resolve({ enabled: false, stats: null });
    listDeferred.resolve([]);
    await flush();

    expect(q('summary').textContent).toBe('0 / 100 events stored');
    expect(enabled.checked).toBe(true);
    expect(q('refresh').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(true);
  });
});

describe('Closing and DOM lifecycle', () => {
  it('closes via backdrop and resolves false when nothing changed', async () => {
    const promise = showDiagnosticsDialog({ invoke: makeInvoke() });
    await flush();

    dialogEl().querySelector('.modal-backdrop').click();
    await expect(promise).resolves.toBe(false);
    expect(isDiagnosticsDialogOpen()).toBe(false);
    expect(dialogEl().classList.contains('open')).toBe(false);
  });

  it('closes via the footer Close button', async () => {
    const promise = showDiagnosticsDialog({ invoke: makeInvoke() });
    await flush();

    click('close');
    await expect(promise).resolves.toBe(false);
    expect(isDiagnosticsDialogOpen()).toBe(false);
  });

  it('closes via the header close button and the Escape key', async () => {
    const p1 = showDiagnosticsDialog({ invoke: makeInvoke() });
    await flush();
    dialogEl().querySelector('.modal-close').click();
    await expect(p1).resolves.toBe(false);
    expect(isDiagnosticsDialogOpen()).toBe(false);

    const p2 = showDiagnosticsDialog({ invoke: makeInvoke() });
    await flush();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect(p2).resolves.toBe(false);
    expect(isDiagnosticsDialogOpen()).toBe(false);
  });

  it('rebuilds a detached dialog DOM when reopened', async () => {
    const invoke = makeInvoke();
    const first = showDiagnosticsDialog({ invoke });
    await flush();
    const firstEl = dialogEl();
    firstEl.remove();
    expect(firstEl.isConnected).toBe(false);

    const second = showDiagnosticsDialog({ invoke });
    await flush();
    const rebuilt = dialogEl();
    expect(rebuilt).not.toBeNull();
    expect(rebuilt).not.toBe(firstEl);
    expect(rebuilt.isConnected).toBe(true);
    expect(rebuilt.classList.contains('open')).toBe(true);
    expect(isDiagnosticsDialogOpen()).toBe(true);
    expect(invoke.mock.calls.filter(([channel]) => channel === 'diagnostics:status')).toHaveLength(
      2
    );

    await expect(first).resolves.toBe(false);
    closeDiagnosticsDialog();
    await expect(second).resolves.toBe(false);
  });

  it('creates a fresh dialog element after the old one was removed while closed', async () => {
    const invoke = makeInvoke();
    const first = showDiagnosticsDialog({ invoke });
    await flush();
    const firstEl = dialogEl();
    closeDiagnosticsDialog();
    await expect(first).resolves.toBe(false);
    firstEl.remove();

    const second = showDiagnosticsDialog({ invoke });
    await flush();
    const rebuilt = dialogEl();
    expect(rebuilt).not.toBeNull();
    expect(rebuilt).not.toBe(firstEl);
    expect(rebuilt.classList.contains('open')).toBe(true);
    expect(q('summary').textContent).toBe('Diagnostics disabled');

    closeDiagnosticsDialog();
    await expect(second).resolves.toBe(false);
  });
});

describe('Invoke rejection sanitization', () => {
  it('sanitizes rejection messages and keeps them as text', async () => {
    const long = 'A'.repeat(400);
    const invoke = makeInvoke({
      'diagnostics:status': () =>
        Promise.reject(new Error(`  <img src=x onerror="window.__xss=1">\n\t${long}  `)),
      'diagnostics:list': [],
    });
    const deps = { invoke, notify: jest.fn() };
    const promise = showDiagnosticsDialog(deps);
    await flush();

    const status = q('status');
    expect(status.classList.contains('diagnostics-status--error')).toBe(true);
    expect(status.textContent.length).toBe(300);
    expect(status.textContent.startsWith('<img src=x onerror="window.__xss=1"> ')).toBe(true);
    expect(status.textContent).not.toContain('\n');
    expect(status.querySelector('img')).toBeNull();
    expect(window.__xss).toBeUndefined();
    expect(deps.notify).toHaveBeenCalledWith(status.textContent, 'error');
    expect(q('refresh').disabled).toBe(false);

    closeDiagnosticsDialog();
    await expect(promise).resolves.toBe(false);
  });

  it('falls back to a default message when a rejection is empty or non-string', async () => {
    const empty = makeInvoke({
      'diagnostics:status': () => Promise.reject(new Error('   ')),
      'diagnostics:list': [],
    });
    const p1 = showDiagnosticsDialog({ invoke: empty });
    await flush();
    expect(q('status').textContent).toBe('Could not load diagnostics.');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    closeDiagnosticsDialog();
    await expect(p1).resolves.toBe(false);

    const codeOnly = makeInvoke({
      'diagnostics:status': () => Promise.reject({ code: 'E_FAIL' }),
      'diagnostics:list': [],
    });
    const p2 = showDiagnosticsDialog({ invoke: codeOnly });
    await flush();
    expect(q('status').textContent).toBe('Could not load diagnostics.');
    expect(q('status').classList.contains('diagnostics-status--error')).toBe(true);
    closeDiagnosticsDialog();
    await expect(p2).resolves.toBe(false);
  });
});

describe('Source hygiene', () => {
  it('has no forbidden implementation markers', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../src/renderer/diagnostics-dialog.js'),
      'utf8'
    );
    expect(source).not.toMatch(/\b(TODO|FIXME|XXX|HACK)\b/);
    expect(source.toLowerCase()).not.toContain('not implemented');
    expect(source.toLowerCase()).not.toContain('coming soon');
    expect(source.toLowerCase()).not.toContain('for now');
    expect(source.toLowerCase()).not.toContain('in a real app');
    expect(source.toLowerCase()).not.toContain('mock data');
    expect(source.toLowerCase()).not.toContain('hardcoded for demo');
    expect(source.toLowerCase()).not.toContain('placeholder');
    expect(source).not.toMatch(/\bstub\b/i);
  });
});
