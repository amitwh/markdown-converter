/** @jest-environment node */

const {
  parseUnifiedDiff,
  parseHunkHeader,
  buildHunkPatch,
  hunkStats,
} = require('../src/utils/git-diff-parser');

const SAMPLE = `diff --git a/src/a.js b/src/a.js
index 1111111..2222222 100644
--- a/src/a.js
+++ b/src/a.js
@@ -1,4 +1,5 @@ function head
 line1
-old line
+new line
 line3
+added
@@ -10,2 +11,2 @@
 context
-old2
+new2
diff --git a/docs/readme.md b/docs/readme.md
new file mode 100644
--- /dev/null
+++ b/docs/readme.md
@@ -0,0 +1,2 @@
+# Title
+Body
`;

describe('parseHunkHeader', () => {
  test('parses counts and omitted count defaults', () => {
    expect(parseHunkHeader('@@ -1,4 +1,5 @@ function head')).toEqual({
      oldStart: 1,
      oldLines: 4,
      newStart: 1,
      newLines: 5,
      section: 'function head',
    });
    expect(parseHunkHeader('@@ -7 +7 @@')).toEqual({
      oldStart: 7,
      oldLines: 1,
      newStart: 7,
      newLines: 1,
      section: '',
    });
    expect(parseHunkHeader('not a hunk')).toBeNull();
  });
});

describe('parseUnifiedDiff', () => {
  test('splits files and hunks with accurate line counts', () => {
    const files = parseUnifiedDiff(SAMPLE);
    expect(files).toHaveLength(2);
    expect(files[0].path).toBe('src/a.js');
    expect(files[0].hunks).toHaveLength(2);
    expect(files[0].hunks[0].lines).toEqual([
      ' line1',
      '-old line',
      '+new line',
      ' line3',
      '+added',
    ]);
    expect(files[0].hunks[1].lines).toEqual([' context', '-old2', '+new2']);
    expect(files[0].hunks[1].index).toBe(1);
    expect(files[1].path).toBe('docs/readme.md');
    expect(files[1].hunks[0].lines).toEqual(['+# Title', '+Body']);
  });

  test('buildHunkPatch reconstructs a valid single-hunk patch', () => {
    const files = parseUnifiedDiff(SAMPLE);
    const patch = buildHunkPatch(files[0], files[0].hunks[0]);
    expect(patch).toContain('diff --git a/src/a.js b/src/a.js');
    expect(patch).toContain('--- a/src/a.js');
    expect(patch).toContain('+++ b/src/a.js');
    expect(patch).toContain('@@ -1,4 +1,5 @@ function head');
    expect(patch).toContain('+new line');
    expect(patch).not.toContain('@@ -10,2 +11,2 @@');
    expect(patch.endsWith('\n')).toBe(true);
  });

  test('handles no-newline marker and does not break counts', () => {
    const diff = `diff --git a/f b/f
--- a/f
+++ b/f
@@ -1 +1 @@
-old
\\ No newline at end of file
+new
`;
    const files = parseUnifiedDiff(diff);
    expect(files[0].hunks[0].lines).toEqual(['-old', '\\ No newline at end of file', '+new']);
    expect(buildHunkPatch(files[0], files[0].hunks[0])).toContain(
      '\\ No newline at end of file'
    );
  });

  test('marks binary diffs without hunks and ignores empty input', () => {
    const files = parseUnifiedDiff(
      'diff --git a/x.bin b/x.bin\nBinary files a/x.bin and b/x.bin differ\n'
    );
    expect(files).toHaveLength(1);
    expect(files[0].binary).toBe(true);
    expect(files[0].hunks).toHaveLength(0);
    expect(parseUnifiedDiff('')).toEqual([]);
    expect(parseUnifiedDiff(null)).toEqual([]);
  });

  test('parses minimal diff without diff --git header', () => {
    const files = parseUnifiedDiff('--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n-a\n+b\n');
    expect(files).toHaveLength(1);
    expect(files[0].oldPath).toBe('one.txt');
    expect(files[0].newPath).toBe('one.txt');
    expect(files[0].hunks).toHaveLength(1);
  });

  test('hunkStats counts additions and deletions', () => {
    const files = parseUnifiedDiff(SAMPLE);
    expect(hunkStats(files[0].hunks[0])).toEqual({ additions: 2, deletions: 1 });
    expect(hunkStats(files[0].hunks[1])).toEqual({ additions: 1, deletions: 1 });
    expect(hunkStats(null)).toEqual({ additions: 0, deletions: 0 });
  });
});
