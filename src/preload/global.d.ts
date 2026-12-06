import type { BriefApi } from './index';

declare global {
  interface Window {
    brief: BriefApi;
  }
}

export {};
