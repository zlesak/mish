// Prototype-only instrumentation: lets the Playwright check compare module identities across apps.
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as Router from 'react-router';
import * as Ui from '@mish/ui';

declare global {
  interface Window {
    __mishProbe?: Array<Record<string, unknown>>;
  }
}
export function probe(app: string, extra: Record<string, unknown>) {
  (window.__mishProbe ??= []).push({ app, React, ReactDOM, Router, Ui, ...extra });
}
