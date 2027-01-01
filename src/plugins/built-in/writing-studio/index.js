const { PluginAPI } = require('../../../plugins/plugin-api');
const { SprintEngine } = require('./sprint-engine');
const { GoalTracker } = require('./goal-tracker');
const { SnapshotManager } = require('./snapshot-manager');
const { ProjectManager } = require('./project-manager');

class WritingStudioPlugin extends PluginAPI {
  init(context) {
    this.context = context;

    this.sprintEngine = new SprintEngine({
      onEvent: (name, data) => context.events.emit(name, data),
    });
    this.goalTracker = new GoalTracker(context.settings);
    this.snapshotManager = new SnapshotManager(context.settings);
    this.projectManager = new ProjectManager({
      readFile: (p) => context.ipc.invoke('read-file', p),
      writeFile: (p, c) => context.ipc.invoke('write-file', p, c),
      fileExists: (p) => context.ipc.invoke('path-exists', p),
      listDir: (p) => context.ipc.invoke('list-directory', p),
    });

    this._engines = {
      sprint: this.sprintEngine,
      goals: this.goalTracker,
      snapshots: this.snapshotManager,
      projects: this.projectManager,
    };

    this._registerCommands(context);
    this._registerStatusBar(context);
    this._registerExportFormats(context);
  }

  _registerCommands(context) {
    const { sprintEngine, snapshotManager, goalTracker } = this;

    // NOTE: settings.get and all engine methods are async (IPC-backed
    // backend) — every handler below awaits what it reads.

    context.commands.register(
      'start-sprint',
      'Studio: Start Sprint',
      async () => {
        const duration = (await context.settings.get('sprintDuration')) || 25;
        const content = context.editor.getContent() || '';
        const words = content.split(/\s+/).filter(Boolean).length;
        sprintEngine.start(duration, words);
      },
      'Ctrl+Alt+S'
    );

    context.commands.register(
      'stop-sprint',
      'Studio: Stop Sprint',
      async () => {
        if (!sprintEngine.isActive()) return;
        const content = context.editor.getContent() || '';
        const words = content.split(/\s+/).filter(Boolean).length;
        const result = sprintEngine.stop(words);
        await goalTracker.addWords(result.wordDelta);
        context.events.emit('sprint:stopped', result);
      },
      'Ctrl+Alt+Shift+S'
    );

    context.commands.register(
      'take-snapshot',
      'Studio: Take Snapshot',
      async () => {
        const content = context.editor.getContent() || '';
        await snapshotManager.create(content, 'manual');
        context.events.emit('snapshot:created', {});
      },
      'Ctrl+Alt+N'
    );

    context.commands.register(
      'restore-last-snapshot',
      'Studio: Restore Last Snapshot',
      async () => {
        const snaps = await snapshotManager.list();
        if (snaps.length === 0) return;
        const content = await snapshotManager.restore(snaps[0].id);
        context.editor.insertAtCursor(content);
      },
      'Ctrl+Alt+Z'
    );

    context.commands.register('new-project', 'Studio: New Project', () => {
      context.events.emit('studio:new-project', {});
    });

    context.commands.register(
      'compile-manuscript',
      'Studio: Compile Manuscript',
      () => {
        context.events.emit('studio:compile', {});
      },
      'Ctrl+Alt+E'
    );

    context.commands.register(
      'proofread-document',
      'Studio: Proofread Document',
      () => {
        if (context.events.hasHandler('ai:analyze')) {
          const content = context.editor.getContent() || '';
          context.events.emit('ai:analyze', { text: content, type: 'grammar' });
        }
      },
      'Ctrl+Alt+G'
    );
  }

  _registerStatusBar(context) {
    context.statusBar.registerIndicator('word-goal', {
      text: '0/1000',
      tooltip: 'Daily word goal progress',
    });
    context.statusBar.registerIndicator('sprint-timer', {
      text: '',
      tooltip: 'Writing sprint timer',
    });
  }

  // Example usage of context.formats.registerExportFormat (Task 17): adds
  // a "Writing Studio Summary" entry to the Export menu that writes a
  // plain-text snapshot of today's sprint/goal progress instead of going
  // through Pandoc. Doubles as documentation for how a plugin can offer
  // its own export target.
  _registerExportFormats(context) {
    const { sprintEngine, goalTracker } = this;

    context.formats.registerExportFormat('sprint-summary', {
      label: 'Writing Studio Summary (.txt)',
      extension: 'txt',
      handler: async (markdownContent, outputPath) => {
        const goal = (await context.settings.get('dailyGoal')) || 1000;
        const progress = await goalTracker.getDailyProgress(goal);
        const streak = await goalTracker.getStreak(goal);
        const wordCount = (markdownContent || '').split(/\s+/).filter(Boolean).length;

        const lines = [
          'Writing Studio Summary',
          '=======================',
          `Generated: ${new Date().toISOString()}`,
          '',
          `Document word count: ${wordCount}`,
          `Daily goal: ${goal}`,
          `Words written today: ${progress.written} (${progress.pct}%)`,
          `Current streak: ${streak} day(s)`,
          `Sprint active: ${sprintEngine.isActive() ? 'yes' : 'no'}`,
          '',
        ];

        if (
          typeof window === 'undefined' ||
          !window.electronAPI ||
          typeof window.electronAPI.invoke !== 'function'
        ) {
          throw new Error('File bridge is unavailable for plugin export.');
        }
        const writeResult = await window.electronAPI.invoke('write-file', {
          path: outputPath,
          content: lines.join('\n'),
        });
        if (writeResult === false) {
          throw new Error('Could not write the export file.');
        }
      },
    });
  }

  deactivate() {
    if (this._sprintInterval) clearInterval(this._sprintInterval);
  }

  getEngines() {
    return this._engines;
  }
}

module.exports = { Plugin: WritingStudioPlugin };
