import { Buffer } from 'node:buffer'

/** The part of mammoth `extractDocx` uses: its Node build or its browser build. */
export type DocxTextReader = {
  readonly extractRawText: (input: {
    readonly buffer: Buffer
    readonly arrayBuffer: ArrayBuffer
  }) => Promise<{ readonly value: string }>
}

/**
 * The raw text of a DOCX archive's bytes. Both inputs are passed: mammoth's Node unzip reads
 * `buffer`, its browser unzip (which hosts resolving packages' browser files, such as Cloudflare
 * Workers under Vite, get) only `arrayBuffer`.
 */
export const docxRawText = (mammoth: DocxTextReader, bytes: Uint8Array) => {
  const arrayBuffer = new Uint8Array(bytes).buffer

  return mammoth.extractRawText({ buffer: Buffer.from(arrayBuffer), arrayBuffer })
}
