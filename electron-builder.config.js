/**
 * electron-builder configuration (replaces the static package.json "build"
 * section so it can be computed dynamically).
 *
 * Why a JS config: the bundled markitdown binary is OPTIONAL at build time —
 * PyInstaller can only build for the host OS, so e.g. a Windows package
 * built on a machine without bin/win32/markitdown.exe must simply omit it
 * (the app falls back to system-installed markitdown at runtime) instead of
 * failing on a missing extraFiles source.
 *
 * Everything else mirrors the previous static config verbatim.
 */
const fs = require('fs');
const path = require('path');

/** Common extraFiles for a platform: pandoc always, markitdown when built. */
function toolExtraFiles(platform) {
  const exe = platform === 'win32' ? '.exe' : '';
  const files = [{ from: `bin/${platform}/pandoc${exe}`, to: `bin/pandoc${exe}` }];
  const markitdown = `bin/${platform}/markitdown${exe}`;
  if (fs.existsSync(path.join(__dirname, markitdown))) {
    files.push({ from: markitdown, to: `bin/markitdown${exe}` });
  } else {
    console.warn(
      `[electron-builder.config] ${markitdown} not found — building WITHOUT the ` +
        'bundled markitdown (the app will use a system install if present). ' +
        'Run "npm run bundle:markitdown" on this platform to bundle it.'
    );
  }
  return files;
}

module.exports = {
  appId: 'com.concreteinfo.pageweaver',
  productName: 'PageWeaver',
  copyright: 'Copyright (C) 2024-2026 ConcreteInfo',
  directories: { output: 'dist' },
  icon: 'assets/icon',
  // v4.13.0 — auto-update wiring via electron-updater. `provider: 'github'`
  // reads releases from this repo's Releases page and matches by the tag's
  // semver against package.json. Must match package.json repository — the
  // older concreteinfo/pageweaver coordinates do not exist.
  publish: {
    provider: 'github',
    owner: 'amitwh',
    repo: 'pageweaver',
    releaseType: 'release',
  },
  files: [
    'src/**/*',
    'assets/**/*',
    'scripts/**/*',
    'node_modules/**/*',
    // Windows x64 ships the CUDA prebuilts (win-x64-cuda + win-x64-cuda-ext)
    // so RTX-class NVIDIA GPUs can use CUDA (and the fallback backend when
    // the CUDA runtime is not on PATH). Linux and macOS stay lean with
    // CPU + Vulkan/Metal and exclude CUDA (see linux.files/mac.files below).
    '!node_modules/@node-llama-cpp/linux-armv7l/**',
    '!node_modules/@node-llama-cpp/linux-riscv64/**',
    'package.json',
    'THIRD-PARTY-NOTICES.md',
    'SOURCES.md',
    'third-party-licenses/**/*',
  ],
  asarUnpack: [
    'node_modules/ffmpeg-static/**',
    'node_modules/sharp/**',
    'node_modules/@img/**',
    'node_modules/@napi-rs/**',
    'node_modules/@node-llama-cpp/**',
    'assets/fonts/**',
  ],
  fileAssociations: [
    {
      ext: 'md',
      name: 'Markdown Document',
      description: 'Markdown Document',
      mimeType: 'text/markdown',
      role: 'Editor',
    },
    {
      ext: 'markdown',
      name: 'Markdown Document',
      description: 'Markdown Document',
      mimeType: 'text/markdown',
      role: 'Editor',
    },
    {
      ext: 'pdf',
      name: 'PDF Document',
      description: 'PDF Document',
      mimeType: 'application/pdf',
      role: 'Editor',
    },
  ],
  mac: {
    category: 'public.app-category.productivity',
    identity: null,
    files: ['!node_modules/@node-llama-cpp/*-cuda*/**'],
    // Electron 44+ requires macOS 13 (Ventura) or later.
    minimumSystemVersion: '13.0',
    extraFiles: toolExtraFiles('darwin'),
  },
  win: {
    target: [
      { target: 'nsis', arch: ['x64'] },
      { target: 'portable', arch: ['x64'] },
      { target: 'zip', arch: ['x64'] },
    ],
    artifactName: '${productName}-${version}-${arch}.${ext}',
    requestedExecutionLevel: 'asInvoker',
    legalTrademarks: 'Copyright (C) 2024-2026 ConcreteInfo',
    verifyUpdateCodeSignature: false,
    // Keep resource editing + signing enabled so CSC_LINK builds are signed;
    // electron-builder skips signing automatically when no certificate is set.
    signAndEditExecutable: true,
    extraFiles: toolExtraFiles('win32'),
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    displayLanguageSelector: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'PageWeaver',
    runAfterFinish: true,
    menuCategory: 'Productivity',
    license: 'LICENSE',
    warningsAsErrors: false,
    artifactName: '${productName}-Setup-${version}.${ext}',
    deleteAppDataOnUninstall: false,
    differentialPackage: true,
  },
  linux: {
    target: ['deb', 'AppImage', 'snap'],
    category: 'Utility',
    files: ['!node_modules/@node-llama-cpp/*-cuda*/**'],
    maintainer: 'ConcreteInfo <amit.wh@gmail.com>',
    extraFiles: toolExtraFiles('linux'),
    // v4.13.0 — keep the generated .desktop file's StartupWMClass in sync
    // with the top-level desktopName in package.json so DEs can link the
    // running window to the launcher icon. desktopName itself is read
    // from package.json (electron-builder merges package.json fields into
    // the linux config automatically).
    syncDesktopName: true,
  },
  // v4.13.0 — Snap packaging defaults. `grade: stable` is required for
  // the auto-updater to push updates to the stable track from GitHub
  // releases (electron-updater expects stable-grade snaps). We let
  // snapcraft pick its default channel set — the publish-side channels
  // live in `snapcraft.yaml` / the Snap Store, not in this config.
  snap: {
    confinement: 'strict',
    grade: 'stable',
  },
  deb: {
    depends: ['imagemagick', 'libreoffice-common'],
    description:
      'ConcreteInfo PageWeaver — Write. Shape. Transform. Markdown, AI, PDF and universal document conversion',
    maintainer: 'ConcreteInfo <amit.wh@gmail.com>',
  },
};
