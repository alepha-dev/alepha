// The Vite code paths stay in the tree, unreachable: only their types are stubbed.
declare module "vite" {
  export type PluginOption = any;
  export type Plugin = any;
  export type UserConfig = any;
  export type Logger = any;
  export type ViteDevServer = any;
  const vite: any;
  export default vite;
}
declare module "vite-bundle-analyzer";
declare module "rolldown";
