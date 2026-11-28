import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  /** What failed, for the console (and RUM, FE-07, #96). */
  name: string;
  /** Rendered instead of the children after a render error. */
  fallback: ReactNode;
  children: ReactNode;
}
interface State {
  failed: boolean;
}

/**
 * Error boundary of the shell. Used around each remote (MF-06; mounted with `key={name}` so the failure of one remote
 * does not stick to the next, prototype finding 5), around lazily loaded shell parts (account menu) and once around
 * the whole app, so no failure can leave a blank page. Reporting to RUM (FE-07) comes with #96.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`${this.props.name} failed`, error, info.componentStack);
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
