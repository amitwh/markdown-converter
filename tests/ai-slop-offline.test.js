/** @jest-environment node */

const { offlineRewrite, stripWrappingCodeFence, analyzeText } = require('../src/ai-slop/AiSlop');

describe('offlineRewrite', () => {
  test('replaces high-confidence vocabulary and phrase tells without AI', () => {
    const input = [
      "In today's fast-paced world, we leverage a seamless holistic solution.",
      'Teams utilize cutting-edge methods at the end of the day.',
    ].join('\n');
    const result = offlineRewrite(input);
    expect(result.changed).toBe(true);
    expect(result.text.toLowerCase()).not.toContain('leverage');
    expect(result.text.toLowerCase()).not.toContain('seamless');
    expect(result.text.toLowerCase()).not.toContain('utilize');
    expect(result.text.toLowerCase()).not.toContain('cutting-edge');
    expect(result.text).toContain('Currently');
    expect(result.text).toContain('use');
    expect(result.text).toContain('in practice');
    expect(result.changes.length).toBeGreaterThanOrEqual(6);
  });

  test('preserves capitalisation and word forms', () => {
    const result = offlineRewrite('Utilize the tool. Utilized yesterday. Leveraging data.');
    expect(result.text).toBe('Use the tool. Used yesterday. Using data.');
  });

  test('handles serves as / acts as a / plays a key role in', () => {
    const result = offlineRewrite(
      'This serves as a check. It acts as a guard. Curing plays a key role in strength.'
    );
    expect(result.text).toContain('This is a check.');
    expect(result.text).toContain('It is a guard.');
    expect(result.text).toContain('Curing drives strength.');
  });

  test('never modifies code blocks or inline code', () => {
    const input = ['We utilize `utilize` here.', '', '```js', 'const seamless = utilize();', '```'].join('\n');
    const result = offlineRewrite(input);
    expect(result.text).toContain('We use `utilize` here.');
    expect(result.text).toContain('const seamless = utilize();');
  });

  test('leaves clean prose unchanged', () => {
    const clean = 'The cube press failed at 12 MPa. We retested three samples and they passed.';
    const result = offlineRewrite(clean);
    expect(result.changed).toBe(false);
    expect(result.text).toBe(clean);
    expect(result.changes).toEqual([]);
  });

  test('leaves structural and precision findings for human/AI review', () => {
    const input = 'Great question! Studies show 73% of mixes fail. In conclusion, keep it simple.';
    const result = offlineRewrite(input);
    expect(result.changed).toBe(false);
    expect(analyzeText(input).findings.length).toBeGreaterThan(0);
  });

  test('handles empty/null input safely', () => {
    expect(offlineRewrite('')).toEqual({ text: '', changed: false, changes: [] });
    expect(offlineRewrite(null)).toEqual({ text: '', changed: false, changes: [] });
  });
});

describe('stripWrappingCodeFence', () => {
  test('strips a single surrounding markdown fence', () => {
    expect(stripWrappingCodeFence('```markdown\n# Title\n\nBody\n```')).toBe('# Title\n\nBody');
    expect(stripWrappingCodeFence('~~~\ntext\n~~~')).toBe('text');
  });

  test('leaves ordinary text and inner fences untouched', () => {
    expect(stripWrappingCodeFence('# Title\n\nBody')).toBe('# Title\n\nBody');
    const withInner = 'Intro\n```js\nconst x = 1;\n```\nOutro';
    expect(stripWrappingCodeFence(withInner)).toBe(withInner);
    expect(stripWrappingCodeFence(null)).toBe('');
  });
});
