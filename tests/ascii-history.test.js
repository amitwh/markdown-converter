/**
 * @jest-environment jsdom
 *
 * Tests the pure output-history helpers behind the ASCII Art Studio's
 * clipboard history (src/renderer/ascii-history.js).
 */
const History = require('../src/renderer/ascii-history');

function makeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: jest.fn((key) => (data.has(key) ? data.get(key) : null)),
    setItem: jest.fn((key, value) => {
      data.set(key, String(value));
    }),
    data,
  };
}

describe('ascii-history: pure helpers', () => {
  test('addHistoryItem prepends newest items without mutating the input', () => {
    const original = [{ id: 'h1', text: 'ONE', createdAt: 1 }];
    const next = History.addHistoryItem(original, 'TWO', { now: 2, id: 'h2' });
    expect(next.map((i) => i.text)).toEqual(['TWO', 'ONE']);
    expect(next[0]).toEqual({ id: 'h2', text: 'TWO', createdAt: 2 });
    expect(original).toHaveLength(1);
  });

  test('addHistoryItem collapses consecutive duplicates but keeps non-consecutive ones', () => {
    let history = History.addHistoryItem([], 'A', { now: 1, id: 'h1' });
    history = History.addHistoryItem(history, 'A', { now: 2, id: 'h2' });
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe('h1');

    history = History.addHistoryItem(history, 'B', { now: 3, id: 'h3' });
    history = History.addHistoryItem(history, 'A', { now: 4, id: 'h4' });
    expect(history.map((i) => i.text)).toEqual(['A', 'B', 'A']);
  });

  test('addHistoryItem caps the list at max (default 20)', () => {
    let history = [];
    for (let i = 0; i < 25; i++) {
      history = History.addHistoryItem(history, `ITEM-${i}`, {
        now: i + 1,
        id: `h${i}`,
      });
    }
    expect(history).toHaveLength(History.MAX_ITEMS);
    expect(history[0].text).toBe('ITEM-24');
    expect(history[history.length - 1].text).toBe('ITEM-5');
  });

  test('addHistoryItem ignores empty or non-string text and generates unique ids', () => {
    expect(History.addHistoryItem([], '', { now: 1 })).toEqual([]);
    expect(History.addHistoryItem([], null, { now: 1 })).toEqual([]);
    const first = History.addHistoryItem([], 'A', { now: 5 });
    const second = History.addHistoryItem(first, 'B', { now: 5 });
    expect(first[0].id).not.toBe(second[0].id);
  });

  test('removeHistoryItem removes by id and clearHistory returns []', () => {
    const history = [
      { id: 'h1', text: 'A', createdAt: 1 },
      { id: 'h2', text: 'B', createdAt: 2 },
    ];
    expect(History.removeHistoryItem(history, 'h1').map((i) => i.id)).toEqual(['h2']);
    expect(History.removeHistoryItem(history, 'missing')).toHaveLength(2);
    expect(History.clearHistory()).toEqual([]);
  });

  test('snippet strips leading newlines and truncates with an ellipsis', () => {
    expect(History.snippet('\n\nHELLO\nWORLD', 50)).toBe('HELLO\nWORLD');
    const long = 'x'.repeat(20);
    expect(History.snippet(long, 10)).toBe('xxxxxxxxxx…');
    expect(History.snippet(null)).toBe('');
  });
});

describe('ascii-history: load and save', () => {
  test('loadHistory returns [] for missing, corrupt or non-array data', () => {
    expect(History.loadHistory(null)).toEqual([]);
    expect(History.loadHistory(makeStorage())).toEqual([]);
    expect(History.loadHistory(makeStorage({ [History.HISTORY_KEY]: '{not json' }))).toEqual([]);
    expect(History.loadHistory(makeStorage({ [History.HISTORY_KEY]: '{"a":1}' }))).toEqual([]);
  });

  test('loadHistory sanitizes entries, drops invalid items and caps length', () => {
    const raw = ['LEGACY', { text: '' }, { id: 'h1', text: 'ONE', createdAt: 7 }, { nope: 1 }];
    const loaded = History.loadHistory(
      makeStorage({ [History.HISTORY_KEY]: JSON.stringify(raw) }),
      {
        max: 2,
      }
    );
    expect(loaded).toHaveLength(2);
    expect(loaded[0].text).toBe('LEGACY');
    expect(loaded[1]).toEqual({ id: 'h1', text: 'ONE', createdAt: 7 });
  });

  test('loadHistory handles a throwing storage', () => {
    const storage = {
      getItem: () => {
        throw new Error('denied');
      },
    };
    expect(History.loadHistory(storage)).toEqual([]);
  });

  test('saveHistory writes JSON and reports failure without throwing', () => {
    const storage = makeStorage();
    expect(History.saveHistory(storage, [{ id: 'h1', text: 'A', createdAt: 1 }])).toBe(true);
    expect(JSON.parse(storage.data.get(History.HISTORY_KEY))).toEqual([
      { id: 'h1', text: 'A', createdAt: 1 },
    ]);
    const broken = {
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(History.saveHistory(broken, [])).toBe(false);
    expect(History.saveHistory(null, [])).toBe(false);
  });
});

describe('ascii-history: createHistoryStore', () => {
  test('persists adds, removes and clears to storage', () => {
    const storage = makeStorage();
    const store = History.createHistoryStore(storage);
    store.add('ONE');
    store.add('TWO');
    expect(store.list().map((i) => i.text)).toEqual(['TWO', 'ONE']);
    const saved = JSON.parse(storage.data.get(History.HISTORY_KEY));
    expect(saved.map((i) => i.text)).toEqual(['TWO', 'ONE']);

    const twoId = saved[0].id;
    store.remove(twoId);
    expect(store.list().map((i) => i.text)).toEqual(['ONE']);
    expect(JSON.parse(storage.data.get(History.HISTORY_KEY))).toHaveLength(1);

    store.clear();
    expect(store.list()).toEqual([]);
    expect(JSON.parse(storage.data.get(History.HISTORY_KEY))).toEqual([]);
  });

  test('reloads persisted history in a new store instance', () => {
    const storage = makeStorage();
    const first = History.createHistoryStore(storage);
    first.add('KEEP');
    const second = History.createHistoryStore(storage);
    expect(second.list().map((i) => i.text)).toEqual(['KEEP']);
  });

  test('consecutive duplicate adds do not write again', () => {
    const storage = makeStorage();
    const store = History.createHistoryStore(storage);
    store.add('SAME');
    const writesAfterFirst = storage.setItem.mock.calls.length;
    store.add('SAME');
    expect(storage.setItem.mock.calls.length).toBe(writesAfterFirst);
    expect(store.list()).toHaveLength(1);
  });

  test('keeps working in memory when storage throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    const store = History.createHistoryStore(broken);
    store.add('STILL WORKS');
    expect(store.list().map((i) => i.text)).toEqual(['STILL WORKS']);
    store.clear();
    expect(store.list()).toEqual([]);
  });

  test('works with real jsdom localStorage', () => {
    window.localStorage.clear();
    const store = History.createHistoryStore(window.localStorage);
    store.add('LOCAL');
    const raw = window.localStorage.getItem(History.HISTORY_KEY);
    expect(JSON.parse(raw)[0].text).toBe('LOCAL');
    const reopened = History.createHistoryStore(window.localStorage);
    expect(reopened.list().map((i) => i.text)).toEqual(['LOCAL']);
  });
});
