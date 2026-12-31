import { type ReactElement } from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { color } from '../theme';

/**
 * The desktop's drawings (its `main-window/icons.tsx`, and the slash menu's) wherever both apps have
 * the same thing (D-212); the rest in the same hand, on 24 × 24.
 */
const LINES = {
  today: [
    'M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  ],
  inbox: [
    'M22 12h-6l-2 3h-4l-2-3H2',
    'M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1Z',
  ],
  lists: ['M9 6h11M9 12h11M9 18h11', 'm3.5 6 1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2'],
  note: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z', 'M14 3v6h6M8 13h8M8 17h5'],
  plus: ['M12 5v14M5 12h14'],
  back: ['M19 12H5M11 6l-6 6 6 6'],
  move: ['M5 12h14M13 6l6 6-6 6'],
  chevron: ['m9 6 6 6-6 6'],
  down: ['m6 9 6 6 6-6'],
  up: ['m6 15 6-6 6 6'],
  select: ['m8.5 12.3 2.4 2.4 4.6-5'],
  viewCards: [
    'M5 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM15 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM5 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1ZM15 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Z',
  ],
  viewRows: [
    'M5.5 5h13A1.5 1.5 0 0 1 20 6.5v2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 8.5v-2A1.5 1.5 0 0 1 5.5 5ZM5.5 14h13a1.5 1.5 0 0 1 1.5 1.5v2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-2A1.5 1.5 0 0 1 5.5 14Z',
  ],
  swipe: ['M4 12h16M14 6l6 6-6 6'],
  trash: [
    'M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2',
    'M5 6l1 14a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-14M10 11v6M14 11v6',
  ],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.9 1.9 0 0 0 3.4 0'],
  pin: [
    'M12 17v5',
    'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
  ],
  text: ['M4 7h16M4 12h16M4 17h10'],
  subtasks: ['M14 7.25h7M14 16.75h7'],
  flag: ['M5 21V4M5 4h11l-2 4 2 4H5'],
  checklist: ['m8.5 12 2.5 2.5 4.5-5'],
  bullets: ['M9 6h12M9 12h12M9 18h12'],
  numbers: ['M10 6h11M10 12h11M10 18h11M4 4v4M3 18h3l-3 2h3'],
  indent: ['M11 6h10M11 12h10M11 18h10M3 9l3 3-3 3'],
  outdent: ['M11 6h10M11 12h10M11 18h10M6 9l-3 3 3 3'],
  heading: ['M6 5v14M18 5v14M6 12h12'],
  bold: ['M7 5h6a3.5 3.5 0 0 1 0 7H7ZM7 12h7a3.5 3.5 0 0 1 0 7H7Z'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  link: ['M9 17H7A5 5 0 0 1 7 7h2', 'M15 7h2a5 5 0 1 1 0 10h-2', 'M8 12h8'],
  camera: ['M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z'],
  file: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z', 'M14 3v6h6'],
  phone: ['M11 18h2'],
  tile: ['M16.5 13.5v6M13.5 16.5h6'],
  cloud: ['M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z'],
  cloudOk: [
    'M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z',
    'm9.85 13.5 2 2 3.5-3.5',
  ],
  cloudBusy: [
    'M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z',
    'M12.6 10v5m-2-2 2 2 2-2',
  ],
  cloudOff: ['M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z', 'M4 4l16 16'],
  cloudAlert: [
    'M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z',
    'M12.6 9v3.5M12.6 15.5v.01',
  ],
  /** Waiting for Wi-Fi: a pause sign, not the "!" of something wrong (D-224). */
  cloudWait: [
    'M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z',
    'M10.9 11v4M13.9 11v4',
  ],
  wifi: [
    'M3 9.5a13 13 0 0 1 18 0M6 13a8.5 8.5 0 0 1 12 0M9 16.400a4.2 4.2 0 0 1 6 0M12 19.500v.01',
  ],
  person: ['M12 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z', 'M5.5 19.500a6.5 6.5 0 0 1 13 0'],
  people: [
    'M9 5.3a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z',
    'M3 19a6 6 0 0 1 12 0',
    'M16 5.6a3.2 3.2 0 0 1 0 5.8M17.5 14a6 6 0 0 1 3.5 5',
  ],
  info: ['M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z', 'M12 11v5M12 8v.01'],
  close: ['M6 6l12 12M18 6 6 18'],
  clock: ['M12 7v5l3.5 2'],
  sort: ['M4 7h16M7 12h10M10 17h4'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'],
  top: ['M5 4h14M12 20V9M7 13l5-5 5 5'],
  swap: ['M4 8h13M14 5l3 3-3 3M20 16H7M10 13l-3 3 3 3'],
  search: ['m20 20-3.5-3.5'],
  hash: ['M4 9h16M4 15h16M10 3 8 21M16 3l-2 18'],
  send: ['M12 19V5', 'm5 12 7-7 7 7'],
  check: ['m5 12.5 4.5 4.5L19 7.5'],
  pencil: ['M4 20h4L19 9l-4-4L4 16Z', 'm13.5 6.5 4 4'],
  copy: ['M9 9h11v11H9Z', 'M5 15H4V4h11v1'],
  settings: ['M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'],
  image: ['m3.5 17 5-5 4 4 2.5-2.5 5.5 5.5'],
  roll: ['M4 12h15M13 6l6 6-6 6'],
  lock: ['M8 11V8a4 4 0 0 1 8 0v3'],
  lockOpen: ['M8 11V7.5a4 4 0 0 1 7.6-1.8'],
  task: [],
  more: [],
} as const;

export type IconName = keyof typeof LINES;

/** The lines' weight where the mockup's isn't 1.9. */
const WEIGHTS: Partial<Record<IconName, number>> = {
  back: 2,
  plus: 2,
  today: 2,
  heading: 2,
  bold: 2.2,
  cloud: 1.8,
  cloudOk: 1.8,
  cloudBusy: 1.8,
  cloudOff: 1.8,
  cloudAlert: 1.8,
  cloudWait: 1.8,
};

export function Icon(props: {
  readonly name: IconName;
  readonly size?: number;
  readonly color?: string;
  readonly weight?: number;
  /** Drawn full instead of as an outline: a pinned pin. */
  readonly filled?: boolean;
}): ReactElement {
  const { name, size = 20, color: stroke = color.textIcon, weight = WEIGHTS[name] ?? 1.9 } = props;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={props.filled ? stroke : 'none'}
      stroke={stroke}
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === 'checklist' && <Rect x={4} y={4} width={16} height={16} rx={4} />}
      {name === 'subtasks' &&
        [4, 13.5].map((y) => <Rect key={y} x={3} y={y} width={6.5} height={6.5} rx={1.8} />)}
      {name === 'tile' &&
        (['4 4', '13 4', '4 13'] as const).map((at) => {
          const [x, y] = at.split(' ');
          return <Rect key={at} x={x} y={y} width={7} height={7} rx={2} />;
        })}
      {name === 'phone' && <Rect x={6} y={2} width={12} height={20} rx={3} />}
      {name === 'camera' && <Circle cx={12} cy={13} r={3.4} />}
      {name === 'bullets' &&
        [6, 12, 18].map((y) => <Circle key={y} cx={4} cy={y} r={1} fill={stroke} stroke="none" />)}
      {(name === 'clock' || name === 'select') && <Circle cx={12} cy={12} r={9} />}
      {name === 'search' && <Circle cx={11} cy={11} r={7} />}
      {name === 'today' && <Circle cx={12} cy={12} r={4} />}
      {name === 'image' && <Rect x={3} y={4} width={18} height={16} rx={3} />}
      {name === 'image' && <Circle cx={15.5} cy={9} r={1.5} />}
      {name === 'task' && <Rect x={4} y={4} width={16} height={16} rx={5} />}
      {(name === 'lock' || name === 'lockOpen') && (
        <Rect x={5} y={11} width={14} height={9.5} rx={2.2} />
      )}
      {name === 'more' &&
        [5, 12, 19].map((x) => (
          <Circle key={x} cx={x} cy={12} r={1.8} fill={stroke} stroke="none" />
        ))}
      {LINES[name].map((d) => (
        <Path key={d} d={d} />
      ))}
    </Svg>
  );
}
