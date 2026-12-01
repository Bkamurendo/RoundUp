import type { ApiClient } from './api-client';

/** The web build (used for tests and demos) has no push notifications. */
export async function setUpPush(_api: ApiClient): Promise<void> {}
export async function tearDownPush(_api: ApiClient): Promise<void> {}
