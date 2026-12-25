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
  trash: ['M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.9 1.9 0 0 0 3.4 0'],
  pin: ['M12 17v5M9 10.8V4h6v6.8l3 3.2v2H6v-2Z'],
  text: ['M4 6h16M4 12h16M4 18h10'],
  flag: ['M5 21V4M5 4h11l-2 4 2 4H5'],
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
  settings: ['M4 7h10M18 7h2M4 17h2M10 17h10'],
  image: ['m21 16-5-5-8 8'],
  task: [],
  more: [],
} as const;

export type IconName = keyof typeof LINES;

export function Icon(props: {
  readonly name: IconName;
  readonly size?: number;
  readonly color?: string;
  readonly weight?: number;
}): ReactElement {
  const { name, size = 20, color: stroke = color.textIcon, weight = 1.9 } = props;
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
      {name === 'search' && <Circle cx={11} cy={11} r={7} />}
      {name === 'today' && <Circle cx={12} cy={12} r={4} />}
      {name === 'image' && <Rect x={3} y={5} width={18} height={14} rx={2} />}
      {name === 'image' && <Circle cx={9} cy={10} r={1.6} />}
      {name === 'task' && <Rect x={4} y={4} width={16} height={16} rx={4} />}
      {name === 'settings' && <Circle cx={16} cy={7} r={2} />}
      {name === 'settings' && <Circle cx={8} cy={17} r={2} />}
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
