/**
 * A pairing code as a QR module matrix (add-whatsapp-source). Built in main so
 * the raw pairing payload never crosses IPC: the window draws inert booleans.
 */
import qrcode from 'qrcode-generator';

export function qrModules(code: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(code, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, row) => Array.from({ length: n }, (_, col) => qr.isDark(row, col)));
}
