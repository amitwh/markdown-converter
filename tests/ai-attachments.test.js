/** @jest-environment node */

/**
 * Renderer-side chat attachment helpers (pure logic): validation, limits,
 * normalisation, history budgeting and display helpers.
 */

const {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  createAttachment,
  normalizeAttachments,
  attachmentTotalBytes,
  validateImageFile,
  formatAttachmentSize,
  buildRequestMessages,
  estimateDataUrlBytes,
  parseImageDataUrl,
} = require('../src/plugins/built-in/ai-assistant/attachments');

const PNG_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const JPEG_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD';
const WEBP_URL = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4';
const GIF_URL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAE';

function bigDataUrl(bytes) {
  const base64Len = Math.ceil((bytes * 4) / 3);
  return `data:image/png;base64,${'A'.repeat(base64Len)}`;
}

describe('parseImageDataUrl', () => {
  test('accepts PNG, JPEG, WebP and GIF base64 data URLs', () => {
    for (const url of [PNG_URL, JPEG_URL, WEBP_URL, GIF_URL]) {
      const parsed = parseImageDataUrl(url);
      expect(parsed).not.toBeNull();
      expect(['image/png', 'image/jpeg', 'image/webp', 'image/gif']).toContain(parsed.mime);
      expect(parsed.bytes).toBeGreaterThan(0);
    }
  });

  test('rejects non-image, SVG, plain and remote URLs', () => {
    [
      '',
      null,
      'https://example.com/a.png',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:text/plain;base64,aGVsbG8=',
      'data:image/png,not-base64',
      'data:image/png;base64,***',
    ].forEach((url) => {
      expect(parseImageDataUrl(url)).toBeNull();
    });
  });

  test('rejects images over the 5 MB per-image cap', () => {
    expect(parseImageDataUrl(bigDataUrl(MAX_ATTACHMENT_BYTES + 1024))).toBeNull();
  });
});

describe('createAttachment / normalizeAttachments', () => {
  test('normalises id, basename, mime and byte size', () => {
    const attachment = createAttachment({
      name: '/some/where/photo.png',
      dataUrl: PNG_URL,
    });
    expect(attachment).toEqual({
      id: expect.stringMatching(/^att_/),
      name: 'photo.png',
      mime: 'image/png',
      size: estimateDataUrlBytes(PNG_URL),
      dataUrl: PNG_URL,
    });
  });

  test('strips control characters and caps long names', () => {
    const attachment = createAttachment({
      name: 'bad\u0000name' + 'x'.repeat(200) + '.png',
      dataUrl: PNG_URL,
    });
    expect(attachment.name.length).toBeLessThanOrEqual(100);
    expect(attachment.name).not.toMatch(/[\u0000-\u001F]/);
  });

  test('keeps the supplied id when valid and drops invalid entries', () => {
    const kept = createAttachment({ id: 'custom-1', name: 'a.png', dataUrl: PNG_URL });
    expect(kept.id).toBe('custom-1');
    expect(
      createAttachment({ name: 'a.svg', dataUrl: 'data:image/svg+xml;base64,AAAA' })
    ).toBeNull();
    expect(createAttachment(null)).toBeNull();
  });

  test('caps count per message and total bytes', () => {
    const list = Array.from({ length: 8 }, (_, i) => ({
      name: `img-${i}.png`,
      dataUrl: PNG_URL,
    }));
    const normalized = normalizeAttachments(list);
    expect(normalized).toHaveLength(MAX_ATTACHMENTS_PER_MESSAGE);
    expect(attachmentTotalBytes(normalized)).toBeLessThanOrEqual(MAX_MESSAGE_ATTACHMENT_BYTES);
  });

  test('drops attachments once the per-message byte total is exceeded', () => {
    const fourMb = bigDataUrl(4 * 1024 * 1024);
    const list = [
      { name: 'a.png', dataUrl: fourMb },
      { name: 'b.png', dataUrl: fourMb },
      { name: 'c.png', dataUrl: fourMb },
      { name: 'd.png', dataUrl: fourMb },
    ];
    const normalized = normalizeAttachments(list);
    expect(normalized.length).toBeLessThanOrEqual(3);
    expect(attachmentTotalBytes(normalized)).toBeLessThanOrEqual(MAX_MESSAGE_ATTACHMENT_BYTES);
  });
});

describe('validateImageFile', () => {
  test('accepts allowed image types within the size cap', () => {
    expect(validateImageFile({ name: 'a.png', type: 'image/png', size: 1024 })).toEqual({
      ok: true,
    });
    expect(validateImageFile({ name: 'a.webp', type: 'image/webp', size: 2048 }).ok).toBe(true);
  });

  test('rejects unsupported types, empty and oversized files', () => {
    expect(validateImageFile({ name: 'a.txt', type: 'text/plain', size: 10 })).toMatchObject({
      ok: false,
      error: 'unsupported_type',
    });
    expect(validateImageFile({ name: 'a.svg', type: 'image/svg+xml', size: 10 }).error).toBe(
      'unsupported_type'
    );
    expect(validateImageFile({ name: 'a.png', type: 'image/png', size: 0 }).error).toBe(
      'empty_file'
    );
    expect(
      validateImageFile({ name: 'a.png', type: 'image/png', size: MAX_ATTACHMENT_BYTES + 1 }).error
    ).toBe('too_large');
    expect(validateImageFile(null).ok).toBe(false);
  });
});

describe('formatAttachmentSize', () => {
  test('formats bytes, KB and MB', () => {
    expect(formatAttachmentSize(512)).toBe('512 B');
    expect(formatAttachmentSize(2048)).toBe('2 KB');
    expect(formatAttachmentSize(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(formatAttachmentSize(-1)).toBe('');
  });
});

describe('buildRequestMessages', () => {
  function msg(role, content, extra = {}) {
    return { role, content, ...extra };
  }

  test('keeps plain messages untouched when there are no attachments', () => {
    const messages = [msg('user', 'one'), msg('assistant', 'two'), msg('user', 'three')];
    expect(buildRequestMessages(messages)).toEqual(messages);
  });

  test('keeps the last 12 turns', () => {
    const messages = Array.from({ length: 20 }, (_, i) => msg('user', `m${i}`));
    const result = buildRequestMessages(messages);
    expect(result).toHaveLength(12);
    expect(result[0].content).toBe('m8');
    expect(result[11].content).toBe('m19');
  });

  test('keeps attachments on the newest messages and strips older ones when over budget', () => {
    const fourMb = bigDataUrl(4 * 1024 * 1024);
    const make = (name) => normalizeAttachments([{ name, dataUrl: fourMb }])[0];
    const messages = [
      msg('user', 'older image', { attachments: [make('old.png')] }),
      msg('assistant', 'ok'),
      msg('user', 'newer image', { attachments: [make('new.png')] }),
      msg('user', 'latest image', { attachments: [make('latest.png')] }),
      msg('assistant', 'ok2'),
      msg('user', 'newest image', { attachments: [make('newest.png')] }),
      msg('assistant', 'ok3'),
      msg('user', 'newest image 2', { attachments: [make('newest2.png')] }),
    ];
    const result = buildRequestMessages(messages, { maxBytes: 17 * 1024 * 1024 });
    // Newest-first budget: four newest images fit; the oldest is stripped.
    expect(result[0].attachments).toBeUndefined();
    expect(result[0].content).toBe('older image');
    expect(result[2].attachments[0].name).toBe('new.png');
    expect(result[7].attachments[0].name).toBe('newest2.png');
  });

  test('replaces empty text with a fallback when an image-only message loses its attachment', () => {
    const fourMb = bigDataUrl(4 * 1024 * 1024);
    const attachment = normalizeAttachments([{ name: 'old.png', dataUrl: fourMb }])[0];
    const messages = [
      msg('user', '', { attachments: [attachment] }),
      msg('assistant', 'ok'),
      msg('user', 'recent1', { attachments: [attachment] }),
      msg('user', 'recent2', { attachments: [attachment] }),
      msg('user', 'recent3', { attachments: [attachment] }),
      msg('user', 'recent4', { attachments: [attachment] }),
    ];
    const result = buildRequestMessages(messages, { maxBytes: 4 * 1024 * 1024 + 10 });
    expect(result[0].attachments).toBeUndefined();
    expect(result[0].content).toBe('[Earlier image attachment omitted]');
  });

  test('caps total attachments across a request', () => {
    const attachment = normalizeAttachments([{ name: 'a.png', dataUrl: PNG_URL }])[0];
    const messages = Array.from({ length: 6 }, (_, i) =>
      msg('user', `m${i}`, { attachments: [attachment] })
    );
    const result = buildRequestMessages(messages, { maxAttachments: 4 });
    const total = result.reduce((n, m) => n + (m.attachments ? m.attachments.length : 0), 0);
    expect(total).toBeLessThanOrEqual(4);
  });
});
