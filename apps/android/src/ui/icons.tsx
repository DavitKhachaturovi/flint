import { type ReactElement } from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { color } from '../theme';

/** The icons of mockup 14, drawn on 24 × 24 as there. */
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
  trash: ['M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.9 1.9 0 0 0 3.4 0'],
  pin: ['M12 17v5M9 10.8V4h6v6.8l3 3.2v2H6v-2Z'],
  text: ['M4 6h16M4 12h16M4 18h10'],
  flag: ['M5 21V4M5 4h11l-2 4 2 4H5'],
  checklist: ['m4.5 16 1.5 1.5 3-3M13 7h8M13 16h8'],
  bullets: ['M9 6h12M9 12h12M9 18h12'],
  numbers: ['M10 6h11M10 12h11M10 18h11M4 4v4M3 18h3l-3 2h3'],
  indent: ['M11 6h10M11 12h10M11 18h10M3 9l3 3-3 3'],
  outdent: ['M11 6h10M11 12h10M11 18h10M6 9l-3 3 3 3'],
  heading: ['M6 5v14M18 5v14M6 12h12'],
  bold: ['M7 5h6a3.5 3.5 0 0 1 0 7H7ZM7 12h7a3.5 3.5 0 0 1 0 7H7Z'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  link: [
    'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1',
    'M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
  ],
  camera: ['M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z'],
  file: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z', 'M14 3v6h6'],
  phone: ['M11 18h2'],
  cloud: ['M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z'],
  cloudOk: [
    'M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z',
    'm9.85 13.5 2 2 3.5-3.5',
  ],
  cloudBusy: [
    'M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z',
    'M12 15.6v-4.8M9.9 12.6l2.1-2.1 2.1 2.1',
  ],
  cloudOff: ['M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z', 'M4 4l16 16'],
  cloudAlert: [
    'M7 18.5a4.5 4.5 0 0 1-.5-8.97A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 10Z',
    'M12 9.6v3.2M12 15.6v.1',
  ],
  close: ['M6 6l12 12M18 6 6 18'],
  clock: ['M12 7v5l3.5 2'],
  sort: ['M4 7h16M7 12h10M10 17h4'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'],
  top: ['M5 4h14M12 20V9M7 13l5-5 5 5'],
  swap: ['M4 8h13M14 5l3 3-3 3M20 16H7M10 13l-3 3 3 3'],
  search: ['m20 20-3.5-3.5'],
  hash: ['M4 9h16M4 15h16M10 3 8 21M16 3l-2 18'],
  send: ['M12 19V5M6 11l6-6 6 6'],
  check: ['m5 12 5 5 9-10'],
  pencil: ['M4 20h4L19 9l-4-4L4 16Z', 'm13.5 6.5 4 4'],
  copy: ['M9 9h11v11H9Z', 'M5 15H4V4h11v1'],
  settings: ['M4 21v-2a4 4 0 0 1 4-4h0M12 3l2 2-7 7H5v-2Z', 'M18 12v2M18 20v2M13 17h2M21 17h2'],
  image: ['m21 16-5-5-8 8'],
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
};

export function Icon(props: {
  readonly name: IconName;
  readonly size?: number;
  readonly color?: string;
  readonly weight?: number;
}): ReactElement {
  const { name, size = 20, color: stroke = color.textIcon, weight = WEIGHTS[name] ?? 1.9 } = props;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === 'checklist' && <Rect x={3} y={4} width={6} height={6} rx={1.5} />}
      {name === 'phone' && <Rect x={6} y={2} width={12} height={20} rx={3} />}
      {name === 'camera' && <Circle cx={12} cy={13} r={3.4} />}
      {name === 'bullets' &&
        [6, 12, 18].map((y) => <Circle key={y} cx={4} cy={y} r={1} fill={stroke} stroke="none" />)}
      {(name === 'clock' || name === 'select') && <Circle cx={12} cy={12} r={9} />}
      {name === 'search' && <Circle cx={11} cy={11} r={7} />}
      {name === 'today' && <Circle cx={12} cy={12} r={4} />}
      {name === 'image' && <Rect x={3} y={5} width={18} height={14} rx={2} />}
      {name === 'image' && <Circle cx={9} cy={10} r={1.6} />}
      {name === 'task' && <Rect x={4} y={4} width={16} height={16} rx={4} />}
      {name === 'settings' && <Circle cx={18} cy={17} r={3} />}
      {name === 'more' &&
        [5, 12, 19].map((y) => (
          <Circle key={y} cx={12} cy={y} r={1.7} fill={stroke} stroke="none" />
        ))}
      {LINES[name].map((d) => (
        <Path key={d} d={d} />
      ))}
    </Svg>
  );
}
