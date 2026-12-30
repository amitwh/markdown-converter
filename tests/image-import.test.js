/**
 * @jest-environment node
 *
 * Unit tests for the pure image import pipeline. sharp, fs and now are
 * injected fakes so the tests never touch native binaries or the filesystem.
 */

const path = require('path');
const ImageImport = require('../src/main/ImageImport');

function createFakeFs({ statError = null, size = 1024, isFile = true } = {}) {
  return {
    statSync: jest.fn(() => {
      if (statError) throw statError;
      return { isFile: () => isFile, size };
    }),
    mkdirSync: jest.fn(),
    writeFileSync: jest.fn(),
  };
}

function createFakeSharp(metadata, options = {}) {
  const calls = [];
  const output = options.output || Buffer.from('encoded');
  const infoWidth = options.width;
  const infoHeight = options.height;

  function makePipeline() {
    const pipeline = {
      metadata: jest.fn(async () => {
        calls.push({ op: 'metadata' });
        return metadata;
      }),
      rotate: jest.fn(() => {
        calls.push({ op: 'rotate' });
        return pipeline;
      }),
      resize: jest.fn((args) => {
        calls.push({ op: 'resize', args });
        return pipeline;
      }),
      webp: jest.fn((args) => {
        calls.push({ op: 'webp', args });
        return pipeline;
      }),
      png: jest.fn((args) => {
        calls.push({ op: 'png', args });
        return pipeline;
      }),
      jpeg: jest.fn((args) => {
        calls.push({ op: 'jpeg', args });
        return pipeline;
      }),
      toBuffer: jest.fn(async (opts) => {
        calls.push({ op: 'toBuffer', opts });
        if (opts && opts.resolveWithObject) {
          return {
            data: output,
            info: {
              width: infoWidth !== undefined ? infoWidth : metadata.width,
              height: infoHeight !== undefined ? infoHeight : metadata.height,
            },
          };
        }
        return output;
      }),
    };
    return pipeline;
  }

  const sharp = jest.fn(() => makePipeline());
  sharp.calls = calls;
  return sharp;
}

const CALL = {
  metadata: { op: 'metadata' },
  rotate: { op: 'rotate' },
  resize: (args) => ({ op: 'resize', args }),
  webp: (args) => ({ op: 'webp', args }),
  png: (args) => ({ op: 'png', args }),
  jpeg: (args) => ({ op: 'jpeg', args }),
  toBuffer: (opts) => ({ op: 'toBuffer', opts }),
};

describe('validateImportOptions', () => {
  test('returns defaults when called with no or empty options', () => {
    expect(ImageImport.validateImportOptions()).toEqual({
      maxWidth: 1200,
      quality: 80,
      format: 'auto',
    });
    expect(ImageImport.validateImportOptions({})).toEqual({
      maxWidth: 1200,
      quality: 80,
      format: 'auto',
    });
    expect(ImageImport.validateImportOptions(null)).toEqual({
      maxWidth: 1200,
      quality: 80,
      format: 'auto',
    });
  });

  test('accepts numeric strings and normalises format case/whitespace', () => {
    expect(
      ImageImport.validateImportOptions({ maxWidth: ' 800 ', quality: '90', format: ' WEBP ' })
    ).toEqual({ maxWidth: 800, quality: 90, format: 'webp' });
    expect(ImageImport.validateImportOptions({ format: 'PNG' }).format).toBe('png');
    expect(ImageImport.validateImportOptions({ format: 'JPEG' }).format).toBe('jpeg');
    expect(ImageImport.validateImportOptions({ format: '' }).format).toBe('auto');
    expect(ImageImport.validateImportOptions({ maxWidth: '' }).maxWidth).toBe(1200);
  });

  test('accepts inclusive maxWidth bounds 16..4000', () => {
    expect(ImageImport.validateImportOptions({ maxWidth: 16 }).maxWidth).toBe(16);
    expect(ImageImport.validateImportOptions({ maxWidth: 4000 }).maxWidth).toBe(4000);
  });

  test.each([15, 4001, 0, -10, 12.5, '12.5', 'abc', NaN, Infinity, true, {}])(
    'rejects invalid maxWidth %p',
    (maxWidth) => {
      expect(() => ImageImport.validateImportOptions({ maxWidth })).toThrow(
        /Max width must be an integer between 16 and 4000/
      );
    }
  );

  test('accepts inclusive quality bounds 1..100', () => {
    expect(ImageImport.validateImportOptions({ quality: 1 }).quality).toBe(1);
    expect(ImageImport.validateImportOptions({ quality: 100 }).quality).toBe(100);
  });

  test.each([0, 101, -1, 50.5, '50.5', 'high', NaN, false])(
    'rejects invalid quality %p',
    (quality) => {
      expect(() => ImageImport.validateImportOptions({ quality })).toThrow(
        /Quality must be an integer between 1 and 100/
      );
    }
  );

  test.each(['gif', 'jpg', 'svg', 'webp;x', 42])('rejects invalid format %p', (format) => {
    expect(() => ImageImport.validateImportOptions({ format })).toThrow(
      /Format must be one of: auto, webp, png, jpeg/
    );
  });

  test('rejects non-object options', () => {
    expect(() => ImageImport.validateImportOptions('nope')).toThrow(/must be an object/);
  });
});

describe('sanitizeFileStem', () => {
  test.each([
    ['photo.png', 'photo'],
    ['My Photo.PNG', 'my-photo'],
    ['../../etc/passwd.png', 'passwd'],
    ['C:\\Users\\me\\Photo.JPG', 'photo'],
    ['..\\..\\evil.png', 'evil'],
    ['my.photo.name.jpeg', 'my-photo-name'],
    ['a___b--__c.png', 'a___b-__c'],
    ['---.png', 'image'],
    ['..', 'image'],
    ['', 'image'],
    ['   ', 'image'],
    [null, 'image'],
    [undefined, 'image'],
    [42, 'image'],
  ])('sanitises %p to %p', (input, expected) => {
    expect(ImageImport.sanitizeFileStem(input)).toBe(expected);
  });

  test('replaces unsupported characters and collapses/trims dashes', () => {
    expect(ImageImport.sanitizeFileStem('  a!!b   c??.png')).toBe('a-b-c');
    expect(ImageImport.sanitizeFileStem('héllo wörld.png')).toBe('h-llo-w-rld');
    expect(ImageImport.sanitizeFileStem('a/b\\c\\..\\d.png')).toBe('d');
  });

  test('caps the stem at 48 characters', () => {
    const result = ImageImport.sanitizeFileStem(`${'a'.repeat(80)}.png`);
    expect(result).toBe('a'.repeat(48));
    expect(result.length).toBeLessThanOrEqual(48);
  });

  test('never returns path separators, dot-dot, or null bytes', () => {
    const nasty = ['../../x.png', 'a\\b\\..\\c.png', 'bad\0name.png', '..\\..\\..\\'];
    nasty.forEach((value) => {
      const result = ImageImport.sanitizeFileStem(value);
      expect(result).not.toContain('/');
      expect(result).not.toContain('\\');
      expect(result).not.toContain('..');
      expect(result).not.toContain('\0');
      expect(result.length).toBeGreaterThan(0);
    });
  });
});

describe('outputExtensionFor', () => {
  test.each([
    ['png', 'auto', 'png'],
    ['jpeg', 'auto', 'jpg'],
    ['jpg', 'auto', 'jpg'],
    ['gif', 'auto', 'gif'],
    ['webp', 'auto', 'webp'],
    ['PNG', 'auto', 'png'],
    ['jpeg', 'webp', 'webp'],
    ['png', 'jpeg', 'jpg'],
    ['gif', 'png', 'png'],
    ['webp', 'jpeg', 'jpg'],
  ])('maps input %p with format %p to %p', (inputExt, format, expected) => {
    expect(ImageImport.outputExtensionFor(inputExt, format)).toBe(expected);
  });

  test('rejects unsupported input extensions', () => {
    expect(() => ImageImport.outputExtensionFor('svg', 'auto')).toThrow(/Unsupported image format/);
    expect(() => ImageImport.outputExtensionFor('', 'auto')).toThrow(/Unsupported image format/);
  });

  test('rejects unsupported target formats', () => {
    expect(() => ImageImport.outputExtensionFor('png', 'gif')).toThrow(/Format must be one of/);
  });
});

describe('decodeBase64Image', () => {
  test('decodes plain base64 and data-URL payloads', () => {
    const bytes = Buffer.from([1, 2, 3, 4, 5]);
    const b64 = bytes.toString('base64');
    expect(ImageImport.decodeBase64Image(b64).equals(bytes)).toBe(true);
    expect(ImageImport.decodeBase64Image(`data:image/png;base64,${b64}`).equals(bytes)).toBe(true);
    expect(ImageImport.decodeBase64Image(`${b64.slice(0, 4)}\n${b64.slice(4)}`).equals(bytes)).toBe(
      true
    );
  });

  test.each([null, undefined, 42, {}, ''])('rejects empty/non-string payload %p', (value) => {
    expect(() => ImageImport.decodeBase64Image(value)).toThrow();
  });

  test('rejects invalid base64 characters and empty decodes', () => {
    expect(() => ImageImport.decodeBase64Image('not base64!@#')).toThrow(/Invalid image data/);
    expect(() => ImageImport.decodeBase64Image('====')).toThrow(/Invalid image data/);
    expect(() => ImageImport.decodeBase64Image('data:image/png;base64,')).toThrow(/empty/);
  });
});

describe('createPreview', () => {
  test('returns a PNG data URL and original dimensions using the 160px thumbnail chain', async () => {
    const sharp = createFakeSharp(
      { width: 800, height: 600 },
      { output: Buffer.from('thumb-bytes') }
    );
    const fs = createFakeFs({ size: 2048 });
    const result = await ImageImport.createPreview({
      sourcePath: '/tmp/photo.png',
      fs,
      sharp,
    });

    expect(result).toEqual({
      dataUrl: `data:image/png;base64,${Buffer.from('thumb-bytes').toString('base64')}`,
      width: 800,
      height: 600,
    });
    expect(sharp).toHaveBeenCalledWith('/tmp/photo.png');
    expect(sharp.calls).toEqual([
      CALL.metadata,
      CALL.rotate,
      CALL.resize({ width: 160, height: 160, fit: 'inside', withoutEnlargement: true }),
      CALL.png(undefined),
      CALL.toBuffer(undefined),
    ]);
  });

  test('rejects invalid or unsupported paths before reading', async () => {
    const sharp = createFakeSharp({ width: 1, height: 1 });
    const fs = createFakeFs();
    await expect(ImageImport.createPreview({ sourcePath: '', fs, sharp })).rejects.toThrow(
      /source image path is required/
    );
    await expect(
      ImageImport.createPreview({ sourcePath: '/tmp/bad\0.png', fs, sharp })
    ).rejects.toThrow(/Invalid image path/);
    await expect(
      ImageImport.createPreview({ sourcePath: '/tmp/logo.svg', fs, sharp })
    ).rejects.toThrow(/Unsupported image type/);
    expect(fs.statSync).not.toHaveBeenCalled();
    expect(sharp).not.toHaveBeenCalled();
  });

  test('rejects missing files, directories, and oversized images', async () => {
    const sharp = createFakeSharp({ width: 1, height: 1 });
    await expect(
      ImageImport.createPreview({
        sourcePath: '/tmp/missing.png',
        fs: createFakeFs({ statError: new Error('ENOENT') }),
        sharp,
      })
    ).rejects.toThrow(/not found/);
    await expect(
      ImageImport.createPreview({
        sourcePath: '/tmp/folder.png',
        fs: createFakeFs({ isFile: false }),
        sharp,
      })
    ).rejects.toThrow(/not a file/);
    await expect(
      ImageImport.createPreview({
        sourcePath: '/tmp/huge.png',
        fs: createFakeFs({ size: ImageImport.MAX_IMPORT_BYTES + 1 }),
        sharp,
      })
    ).rejects.toThrow(/25MB limit/);
    expect(sharp).not.toHaveBeenCalled();
  });

  test('wraps metadata and thumbnail failures in readable errors', async () => {
    const metadataSharp = jest.fn(() => ({
      metadata: jest.fn(async () => {
        throw new Error('corrupt');
      }),
    }));
    await expect(
      ImageImport.createPreview({
        sourcePath: '/tmp/x.png',
        fs: createFakeFs(),
        sharp: metadataSharp,
      })
    ).rejects.toThrow(/Could not read image data/);

    const pipelineErrorSharp = createFakeSharp({ width: 10, height: 10 });
    pipelineErrorSharp.mockImplementation(() => {
      const pipeline = {
        metadata: jest.fn(async () => ({ width: 10, height: 10 })),
        rotate: jest.fn(function () {
          return this;
        }),
        resize: jest.fn(function () {
          return this;
        }),
        png: jest.fn(function () {
          return this;
        }),
        toBuffer: jest.fn(async () => {
          throw new Error('bad pixels');
        }),
      };
      return pipeline;
    });
    await expect(
      ImageImport.createPreview({
        sourcePath: '/tmp/x.png',
        fs: createFakeFs(),
        sharp: pipelineErrorSharp,
      })
    ).rejects.toThrow(/Could not generate image preview: bad pixels/);
  });

  test('reports a clear error when sharp cannot be loaded', async () => {
    let FreshImageImport;
    jest.isolateModules(() => {
      jest.doMock('sharp', () => {
        throw new Error('native binding missing');
      });
      FreshImageImport = require('../src/main/ImageImport');
    });
    await expect(
      FreshImageImport.createPreview({ sourcePath: '/tmp/x.png', fs: createFakeFs() })
    ).rejects.toThrow(/sharp library could not be loaded/);
    jest.dontMock('sharp');
  });
});

describe('importImage', () => {
  const saveDir = '/tmp/doc/assets';

  test('resizes only when wider than maxWidth and encodes to the requested format', async () => {
    const input = Buffer.from('source-jpeg');
    const output = Buffer.from('encoded-webp');
    const sharp = createFakeSharp(
      { format: 'jpeg', width: 3000, height: 2000, pages: 1 },
      { output, width: 1200, height: 800 }
    );
    const fs = createFakeFs();

    const result = await ImageImport.importImage({
      input,
      filename: 'My Photo.JPG',
      saveDir,
      options: { maxWidth: 1200, quality: 70, format: 'webp' },
      sharp,
      fs,
      now: 12345,
    });

    expect(sharp.calls).toEqual([
      CALL.metadata,
      CALL.resize({ width: 1200, withoutEnlargement: true }),
      CALL.webp({ quality: 70 }),
      CALL.toBuffer({ resolveWithObject: true }),
    ]);
    expect(fs.mkdirSync).toHaveBeenCalledWith(path.resolve(saveDir), { recursive: true });
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      path.join(path.resolve(saveDir), 'my-photo-12345.webp'),
      output
    );
    expect(result).toEqual({
      filename: 'my-photo-12345.webp',
      absolutePath: path.join(path.resolve(saveDir), 'my-photo-12345.webp'),
      relativePath: 'assets/my-photo-12345.webp',
      width: 1200,
      height: 800,
      bytes: output.length,
      format: 'webp',
    });
  });

  test('never upscales images at or below maxWidth', async () => {
    const input = Buffer.from('source-png');
    const output = Buffer.from('encoded-png');
    const sharp = createFakeSharp({ format: 'png', width: 800, height: 600, pages: 1 }, { output });
    const fs = createFakeFs();

    const result = await ImageImport.importImage({
      input,
      filename: 'diagram.png',
      saveDir,
      options: { maxWidth: 1200, format: 'auto' },
      sharp,
      fs,
      now: 99,
    });

    expect(sharp.calls.some((call) => call.op === 'resize')).toBe(false);
    expect(sharp.calls).toEqual([
      CALL.metadata,
      CALL.png({ compressionLevel: 9 }),
      CALL.toBuffer({ resolveWithObject: true }),
    ]);
    expect(result.format).toBe('png');
    expect(result.width).toBe(800);
    expect(result.height).toBe(600);
    expect(result.bytes).toBe(output.length);
  });

  test('does not resize when width equals maxWidth', async () => {
    const sharp = createFakeSharp({ format: 'png', width: 1200, height: 900, pages: 1 });
    await ImageImport.importImage({
      input: Buffer.from('x'),
      filename: 'x.png',
      saveDir,
      options: { maxWidth: 1200 },
      sharp,
      fs: createFakeFs(),
      now: 1,
    });
    expect(sharp.calls.some((call) => call.op === 'resize')).toBe(false);
  });

  test('uses jpeg encoding options for jpg/jpeg output', async () => {
    const sharp = createFakeSharp({ format: 'jpeg', width: 200, height: 100, pages: 1 });
    const result = await ImageImport.importImage({
      input: Buffer.from('jpeg'),
      filename: 'photo.jpeg',
      saveDir,
      options: { quality: 65, format: 'auto' },
      sharp,
      fs: createFakeFs(),
      now: 7,
    });
    expect(sharp.calls).toContainEqual(CALL.jpeg({ quality: 65, mozjpeg: true }));
    expect(result.filename).toBe('photo-7.jpg');
    expect(result.format).toBe('jpg');
  });

  test('preserves animated GIF bytes unchanged with auto format', async () => {
    const input = Buffer.from('animated-gif-bytes');
    const sharp = createFakeSharp({ format: 'gif', width: 500, height: 400, pages: 5 });
    const fs = createFakeFs();

    const result = await ImageImport.importImage({
      input,
      filename: 'anim.gif',
      saveDir,
      options: { maxWidth: 100, format: 'auto' },
      sharp,
      fs,
      now: 42,
    });

    expect(sharp.calls).toEqual([CALL.metadata]);
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      path.join(path.resolve(saveDir), 'anim-42.gif'),
      input
    );
    expect(result).toEqual({
      filename: 'anim-42.gif',
      absolutePath: path.join(path.resolve(saveDir), 'anim-42.gif'),
      relativePath: 'assets/anim-42.gif',
      width: 500,
      height: 400,
      bytes: input.length,
      format: 'gif',
    });
  });

  test('preserves animated WebP bytes unchanged with auto format', async () => {
    const input = Buffer.from('animated-webp-bytes');
    const sharp = createFakeSharp({ format: 'webp', width: 320, height: 240, pages: 3 });
    const result = await ImageImport.importImage({
      input,
      filename: 'anim.webp',
      saveDir,
      options: { maxWidth: 100 },
      sharp,
      fs: createFakeFs(),
      now: 43,
    });
    expect(sharp.calls).toEqual([CALL.metadata]);
    expect(result.format).toBe('webp');
    expect(result.bytes).toBe(input.length);
  });

  test('rejects animated images when an explicit conversion format is requested', async () => {
    const sharp = createFakeSharp({ format: 'gif', width: 500, height: 400, pages: 5 });
    await expect(
      ImageImport.importImage({
        input: Buffer.from('animated-gif'),
        filename: 'anim.gif',
        saveDir,
        options: { format: 'png' },
        sharp,
        fs: createFakeFs(),
        now: 1,
      })
    ).rejects.toThrow(/Animated images cannot be converted to another format/);
    expect(sharp.calls).toEqual([CALL.metadata]);
  });

  test('preserves static GIF bytes with auto format', async () => {
    const input = Buffer.from('static-gif');
    const sharp = createFakeSharp({ format: 'gif', width: 800, height: 600, pages: 1 });
    const result = await ImageImport.importImage({
      input,
      filename: 'still.gif',
      saveDir,
      options: { maxWidth: 100, format: 'auto' },
      sharp,
      fs: createFakeFs(),
      now: 5,
    });
    expect(sharp.calls).toEqual([CALL.metadata]);
    expect(result.format).toBe('gif');
    expect(result.bytes).toBe(input.length);
  });

  test('allows explicit GIF conversion when the image is static', async () => {
    const sharp = createFakeSharp(
      { format: 'gif', width: 2000, height: 1000, pages: 1 },
      { output: Buffer.from('converted'), width: 1200, height: 600 }
    );
    const result = await ImageImport.importImage({
      input: Buffer.from('static-gif'),
      filename: 'still.gif',
      saveDir,
      options: { maxWidth: 1200, format: 'png' },
      sharp,
      fs: createFakeFs(),
      now: 6,
    });
    expect(sharp.calls).toEqual([
      CALL.metadata,
      CALL.resize({ width: 1200, withoutEnlargement: true }),
      CALL.png({ compressionLevel: 9 }),
      CALL.toBuffer({ resolveWithObject: true }),
    ]);
    expect(result).toMatchObject({
      filename: 'still-6.png',
      relativePath: 'assets/still-6.png',
      width: 1200,
      height: 600,
      format: 'png',
    });
  });

  test('rejects unsupported source formats', async () => {
    const sharp = createFakeSharp({ format: 'tiff', width: 100, height: 100 });
    await expect(
      ImageImport.importImage({
        input: Buffer.from('tiff'),
        filename: 'x.tiff',
        saveDir,
        sharp,
        fs: createFakeFs(),
      })
    ).rejects.toThrow(/Unsupported image format: tiff/);
  });

  test('validates buffer input, size limit and save directory', async () => {
    const sharp = createFakeSharp({ format: 'png', width: 10, height: 10 });
    const fs = createFakeFs();
    await expect(
      ImageImport.importImage({ input: 'not-a-buffer', saveDir, sharp, fs })
    ).rejects.toThrow(/Image data is required/);
    await expect(
      ImageImport.importImage({ input: Buffer.alloc(0), saveDir, sharp, fs })
    ).rejects.toThrow(/empty/);
    await expect(
      ImageImport.importImage({
        input: Buffer.allocUnsafe(ImageImport.MAX_IMPORT_BYTES + 1),
        saveDir,
        sharp,
        fs,
      })
    ).rejects.toThrow(/25MB limit/);
    await expect(
      ImageImport.importImage({ input: Buffer.from('x'), saveDir: '', sharp, fs })
    ).rejects.toThrow(/Invalid save directory/);
    await expect(
      ImageImport.importImage({ input: Buffer.from('x'), saveDir: '/tmp/a\0b', sharp, fs })
    ).rejects.toThrow(/Invalid save directory/);
    expect(sharp).not.toHaveBeenCalled();
  });

  test('propagates validated option errors', async () => {
    const sharp = createFakeSharp({ format: 'png', width: 10, height: 10 });
    await expect(
      ImageImport.importImage({
        input: Buffer.from('x'),
        saveDir,
        options: { maxWidth: 5 },
        sharp,
        fs: createFakeFs(),
      })
    ).rejects.toThrow(/Max width must be an integer/);
    expect(sharp).not.toHaveBeenCalled();
  });

  test('sanitises filenames so output always stays inside saveDir', async () => {
    const sharp = createFakeSharp({ format: 'png', width: 10, height: 10 });
    const fs = createFakeFs();
    const result = await ImageImport.importImage({
      input: Buffer.from('x'),
      filename: '../../evil/../My Photo.PNG',
      saveDir,
      sharp,
      fs,
      now: 123,
    });
    expect(result.filename).toBe('my-photo-123.png');
    expect(result.relativePath).toBe('assets/my-photo-123.png');
    const writtenPath = fs.writeFileSync.mock.calls[0][0];
    expect(writtenPath.startsWith(path.resolve(saveDir) + path.sep)).toBe(true);
    expect(writtenPath).not.toContain('..');
  });

  test('defaults the file stem to image', async () => {
    const sharp = createFakeSharp({ format: 'png', width: 10, height: 10 });
    const result = await ImageImport.importImage({
      input: Buffer.from('x'),
      saveDir,
      sharp,
      fs: createFakeFs(),
      now: 321,
    });
    expect(result.filename).toBe('image-321.png');
  });

  test('accepts a now() function and sanitises the timestamp token', async () => {
    const sharp = createFakeSharp({ format: 'png', width: 10, height: 10 });
    const result = await ImageImport.importImage({
      input: Buffer.from('x'),
      filename: 'a.png',
      saveDir,
      sharp,
      fs: createFakeFs(),
      now: () => '2026-12-30T10:00:00Z',
    });
    expect(result.filename).toBe('a-2026-12-30T100000Z.png');
  });

  test('wraps metadata and conversion failures in readable errors', async () => {
    const brokenMeta = jest.fn(() => ({
      metadata: jest.fn(async () => {
        throw new Error('corrupt');
      }),
    }));
    await expect(
      ImageImport.importImage({
        input: Buffer.from('x'),
        saveDir,
        sharp: brokenMeta,
        fs: createFakeFs(),
      })
    ).rejects.toThrow(/Could not read image data/);

    const brokenConvert = jarvisSharpConvertFailure();
    await expect(
      ImageImport.importImage({
        input: Buffer.from('x'),
        saveDir,
        sharp: brokenConvert,
        fs: createFakeFs(),
      })
    ).rejects.toThrow(/Could not convert image/);
  });
});

function jarvisSharpConvertFailure() {
  const pipeline = {
    metadata: jest.fn(async () => ({ format: 'png', width: 10, height: 10, pages: 1 })),
    png: jest.fn(function () {
      return this;
    }),
    toBuffer: jest.fn(async () => {
      throw new Error('encoder failed');
    }),
  };
  return jest.fn(() => pipeline);
}
