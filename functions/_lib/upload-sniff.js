// Identify an uploaded image by its leading bytes (file signature), never by the
// declared MIME type or file name. Only PNG, JPEG and WebP are accepted; SVG, GIF
// and everything else return null.
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
const startsWith = (bytes, sig, offset = 0) => (
  bytes.length >= offset + sig.length && sig.every((b, i) => bytes[offset + i] === b)
);
export function sniffImageType(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
  if (startsWith(bytes, PNG)) return { type: 'image/png', ext: 'png' };
  if (startsWith(bytes, JPEG)) return { type: 'image/jpeg', ext: 'jpg' };
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) return { type: 'image/webp', ext: 'webp' };
  return null;
}
