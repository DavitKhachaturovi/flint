import { describe, expect, it } from 'vitest';
import { MobileData, type MobileChoice, type Network } from './mobile-data';

const make = (network: Network, choice: MobileChoice = 'text'): MobileData =>
  new MobileData({ network, choice, keep: () => undefined });

describe('what syncs on mobile data (D-224 Q3)', () => {
  it.each<[Network, MobileChoice, boolean, boolean]>([
    ['wifi', 'nothing', true, true],
    ['wifi', 'text', true, true],
    ['mobile', 'nothing', false, false],
    ['mobile', 'text', true, false],
    ['mobile', 'everything', true, true],
    ['none', 'nothing', true, true],
  ])('on %s with %s', (network, choice, run, carry) => {
    const data = make(network, choice);
    expect([data.mayRun(), data.mayCarry()]).toEqual([run, carry]);
  });

  it('says when what waited may go: Wi-Fi is back, or another choice', () => {
    const data = make('mobile');
    expect(data.on('wifi')).toBe(true);
    expect(data.on('wifi')).toBe(false);
    expect(data.on('mobile')).toBe(false);
    expect(data.choose('nothing')).toBe(false);
    expect(data.choose('everything')).toBe(true);
  });

  it('goes with the next network when it was offline in between', () => {
    const data = make('mobile');
    expect(data.on('none')).toBe(false);
    expect(data.on('wifi')).toBe(true);
    expect(data.on('none')).toBe(false);
    expect(data.on('mobile')).toBe(false);
  });

  it('syncs once when asked, and waits again after it', async () => {
    const data = make('mobile', 'nothing');
    let during = false;
    await data.once(() => Promise.resolve(void (during = data.mayRun())));
    expect([during, data.mayRun(), data.mayCarry()]).toEqual([true, false, false]);
  });
});
