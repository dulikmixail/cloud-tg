// Next.js injects a Buffer polyfill that lacks base64url. Use fuman's browser encoder.
export default function useBrowserBase64(source) {
  return `const Buffer = undefined;
${source}`;
}
