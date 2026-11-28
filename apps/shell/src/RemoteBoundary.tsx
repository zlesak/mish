import { Component, type ErrorInfo, type ReactNode } from 'react';
import { messages } from './messages';

interface Props {
  name: string;
  children: ReactNode;
}
interface State {
  failed: boolean;
}

// MF-06: a failing remote (unreachable remoteEntry, render error) must not take the shell down.
// Reporting to RUM (FE-07) comes with #96.
export class RemoteBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`remote ${this.props.name} failed`, error, info.componentStack);
  }

  override render(): ReactNode {
    return this.state.failed ? <p role="alert">{messages.remoteFailed}</p> : this.props.children;
  }
}
