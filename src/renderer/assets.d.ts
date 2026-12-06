declare module "*.css";
/** Text files bundled into the build (Vite's `?raw` imports). */
declare module "*.md?raw" {
  const text: string;
  export default text;
}
declare module "*.svg?url" {
  const url: string;
  export default url;
}
