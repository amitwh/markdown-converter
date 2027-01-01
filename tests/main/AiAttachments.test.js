/**
 * @jest-environment node
 *
 * Main-process attachment validation and provider request shaping.
 */
const AiAttachments = require('../../src/main/AiAttachments');

const PNG_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const JPEG_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD';

function imageMessage(overrides = {}) {
  return {
    role: 'user',
    content: 'What is in this picture?',
    attachments: [{ id: 'a1', name: 'photo.png', dataUrl: PNG_URL }],
    ...overrides,
  };
}

function bigDataUrl(bytes) {
  return `data:image/png;base64,${'A'.repeat(Math.ceil((bytes * 4) / 3))}`;
}

describe('AiAttachments.inspectRequest', () => {
  test('accepts valid image attachments and normalises metadata', () => {
    const result = AiAttachments.inspectRequest([
      {
        role: 'user',
        content: '',
        attachments: [
          { name: 'C:\\tmp\\photo.png', dataUrl: PNG_URL },
          { name: 'pic.jpg', dataUrl: JPEG_URL },
        ],
      },
    ]);
    expect(result.ok).toBe(true);
    expect(result.attachmentCount).toBe(2);
    expect(result.messages[0].attachments[0]).toMatchObject({
      name: 'photo.png',
      mime: 'image/png',
    });
    expect(result.messages[0].attachments[1].mime).toBe('image/jpeg');
    expect(result.attachmentBytes).toBeGreaterThan(0);
  });

  test('passes plain messages through unchanged', () => {
    const messages = [{ role: 'user', content: 'hello' }];
    const result = AiAttachments.inspectRequest(messages);
    expect(result.ok).toBe(true);
    expect(result.messages).toEqual(messages);
    expect(result.attachmentCount).toBe(0);
  });

  test('rejects empty/malformed message lists', () => {
    expect(AiAttachments.inspectRequest([])).toMatchObject({
      ok: false,
      code: 'no_messages',
    });
    expect(AiAttachments.inspectRequest(null).code).toBe('no_messages');
    expect(AiAttachments.inspectRequest([null])).toMatchObject({
      ok: false,
      code: 'invalid_message',
    });
    expect(
      AiAttachments.inspectRequest([{ role: 'user', content: 'x', attachments: 'nope' }])
    ).toMatchObject({ ok: false, code: 'invalid_attachment' });
  });

  test('rejects invalid, unsupported and oversized attachments', () => {
    expect(
      AiAttachments.inspectRequest([
        {
          role: 'user',
          content: 'x',
          attachments: [{ name: 'a.svg', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }],
        },
      ])
    ).toMatchObject({ ok: false, code: 'invalid_attachment' });
    expect(
      AiAttachments.inspectRequest([
        {
          role: 'user',
          content: 'x',
          attachments: [{ name: 'a.png', dataUrl: 'https://x/a.png' }],
        },
      ])
    ).toMatchObject({ ok: false, code: 'invalid_attachment' });
    expect(
      AiAttachments.inspectRequest([
        {
          role: 'user',
          content: 'x',
          attachments: [
            { name: 'huge.png', dataUrl: bigDataUrl(AiAttachments.MAX_ATTACHMENT_BYTES + 64000) },
          ],
        },
      ])
    ).toMatchObject({ ok: false, code: 'invalid_attachment' });
  });

  test('rejects more than 4 images in one message', () => {
    const attachments = Array.from({ length: 5 }, (_, i) => ({
      name: `a${i}.png`,
      dataUrl: PNG_URL,
    }));
    expect(
      AiAttachments.inspectRequest([{ role: 'user', content: 'x', attachments }])
    ).toMatchObject({
      ok: false,
      code: 'too_many_attachments',
    });
  });

  test('enforces the per-message and per-request byte budgets', () => {
    const fourMb = bigDataUrl(4 * 1024 * 1024);
    const one = { name: 'a.png', dataUrl: fourMb };
    const tooBigMessage = [
      { role: 'user', content: 'x', attachments: [one, { ...one }, { ...one }, { ...one }] },
    ];
    expect(AiAttachments.inspectRequest(tooBigMessage)).toMatchObject({
      ok: false,
      code: 'attachments_too_large',
    });

    const manyMessages = Array.from({ length: 4 }, () => ({
      role: 'user',
      content: 'x',
      attachments: [{ ...one }, { ...one }, { ...one }],
    }));
    expect(AiAttachments.inspectRequest(manyMessages)).toMatchObject({
      ok: false,
      code: 'attachments_too_large',
    });
  });

  test('caps total attachments in one request', () => {
    const messages = Array.from({ length: 4 }, () => ({
      role: 'user',
      content: 'x',
      attachments: Array.from({ length: 4 }, () => ({ name: 'a.png', dataUrl: PNG_URL })),
    }));
    // 16 attachments across messages > 12 cap
    expect(AiAttachments.inspectRequest(messages)).toMatchObject({
      ok: false,
      code: 'too_many_attachments',
    });
  });

  test('hasAttachments detects attachment-bearing messages', () => {
    expect(AiAttachments.hasAttachments([{ role: 'user', content: 'x' }])).toBe(false);
    expect(AiAttachments.hasAttachments([imageMessage()])).toBe(true);
  });
});

describe('provider shaping', () => {
  test('toOpenAiMessages creates text + image_url parts', () => {
    const messages = AiAttachments.toOpenAiMessages([
      imageMessage({
        attachments: [
          { name: 'photo.png', dataUrl: PNG_URL },
          { name: 'pic.jpg', dataUrl: JPEG_URL },
        ],
      }),
    ]);
    expect(messages[0].role).toBe('user');
    expect(messages[0].content).toEqual([
      { type: 'text', text: 'What is in this picture?' },
      { type: 'image_url', image_url: { url: PNG_URL } },
      { type: 'image_url', image_url: { url: JPEG_URL } },
    ]);
  });

  test('toOpenAiMessages omits the text part when an image-only message has no text', () => {
    const messages = AiAttachments.toOpenAiMessages([
      { role: 'user', content: '', attachments: [{ name: 'a.png', dataUrl: PNG_URL }] },
    ]);
    expect(messages[0].content).toEqual([{ type: 'image_url', image_url: { url: PNG_URL } }]);
  });

  test('toOpenAiMessages leaves plain messages as strings', () => {
    expect(AiAttachments.toOpenAiMessages([{ role: 'user', content: 'hi' }])).toEqual([
      { role: 'user', content: 'hi' },
    ]);
  });

  test('toAnthropicMessages creates base64 image blocks before the text block', () => {
    const messages = AiAttachments.toAnthropicMessages([
      imageMessage({ attachments: [{ name: 'photo.png', dataUrl: PNG_URL }] }),
    ]);
    expect(messages[0].content).toEqual([
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
        },
      },
      { type: 'text', text: 'What is in this picture?' },
    ]);
  });

  test('toAnthropicMessages leaves plain messages as strings', () => {
    expect(AiAttachments.toAnthropicMessages([{ role: 'user', content: 'hi' }])).toEqual([
      { role: 'user', content: 'hi' },
    ]);
  });
});
