import qrcode from 'qrcode-generator';
export function qrSvg(text: string, cell = 4): string {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  return qr.createSvgTag({ cellSize: cell, margin: 4, scalable: true });
}
