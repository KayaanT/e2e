type ImageModule = typeof import('@swc/anyfiles-image');
let imageModule: Promise<ImageModule> | undefined;
function loadImage(): Promise<ImageModule> {
  return (imageModule ??= import('@swc/anyfiles-image'));
}
export interface Rgba {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}
export async function decodeRgba(bytes: Uint8Array): Promise<Rgba> {
  const { decode } = await loadImage();
  const { width, height, data } = await decode(bytes, { formats: ['png'], orientation: 'ignore' });
  return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}
export async function encodeRgba(image: Rgba): Promise<Uint8Array> {
  const { encode } = await loadImage();
  const png = await encode(image, { format: 'png', filter: 'adaptive' });
  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
}
