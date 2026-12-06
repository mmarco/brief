/** Streaming transfer decoding. Carries at most one incomplete encoding quantum. */
import { Transform, type TransformCallback } from 'node:stream';
export class MailTransferDecoder extends Transform {
  private pending = '';
  private padded = false;
  constructor(private readonly encoding: string) {
    super();
    if (!['binary', '7bit', '8bit', 'base64', 'quoted-printable', ''].includes(encoding))
      throw new Error('mail-unsupported-transfer-encoding');
  }
  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    try {
      if (this.encoding === 'base64') {
        const text = chunk.toString('latin1').replace(/[\r\n\t ]/g, '');
        if (!/^[A-Za-z0-9+/=]*$/.test(text) || (this.padded && text.length)) throw new Error('mail-invalid-base64');
        this.pending += text;
        const n = this.pending.length - (this.pending.length % 4);
        const whole = this.pending.slice(0, n);
        this.pending = this.pending.slice(n);
        if (whole.includes('=')) {
          if (!/^[A-Za-z0-9+/]*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/.test(whole) || this.pending.length)
            throw new Error('mail-invalid-base64');
          this.padded = true;
        }
        if (whole) this.push(Buffer.from(whole, 'base64'));
      } else if (this.encoding === 'quoted-printable') {
        const text = this.pending + chunk.toString('latin1');
        this.pending = '';
        let output = '';
        for (let i = 0; i < text.length; i++) {
          if (text[i] !== '=') {
            output += text[i];
            continue;
          }
          if (i + 2 >= text.length) {
            this.pending = text.slice(i);
            break;
          }
          const pair = text.slice(i + 1, i + 3);
          if (pair === '\r\n') {
            i += 2;
            continue;
          }
          if (text[i + 1] === '\n') {
            i++;
            continue;
          }
          if (!/^[0-9a-f]{2}$/i.test(pair)) throw new Error('mail-invalid-quoted-printable');
          output += String.fromCharCode(parseInt(pair, 16));
          i += 2;
        }
        this.push(Buffer.from(output, 'latin1'));
      } else this.push(chunk);
      callback();
    } catch (e) {
      callback(e as Error);
    }
  }
  override _flush(callback: TransformCallback): void {
    if (this.pending === '=\n' && this.encoding === 'quoted-printable') this.pending = '';
    callback(this.pending ? new Error('mail-incomplete-transfer-encoding') : null);
  }
}
