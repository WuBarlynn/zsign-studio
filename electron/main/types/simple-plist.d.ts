declare module 'simple-plist' {
  export function parse(xml: string): unknown
  export function readFileSync(filePath: string): unknown
  export function writeFileSync(filePath: string, obj: unknown): void
  export function writeBinaryFileSync(filePath: string, obj: unknown): void
  export function stringify(obj: unknown): string
}
