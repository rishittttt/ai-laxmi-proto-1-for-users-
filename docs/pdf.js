// Bill PDF in the browser (same layout as the server version).
// Needs window.PDFDocument from vendor/pdfkit.standalone.js.
(function () {
  const DEV_RE = /[\u0900-\u097F]/; // Devanagari (Hindi) letters
  // Split text into Hindi and non-Hindi runs, so one line can mix fonts without boxes.
  const RUN_RE = /[\u0900-\u097F]+(?:\s+[\u0900-\u097F]+)*|[^\u0900-\u097F]+/g;
  const runs = (text) => String(text == null ? '' : text).match(RUN_RE) || [];
  const fontName = (run, bold) => (DEV_RE.test(run) ? (bold ? 'devB' : 'dev') : bold ? 'Helvetica-Bold' : 'Helvetica');

  function widthOf(doc, text, size, bold) {
    let w = 0;
    for (const r of runs(text)) {
      doc.font(fontName(r, bold)).fontSize(size);
      w += doc.widthOfString(r);
    }
    return w;
  }

  // Draw one line of text; picks font per run. Can right-align or trim to maxWidth.
  function drawMixed(doc, text, x, y, { size = 9, bold = false, color = '#0f172a', maxWidth = 0, align = 'left' } = {}) {
    let line = String(text == null ? '' : text);
    if (maxWidth && widthOf(doc, line, size, bold) > maxWidth) {
      let lo = 0, hi = line.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (widthOf(doc, line.slice(0, mid).trimEnd() + '…', size, bold) <= maxWidth) lo = mid;
        else hi = mid - 1;
      }
      line = (line.slice(0, lo).trimEnd() + '…').trim();
    }
    const w = widthOf(doc, line, size, bold);
    let cx = maxWidth && align === 'right' ? x + maxWidth - w : maxWidth && align === 'center' ? x + (maxWidth - w) / 2 : x;
    for (const r of runs(line)) {
      doc.font(fontName(r, bold)).fontSize(size).fillColor(color);
      doc.text(r, cx, y, { lineBreak: false });
      cx += doc.widthOfString(r);
    }
    return w;
  }

  // Draw text that can wrap over several lines. Returns the next y.
  function drawWrapped(doc, text, x, y, { size = 9, bold = false, color = '#0f172a', width = 200, lineGap = 1 } = {}) {
    const words = String(text == null ? '' : text).split(/\s+/).filter(Boolean);
    let line = '';
    let yy = y;
    const step = size * 1.2 + lineGap;
    const flush = () => {
      if (!line) return;
      drawMixed(doc, line, x, yy, { size, bold, color });
      yy += step;
      line = '';
    };
    for (const w of words) {
      const cand = line ? line + ' ' + w : w;
      if (line && widthOf(doc, cand, size, bold) > width) {
        flush();
        line = w;
      } else line = cand;
    }
    flush();
    return yy;
  }

  const inr = (n) =>
    'Rs. ' +
    Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function two(n) {
    if (n < 20) return ONES[n];
    return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
  }

  // Indian numbering: crore, lakh, thousand, hundred.
  function words(num) {
    let n = Math.floor(Math.abs(Number(num) || 0));
    if (!n) return 'Zero Rupees Only';
    const parts = [];
    const crore = Math.floor(n / 10000000);
    n %= 10000000;
    const lakh = Math.floor(n / 100000);
    n %= 100000;
    const thousand = Math.floor(n / 1000);
    n %= 1000;
    const hundred = Math.floor(n / 100);
    const rest = n % 100;
    if (crore) parts.push(words(crore).replace(' Rupees Only', '') + ' Crore');
    if (lakh) parts.push(two(lakh) + ' Lakh');
    if (thousand) parts.push(two(thousand) + ' Thousand');
    if (hundred) parts.push(ONES[hundred] + ' Hundred');
    if (rest) parts.push(two(rest));
    return parts.join(' ') + ' Rupees Only';
  }

  const pad = (n, len) => String(n).padStart(len, '0');

  let fonts = null;
  async function loadFonts() {
    if (fonts) return fonts;
    const get = (u) => fetch(u).then((r) => {
      if (!r.ok) throw new Error('Font file nahi mili');
      return r.arrayBuffer();
    });
    const [r, b] = await Promise.all([
      get('fonts/NotoSansDevanagari-Regular.ttf'),
      get('fonts/NotoSansDevanagari-Bold.ttf'),
    ]);
    fonts = { reg: new Uint8Array(r), bold: new Uint8Array(b) };
    return fonts;
  }

  /**
   * Build a printable shop bill as a PDF Blob.
   * @returns {Promise<Blob>}
   */
  async function buildBillPdf(bill) {
    const f = await loadFonts();
    return new Promise((resolve, reject) => {
      const shop = bill.shop || {};
      const isGst = bill.bill_type !== 'kaccha';
      const gross = bill.items.reduce((t, i) => t + Number(i.total), 0);
      const disc = Number(bill.discount) || 0;
      const total = Number(bill.total);
      const gstPart = isGst ? total - total / 1.05 : 0;
      const created = new Date(bill.created_at || Date.now());

      const doc = new window.PDFDocument({ size: 'A4', margin: 40 });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(new Blob(chunks, { type: 'application/pdf' })));
      doc.on('error', reject);

      doc.registerFont('dev', f.reg);
      doc.registerFont('devB', f.bold);
      // Hindi text needs the Devanagari font. Plain text uses the built-in font.
      const useFont = (txt, bold = false) => {
        if (DEV_RE.test(String(txt == null ? '' : txt))) doc.font(bold ? 'devB' : 'dev');
        else doc.font(bold ? 'Helvetica-Bold' : 'Helvetica');
      };

      const L = 40;
      const R = 555;
      const width = R - L;
      const green = '#065f46';
      const grey = '#64748b';

      // ---- header bar ----
      doc.rect(L, 40, width, 70).fill(green);
      drawMixed(doc, shop.name || 'Meri Dukaan', L + 12, 52, { size: 18, bold: true, color: '#ffffff', maxWidth: width - 190 });

      const headLines = [];
      const addr = [shop.plot, shop.address, shop.city, shop.pincode].filter(Boolean).join(', ');
      if (addr) headLines.push(addr);
      const contacts = [];
      if (shop.phone) contacts.push('Mob: +91 ' + shop.phone + (shop.phone_verified ? ' (verified)' : ''));
      if (shop.alt_phone) contacts.push('Alt: +91 ' + shop.alt_phone);
      if (contacts.length) headLines.push(contacts.join('  |  '));
      if (shop.email) headLines.push(shop.email);
      if (shop.upi) headLines.push('UPI: ' + shop.upi);
      headLines.forEach((ln, i) => drawMixed(doc, ln, L + 12, 74 + i * 10.2, { size: 8, color: '#d1fae5', maxWidth: width - 200 }));

      doc.font('Helvetica-Bold').fontSize(12).fillColor('#ffffff').text(isGst ? 'TAX INVOICE' : 'PARCHA', R - 160, 52, { width: 148, align: 'right' });
      doc.fontSize(9).fillColor('#d1fae5');
      doc.text('Bill No: ' + pad(bill.id, 4), R - 160, 72, { width: 148, align: 'right' });
      doc.text('Date: ' + created.toLocaleDateString('en-IN'), R - 160, 85, { width: 148, align: 'right' });
      doc.text('Time: ' + created.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }), R - 160, 98, { width: 148, align: 'right' });

      // ---- GST / owner line ----
      let y = 120;
      doc.fillColor(grey).font('Helvetica').fontSize(8);
      if (shop.gst) doc.text('GSTIN: ' + shop.gst, L, y);
      else if (isGst) doc.text('GSTIN: not given', L, y);
      if (shop.owner) {
        drawMixed(doc, 'Proprietor: ' + shop.owner, L + 220, y, { size: 8, color: grey, maxWidth: width - 220 });
      }
      y += 14;

      // ---- customer box ----
      doc.rect(L, y, width, 46).fillAndStroke('#f1f5f9', '#e2e8f0');
      doc.fillColor(grey).font('Helvetica-Bold').fontSize(7).text('BILL TO', L + 10, y + 7);
      drawMixed(doc, bill.customer_name || 'Cash grahak', L + 10, y + 19, { size: 11, bold: true, color: '#0f172a', maxWidth: 250 });
      doc.font('Helvetica').fillColor(grey).fontSize(8);
      const custPh = bill.customer && bill.customer.phone ? '+91 ' + bill.customer.phone : '';
      if (custPh) doc.text('Mobile: ' + custPh, L + 10, y + 34);
      doc.font('Helvetica-Bold').fontSize(8).fillColor(grey).text('PAYMENT', R - 150, y + 7, { width: 140, align: 'right' });
      doc.fontSize(10).fillColor('#0f172a').text(bill.mode === 'udhar' ? 'UDHAR (credit)' : 'CASH', R - 150, y + 19, { width: 140, align: 'right' });
      if (bill.mode === 'udhar' && bill.customer && Number(bill.customer.balance) > 0) {
        doc.font('Helvetica').fontSize(8).fillColor(grey).text('Udhar baaki: ' + inr(bill.customer.balance), R - 150, y + 33, { width: 140, align: 'right' });
      }
      y += 60;

      // ---- items table ----
      const cols = [L, L + 28, L + 268, L + 330, L + 400];
      const colW = [28, 240, 62, 70, R - (L + 400)];
      const head = ['#', 'Item', 'Qty', 'Rate', 'Amount'];
      doc.rect(L, y, width, 20).fill(green);
      doc.font('Helvetica-Bold').fillColor('#ffffff').fontSize(8.5);
      head.forEach((h, i) => doc.text(h, cols[i] + 4, y + 6, { width: colW[i] - 6, align: i >= 2 ? 'right' : 'left' }));
      y += 20;

      bill.items.forEach((it, idx) => {
        if (y > 700) {
          doc.addPage();
          y = 60;
        }
        const h = 18;
        if (idx % 2 === 1) doc.rect(L, y, width, h).fill('#f8fafc');
        doc.fillColor('#0f172a');
        doc.font('Helvetica').fontSize(9).text(String(idx + 1), cols[0] + 4, y + 5, { width: colW[0] - 6 });
        drawMixed(doc, String(it.name), cols[1] + 4, y + 5, { size: 9, color: '#0f172a', maxWidth: colW[1] - 8 });
        const qtyTxt = `${Number(it.qty)} ${it.unit || ''}`.trim();
        drawMixed(doc, qtyTxt, cols[2] + 4, y + 5, { size: 9, color: '#0f172a', maxWidth: colW[2] - 6, align: 'right' });
        doc.font('Helvetica').fontSize(9);
        doc.text(inr(it.rate), cols[3] + 4, y + 5, { width: colW[3] - 6, align: 'right' });
        doc.text(inr(it.total), cols[4] + 4, y + 5, { width: colW[4] - 6, align: 'right' });
        doc.moveTo(L, y + h).lineTo(R, y + h).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
        y += h;
      });

      // ---- totals ----
      y += 10;
      if (y > 640) {
        doc.addPage();
        y = 60;
      }
      const tX = R - 240;
      const row = (label, value, bold = false, color = '#0f172a') => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 9).fillColor(color);
        doc.text(label, tX, y, { width: 130 });
        doc.text(value, tX + 130, y, { width: 110, align: 'right' });
        y += bold ? 17 : 14;
      };
      row('Sub Total', inr(gross));
      if (disc > 0) row('Discount', '- ' + inr(disc), false, '#b91c1c');
      if (isGst) {
        row('Taxable Value', inr(total - gstPart));
        row('CGST 2.5%', inr(gstPart / 2));
        row('SGST 2.5%', inr(gstPart / 2));
      }
      doc.moveTo(tX, y + 1).lineTo(R, y + 1).strokeColor('#94a3b8').lineWidth(0.8).stroke();
      y += 5;
      doc.rect(tX, y, R - tX, 26).fill(green);
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(11);
      doc.text('GRAND TOTAL', tX + 8, y + 8, { width: 122 });
      doc.text(inr(total), tX + 130, y + 8, { width: 102, align: 'right' });
      y += 38;

      // ---- amount in words ----
      doc.fillColor(grey).font('Helvetica-Bold').fontSize(7.5).text('AMOUNT IN WORDS', L, y);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(9).text(words(total), L, y + 10, { width: width });
      y += 32;

      if (isGst) {
        doc.fillColor(grey).font('Helvetica-Oblique').fontSize(7.5).text('GST 5% (CGST 2.5% + SGST 2.5%) is included in the total above.', L, y, { width: width });
        y += 16;
      }
      if (bill.note) {
        const ny = drawWrapped(doc, 'Note: ' + bill.note, L, y, { size: 8, color: '#0f172a', width: width });
        y = Math.max(y + 16, ny);
      }

      // ---- footer ----
      const footY = 760;
      doc.moveTo(L, footY - 10).lineTo(R, footY - 10).strokeColor('#e2e8f0').lineWidth(0.8).stroke();
      const terms = shop.terms || 'Goods once sold will not be taken back. Please keep this bill for your record.';
      drawWrapped(doc, terms, L, footY, { size: 7.5, color: grey, width: width - 150 });
      doc.font('Helvetica-Bold').fillColor(green).fontSize(9).text('Thank you! Visit again.', L, footY + 24, { width: width - 150 });
      doc.font('Helvetica').fillColor(grey).fontSize(8).text('Bill made with AI Laxmi', R - 140, footY + 26, { width: 130, align: 'right' });

      doc.end();
    });
  }

  window.LaxmiPdf = { buildBillPdf, words };
})();
