/** What Android says Flint is on; `wifi` is also a cable. */
export type Network = 'none' | 'wifi' | 'mobile';

/** D-224 Q3: what syncs on mobile data: nothing, lists and notes, or pictures and files too. */
export type MobileChoice = 'nothing' | 'text' | 'everything';

export interface MobileView {
  readonly choice: MobileChoice;
  readonly network: Network;
  /** Sync waits for Wi-Fi: the cloud says so, calmly. */
  readonly waits: boolean;
  /** Pictures and files wait for Wi-Fi. */
  readonly filesWait: boolean;
}

/**
 * MOB-13, D-224 Q3: what may sync on the network the phone is on, for your own lists and for spaces
 * alike. Lists and notes go on any network unless chosen otherwise; pictures and files wait for Wi-Fi.
 */
export class MobileData {
  private network: Network;
  private choice: MobileChoice;
  /** Something waited for Wi-Fi: lists and notes, pictures and files. Offline ends neither. */
  private held = { text: false, files: false };
  /** How many "Sync once now" run. */
  private asked = 0;
  private readonly keep: (choice: MobileChoice) => void;
  private readonly listeners = new Set<() => void>();
  view: MobileView;

  constructor(options: {
    readonly network: Network;
    readonly choice: MobileChoice;
    readonly keep: (choice: MobileChoice) => void;
  }) {
    this.network = options.network;
    this.choice = options.choice;
    this.keep = options.keep;
    this.view = this.look();
    this.held = { text: this.view.waits, files: this.view.filesWait };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private look(): MobileView {
    const { network, choice } = this;
    const mobile = network === 'mobile';
    return {
      network,
      choice,
      waits: mobile && choice === 'nothing',
      filesWait: mobile && choice !== 'everything',
    };
  }

  /** True: something that waited may go now. */
  private update(): boolean {
    this.view = this.look();
    for (const listener of this.listeners) listener();
    if (this.network === 'none') return false;
    const { held } = this;
    this.held = { text: this.view.waits, files: this.view.filesWait };
    return (held.text && !this.held.text) || (held.files && !this.held.files);
  }

  /** Another network; whether what waited for it may go now. */
  on(network: Network): boolean {
    if (network === this.network) return false;
    this.network = network;
    return this.update();
  }

  choose(choice: MobileChoice): boolean {
    this.choice = choice;
    this.keep(choice);
    return this.update();
  }

  mayRun = (): boolean => !this.view.waits || this.asked > 0;
  mayCarry = (): boolean => !this.view.filesWait;

  /** Sync once now: lists and notes, although the choice says nothing. */
  async once<T>(work: () => Promise<T>): Promise<T> {
    this.asked++;
    try {
      return await work();
    } finally {
      this.asked--;
    }
  }
}
