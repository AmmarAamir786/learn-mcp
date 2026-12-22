// Lets TypeScript accept "import text from './file.md?raw'", which Vite turns into the file's text.
declare module "*?raw" {
  const text: string;
  export default text;
}
