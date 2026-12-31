import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ECHO_MS, SavedText } from './saved-text.js';

const calm = { composing: false, locked: false, keys: true };

/** An editor over a file on a clock: a save lands after a while, and every change of the file is read
 * and shown a while after, as in Flint (main keeps the file's text when nothing was typed). */
function desk(text: string, trims = false) {
  let now = 0;
  const due: { at: number; order: number; run: () => void }[] = [];
  let order = 0;
  let shown = 0;
  let written = 0;
  const later = (ms: number, run: () => void): void => {
    due.push({ at: now + ms, order: order++, run });
  };
  const ledger = new SavedText(text, { trims, now: () => now });
  const desk = {
    ledger,
    file: text,
    prop: text,
    keys: true,
    saveMs: 20,
    echoMs: 30,
    fails: 0,
    timer: 0,
    /** Goes on by `ms`, one thing after another. */
    wait(ms: number): void {
      const end = now + ms;
      for (;;) {
        const next = due
          .filter((each) => each.at <= end)
          .sort((a, b) => a.at - b.at || a.order - b.order)[0];
        if (!next) break;
        due.splice(due.indexOf(next), 1);
        now = Math.max(now, next.at);
        next.run();
      }
      now = end;
    },
    write(next: string): void {
      desk.file = next;
      const read = next;
      // One read after another: an older one never comes after a newer one.
      shown = Math.max(shown, now + desk.echoMs);
      later(shown - now, () => {
        desk.prop = read;
        desk.look();
      });
    },
    look(): void {
      const verdict = ledger.judge(desk.prop, { ...calm, keys: desk.keys });
      if (verdict === 'take') ledger.took(desk.prop);
      if (verdict === 'wait') later(500, () => desk.look());
    },
    type(next: string): void {
      ledger.typed(next);
      const mine = ++desk.timer;
      later(600, () => {
        if (mine === desk.timer) desk.save();
      });
    },
    save(): void {
      if (!ledger.unsaved) return;
      const sent = ledger.value;
      ledger.save();
      const ok = desk.fails-- <= 0;
      // Main writes one after another, in the order asked.
      written = Math.max(written, now + desk.saveMs);
      later(written - now, () => {
        if (ok) desk.write(trims ? sent.trim() : sent);
        ledger.saved(sent, ok);
        if (!ok) later(3000, () => desk.save());
      });
    },
  };
  return desk;
}

describe('what was typed and what the file has (D-200)', () => {
  it('changes elsewhere between: what is shown is what the file has, once all is quiet', () => {
    const step = fc.record({
      what: fc.constantFrom('type', 'back', 'outside', 'undo'),
      pause: fc.integer({ min: 0, max: 3000 }),
      saveMs: fc.integer({ min: 0, max: 2000 }),
      echoMs: fc.integer({ min: 0, max: 900 }),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 25 }), (steps) => {
        const d = desk('Hello');
        let count = 0;
        for (const each of steps) {
          Object.assign(d, { saveMs: each.saveMs, echoMs: each.echoMs });
          if (each.what === 'type') d.type(`${d.ledger.value}a`);
          else if (each.what === 'back') d.type(d.ledger.value.slice(0, -1));
          else d.write(each.what === 'undo' ? 'Hello' : `Elsewhere ${++count}`);
          // Not typed over within the same moment: what was typed is there.
          const typed = d.ledger.value;
          d.wait(0);
          if (d.ledger.unsaved) expect(d.ledger.value).toBe(typed);
          d.wait(each.pause);
        }
        d.wait(30_000);
        expect(d.ledger.value).toBe(d.file);
      }),
      { numRuns: 1000 },
    );
  });

  it('typed text is never taken back, doubled or lost, whatever the saves and echoes take', () => {
    const step = fc.record({
      back: fc.boolean(),
      pause: fc.integer({ min: 0, max: 1500 }),
      saveMs: fc.integer({ min: 0, max: 4000 }),
      echoMs: fc.integer({ min: 0, max: 900 }),
      fails: fc.integer({ min: 0, max: 1 }),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 25 }), fc.boolean(), (steps, trims) => {
        const d = desk('Hello', trims);
        let typed = 'Hello';
        for (const each of steps) {
          Object.assign(d, { saveMs: each.saveMs, echoMs: each.echoMs, fails: each.fails });
          typed = each.back ? typed.slice(0, -1) : `${typed}${'ab \n'[typed.length % 4]}`;
          d.type(typed);
          d.wait(each.pause);
          expect(d.ledger.value).toBe(typed);
        }
        Object.assign(d, { saveMs: 20, echoMs: 30, fails: 0 });
        d.wait(30_000);
        expect(d.ledger.value).toBe(typed);
        expect(trims ? d.file.trim() : d.file).toBe(trims ? typed.trim() : typed);
      }),
      { numRuns: 1000 },
    );
  });

  it('a letter typed again after another device wrote the very text without it is saved', () => {
    const ledger = new SavedText('Hello', { now: () => 0 });
    ledger.typed('Helloa');
    ledger.save();
    ledger.saved('Helloa', true);
    // The other device's "Hello" comes while it is just what is typed here too.
    ledger.typed('Hello');
    expect(ledger.judge('Hello', calm)).toBe('same');
    ledger.typed('Helloa');
    expect(ledger.unsaved).toBe(true);
    expect(ledger.save()).toBe('Hello');
    ledger.saved('Helloa', true);
    expect(ledger.unsaved).toBe(false);
  });

  it('a letter taken back as its save returns stays taken back', () => {
    const d = desk('Hello abc');
    d.type('Hello abcd');
    d.wait(625);
    d.type('Hello abc');
    d.wait(10_000);
    expect([d.ledger.value, d.file]).toEqual(['Hello abc', 'Hello abc']);
  });

  it('a slow save, the letter taken back meanwhile: an older echo that looks the same changes nothing', () => {
    const d = desk('Hello');
    d.type('Hello!');
    d.wait(700);
    d.type('Hello');
    d.saveMs = 4000;
    d.wait(610);
    d.type('Helloa');
    d.wait(4700);
    d.type('Hello');
    d.wait(20_000);
    expect([d.ledger.value, d.file]).toEqual(['Hello', 'Hello']);
  });

  it('a change from outside shows once nothing typed waits, never left out for good', () => {
    const d = desk('Hello');
    d.wait(1000);
    d.write('Hello there');
    d.wait(100);
    expect(d.ledger.value).toBe('Hello there');
    // Typed and taken back: nothing is saved over what came meanwhile.
    d.type('Hello there!');
    d.type('Hello there');
    d.write('From elsewhere');
    d.wait(ECHO_MS + 1000);
    expect([d.ledger.value, d.file]).toEqual(['From elsewhere', 'From elsewhere']);
  });

  it('an undo from outside the editor shows at once when the save’s own text has come back', () => {
    const d = desk('Hello');
    d.type('Hello you');
    // Also with a letter typed and taken back last.
    d.type('Hello yous');
    d.type('Hello you');
    d.wait(1000);
    d.write('Hello');
    d.wait(40);
    expect(d.ledger.value).toBe('Hello');
  });

  it('something added under it shows at once, also right after a save (D-198)', () => {
    const d = desk('Hello');
    d.type('Hello you');
    d.wait(660);
    d.write('Hello you\n\nCaptured');
    d.wait(40);
    expect(d.ledger.value).toBe('Hello you\n\nCaptured');
  });

  it('a save that failed is still unsaved, and nothing from outside replaces what was typed', () => {
    const d = desk('Hello');
    d.fails = 2;
    d.type('Hello you');
    d.wait(700);
    expect(d.ledger.unsaved).toBe(true);
    d.write('Other');
    d.wait(2000);
    expect(d.ledger.value).toBe('Hello you');
    d.wait(15_000);
    expect(d.file).toBe('Hello you');
  });

  it('a task’s body: white space at the end stays while typing; a change from elsewhere shows if nothing was typed, or once left', () => {
    const d = desk('Call', true);
    d.type('Call Alex ');
    d.wait(10_000);
    expect([d.ledger.value, d.file]).toEqual(['Call Alex ', 'Call Alex']);
    d.write('Call Alex today');
    d.wait(5000);
    expect(d.ledger.value).toBe('Call Alex ');
    d.keys = false;
    d.ledger.left();
    d.wait(1000);
    expect(d.ledger.value).toBe('Call Alex today');
    d.keys = true;
    d.write('Call Unicorn');
    d.wait(100);
    expect(d.ledger.value).toBe('Call Unicorn');
  });

  it('a text handed over is as one just sent: an older one read before it doesn’t replace it (D-201)', () => {
    let now = 0;
    const ledger = new SavedText('Hello', { now: () => now });
    ledger.handOver('Hello you');
    expect(ledger.judge('Hello you', calm)).toBe('take');
    ledger.took('Hello you');
    now = 700;
    expect(ledger.judge('Hello', calm)).toBe('wait');
    // Handed over and typed in: still not.
    ledger.typed('Hello you!');
    expect(ledger.judge('Hello', calm)).toBe('wait');
    // Once it is surely over, a change from elsewhere shows.
    ledger.typed('Hello you');
    now = ECHO_MS + 1;
    expect(ledger.judge('Elsewhere', calm)).toBe('take');
  });

  it('a save from before a hand-over ends after it: it says nothing about the text handed over (D-201)', () => {
    const ledger = new SavedText('Hello', { now: () => 0 });
    ledger.typed('Hello A');
    expect(ledger.save()).toBe('Hello');
    // Given away and got back, longer, while that save still runs.
    ledger.handOver('Hello A and B');
    expect(ledger.judge('Hello A and B', calm)).toBe('take');
    ledger.took('Hello A and B');
    ledger.saved('Hello A', true);
    expect(ledger.unsaved).toBe(false);
    ledger.typed('Hello A and B!');
    expect(ledger.save()).toBe('Hello A and B');
    ledger.saved('Hello A and B!', true);
    expect(ledger.unsaved).toBe(false);
  });

  it('another window’s text shows at once; nothing goes in under a letter being composed', () => {
    const ledger = new SavedText('a', { now: () => 0 });
    ledger.typed('ab');
    expect(ledger.judge('x', { ...calm, locked: true })).toBe('take');
    ledger.took('x');
    expect(ledger.judge('y', { ...calm, composing: true })).toBe('wait');
    expect(ledger.judge('y', calm)).toBe('take');
  });
});
