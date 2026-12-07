/** Text files bundled into the build (Vite's `?raw` imports). */
declare module "*.md?raw" {
  const text: string;
  export default text;
}
declare module "*.mjs?raw" {
  const text: string;
  export default text;
}
