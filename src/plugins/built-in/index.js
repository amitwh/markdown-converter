/**
 * Static registry of bundled plugins for the sandboxed main-window renderer.
 *
 * The Node PluginLoader discovers plugins from disk on the filesystem; the
 * renderer no longer has Node fs access, so built-ins are imported statically
 * and bundled. PluginLoader remains the Node-side discovery path for tests and
 * tooling.
 */

function entry(id, label, module, manifest) {
  const PluginClass = module.Plugin || module.default || null;
  return {
    id: manifest.id || id,
    name: manifest.name || label,
    version: manifest.version || '1.0.0',
    description: manifest.description || '',
    manifest,
    PluginClass,
    dir: `built-in/${id}`,
    builtIn: true,
  };
}

const aiAssistantModule = require('./ai-assistant/index.js');
const aiAssistantManifest = require('./ai-assistant/manifest.json');
const collaborationModule = require('./collaboration/index.js');
const collaborationManifest = require('./collaboration/manifest.json');
const writingStudioModule = require('./writing-studio/index.js');
const writingStudioManifest = require('./writing-studio/manifest.json');
const sampleModule = require('./_sample/index.js');
const sampleManifest = require('./_sample/manifest.json');

const builtInPlugins = [
  entry('ai-assistant', 'AI Assistant', aiAssistantModule, aiAssistantManifest),
  entry('collaboration', 'Collaboration', collaborationModule, collaborationManifest),
  entry('writing-studio', 'Writing Studio', writingStudioModule, writingStudioManifest),
  entry('_sample', 'Sample Plugin', sampleModule, sampleManifest),
];

module.exports = { builtInPlugins };
