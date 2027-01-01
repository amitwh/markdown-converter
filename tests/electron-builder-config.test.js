/**
 * @jest-environment node
 *
 * Packaging config guards: Windows must ship CUDA prebuilts for Local GGUF,
 * while Linux and macOS keep their packages lean by excluding CUDA.
 */
describe('electron-builder.config.js platform file filters', () => {
  let config;
  beforeAll(() => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      config = require('../electron-builder.config.js');
    } finally {
      console.warn = warn;
    }
  });

  test('Windows includes node-llama-cpp CUDA prebuilts by default', () => {
    expect(config.files).toContain('node_modules/**/*');
    expect(
      config.files.some(
        (pattern) => typeof pattern === 'string' && pattern.includes('@node-llama-cpp/*-cuda*')
      )
    ).toBe(false);
    expect(config.win && Array.isArray(config.win.files) ? config.win.files : []).toEqual([]);
  });

  test('Linux and macOS exclude CUDA prebuilts', () => {
    expect(config.linux.files).toContain('!node_modules/@node-llama-cpp/*-cuda*/**');
    expect(config.mac.files).toContain('!node_modules/@node-llama-cpp/*-cuda*/**');
  });
});
