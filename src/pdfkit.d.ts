declare module 'pdfkit' {
  export default class PDFDocument {
    constructor();
    on(event: 'data', listener: (chunk: Buffer) => void): this;
    on(event: 'end', listener: () => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    text(text: string): this;
    addPage(): this;
    end(): this;
  }
}
