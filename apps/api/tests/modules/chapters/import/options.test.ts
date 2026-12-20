import { describe, expect, it } from 'vitest';
import { importOptionsSchema } from '../../../../src/modules/chapters/import/options';

// DEVCR-M2-11 R2-NIT-1: a conversion deadline that is not below the job timeout would bring back the 10 long retries.
describe('importOptionsSchema: conversion deadline below the job timeout', () => {
  it('the defaults are valid', () => {
    expect(importOptionsSchema.safeParse({}).success).toBe(true);
  });
  it('a deadline equal to the job timeout is refused', () => {
    expect(importOptionsSchema.safeParse({ MOODLE_IMPORT_CONVERT_MS: '300000' }).success).toBe(false);
  });
  it('a deadline over the job timeout is refused', () => {
    expect(
      importOptionsSchema.safeParse({ MOODLE_IMPORT_CONVERT_MS: '600000', MOODLE_IMPORT_TIMEOUT_MS: '300000' }).success,
    ).toBe(false);
  });
});
