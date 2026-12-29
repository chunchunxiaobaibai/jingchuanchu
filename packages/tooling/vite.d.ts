import type { Plugin } from 'vite';
export interface JingchuanchuViteOptions {
  readonly root?: string;
}
export declare const ENGINE_RUNTIME_PACKAGES: readonly string[];
export declare function jingchuanchu(options?: JingchuanchuViteOptions): Plugin;
export default jingchuanchu;
