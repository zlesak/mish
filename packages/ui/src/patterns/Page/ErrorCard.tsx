// The looks of a whole-page state (#993): styles, picture and the code of the fault. A chunk of its own, loaded when a
// state is shown (ErrorLayout): no listing carries it for a page almost nobody sees.
import {
  Hourglass,
  KeyRound,
  Lock,
  LogIn,
  Puzzle,
  SearchX,
  ServerCrash,
  ShieldAlert,
  TriangleAlert,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';

export { default as styles } from './ErrorLayout.module.css';
export { faultOf, FaultReference, FaultStrip } from './FaultReference';

/** What a whole-page state is about; it only chooses the icon. */
export type PageStateKind =
  | 'not-found'
  | 'unavailable'
  | 'forbidden'
  | 'sign-in'
  | 'sign-in-down'
  | 'server'
  | 'part'
  | 'offline'
  | 'busy'
  | 'failed';

export const icons: Record<PageStateKind, LucideIcon> = {
  'not-found': SearchX,
  unavailable: Lock,
  forbidden: ShieldAlert,
  'sign-in': LogIn,
  'sign-in-down': KeyRound,
  server: ServerCrash,
  part: Puzzle,
  offline: WifiOff,
  busy: Hourglass,
  failed: TriangleAlert,
};
