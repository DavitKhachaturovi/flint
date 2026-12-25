/**
 * Flint's design tokens for the phone (docs/design/tokens.css, docs/09 §12): the same values under
 * the same names. Components use these, never raw colours.
 */
export const color = {
  groundWindow: '#0D0E10',
  groundSidebar: '#111214',
  /** Groups in Lists and subtasks (mockup 14): between the window and a card. */
  groundGroup: '#121315',
  groundCard: '#151619',
  groundHover: '#1A1B1E',
  groundFloat: '#1B1D20',
  groundTile: '#1F2124',
  /** Move, behind a swiped row (docs/09 §12). */
  groundAction: '#26282C',
  groundWell: '#0E0F11',
  edgeCard: '#232529',
  edgeFloat: '#2A2C30',
  edgeChip: '#2C2E33',
  edgeDivider: '#1C1E21',
  checkboxBorder: '#4A4D52',
  handle: '#3A3D42',
  textHighlight: '#FFFFFF',
  textPrimary: '#ECEDEE',
  textBody: '#E3E4E6',
  textIcon: '#C9CCCF',
  textHeadingSoft: '#B9BDC4',
  textSecondary: '#A4A7AB',
  textMuted: '#8E9196',
  textFaint: '#75787D',
  accent: '#9AA0AB',
  priorityLow: '#55585D',
  strongBg: '#ECEDEE',
  strongFg: '#0E0F11',
  scrim: 'rgba(5, 6, 7, 0.55)',
} as const;

export const radius = {
  check: 8,
  tile: 9,
  button: 10,
  row: 12,
  bar: 14,
  card: 18,
  popup: 22,
} as const;

/** docs/09 §12: phone sizes. */
export const size = {
  body: 16,
  title: 28,
  greeting: 30,
  label: 12,
  meta: 12.5,
} as const;

/** D-60: Onest (FiraGO for Georgian) and Geist Mono, registered by `modules/flint-system`. */
export const font = {
  regular: 'Onest_400Regular',
  medium: 'Onest_500Medium',
  semibold: 'Onest_600SemiBold',
  bold: 'Onest_700Bold',
  mono: 'GeistMono_400Regular',
} as const;

/** docs/03 §5 and §8, in milliseconds. */
export const duration = { fast: 120, base: 200, state: 260, sheet: 280, page: 320 } as const;
