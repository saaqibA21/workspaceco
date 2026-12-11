// Import/export between Common Ground's editable files and real Word / PowerPoint files.
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseDocument } = require('htmlparser2');
const docx = require('docx');
const PptxGenJS = require('pptxgenjs');
const mammoth = require('mammoth');
const JSZip = require('jszip');

// ---------------------------------------------------------------- Word export
function styleAlign(node) {
  const m = /text-align:\s*(left|right|center|justify)/i.exec(node.attribs?.style || '');
  if (!m) return undefined;
  return { left: docx.AlignmentType.LEFT, right: docx.AlignmentType.RIGHT, center: docx.AlignmentType.CENTER, justify: docx.AlignmentType.JUSTIFIED }[m[1].toLowerCase()];
}

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

/** Turn inline HTML (text, b, i, u, a, br...) into docx runs. */
function inlineRuns(nodes, fmt = {}) {
  const runs = [];
  for (const node of nodes || []) {
    if (node.type === 'text') {
      const text = decodeEntities(node.data);
      if (text) runs.push(new docx.TextRun({ text, ...fmt }));
      continue;
    }
    if (node.type !== 'tag') continue;
    const name = node.name;
    if (name === 'br') {
      runs.push(new docx.TextRun({ text: '', break: 1 }));
      continue;
    }
    if (name === 'img') {
      runs.push(new docx.TextRun({ text: `[Image${node.attribs?.alt ? `: ${node.attribs.alt}` : ''}]`, italics: true, ...fmt }));
      continue;
    }
    const next = { ...fmt };
    if (name === 'strong' || name === 'b') next.bold = true;
    if (name === 'em' || name === 'i') next.italics = true;
    if (name === 'u') next.underline = {};
    if (name === 's' || name === 'strike') next.strike = true;
    if (name === 'sub') next.subScript = true;
    if (name === 'sup') next.superScript = true;
    if (name === 'code') next.font = 'Consolas';
    if (name === 'mark') next.highlight = 'yellow';
    if (name === 'a' && node.attribs?.href) {
      runs.push(new docx.ExternalHyperlink({ link: node.attribs.href, children: inlineRuns(node.children, { ...next, style: 'Hyperlink' }) }));
      continue;
    }
    runs.push(...inlineRuns(node.children, next));
  }
  return runs;
}

function blocksFrom(nodes, ctx = { listLevel: 0 }) {
  const out = [];
  const headingMap = { h1: docx.HeadingLevel.HEADING_1, h2: docx.HeadingLevel.HEADING_2, h3: docx.HeadingLevel.HEADING_3, h4: docx.HeadingLevel.HEADING_4 };
  let pendingInline = [];
  const flushInline = () => {
    if (pendingInline.length) {
      out.push(new docx.Paragraph({ children: inlineRuns(pendingInline) }));
      pendingInline = [];
    }
  };
  for (const node of nodes || []) {
    if (node.type === 'text' || (node.type === 'tag' && ['strong', 'b', 'em', 'i', 'u', 's', 'a', 'span', 'br', 'code', 'mark', 'img', 'sub', 'sup'].includes(node.name))) {
      if (node.type === 'text' && !node.data.trim() && !pendingInline.length) continue;
      pendingInline.push(node);
      continue;
    }
    if (node.type !== 'tag') continue;
    flushInline();
    const name = node.name;
    if (headingMap[name]) {
      out.push(new docx.Paragraph({ heading: headingMap[name], alignment: styleAlign(node), children: inlineRuns(node.children) }));
    } else if (name === 'p' || name === 'div' || name === 'pre') {
      const hasBlocks = node.children?.some((c) => c.type === 'tag' && ['p', 'div', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'blockquote'].includes(c.name));
      if (hasBlocks) out.push(...blocksFrom(node.children, ctx));
      else out.push(new docx.Paragraph({ alignment: styleAlign(node), children: inlineRuns(node.children, name === 'pre' ? { font: 'Consolas' } : {}) }));
    } else if (name === 'blockquote') {
      out.push(new docx.Paragraph({ indent: { left: 720 }, children: inlineRuns(node.children, { italics: true }) }));
    } else if (name === 'ul' || name === 'ol') {
      for (const li of node.children || []) {
        if (li.type !== 'tag' || li.name !== 'li') continue;
        const inline = li.children.filter((c) => !(c.type === 'tag' && (c.name === 'ul' || c.name === 'ol')));
        const nested = li.children.filter((c) => c.type === 'tag' && (c.name === 'ul' || c.name === 'ol'));
        out.push(
          new docx.Paragraph({
            children: inlineRuns(inline),
            ...(name === 'ol'
              ? { numbering: { reference: 'cg-numbers', level: Math.min(ctx.listLevel, 8) } }
              : { bullet: { level: Math.min(ctx.listLevel, 8) } }),
          })
        );
        if (nested.length) out.push(...blocksFrom(nested, { listLevel: ctx.listLevel + 1 }));
      }
    } else if (name === 'hr') {
      out.push(new docx.Paragraph({ border: { bottom: { style: docx.BorderStyle.SINGLE, size: 6, color: '999999', space: 1 } }, children: [] }));
    } else if (name === 'table') {
      const rows = [];
      const collectRows = (n) => {
        for (const c of n.children || []) {
          if (c.type !== 'tag') continue;
          if (c.name === 'tr') rows.push(c);
          else if (['thead', 'tbody', 'tfoot'].includes(c.name)) collectRows(c);
        }
      };
      collectRows(node);
      if (rows.length) {
        out.push(
          new docx.Table({
            width: { size: 100, type: docx.WidthType.PERCENTAGE },
            rows: rows.map(
              (tr) =>
                new docx.TableRow({
                  children: (tr.children || [])
                    .filter((c) => c.type === 'tag' && (c.name === 'td' || c.name === 'th'))
                    .map((cell) => new docx.TableCell({ children: [new docx.Paragraph({ children: inlineRuns(cell.children, cell.name === 'th' ? { bold: true } : {}) })] })),
                })
            ),
          })
        );
      }
    } else {
      out.push(...blocksFrom(node.children, ctx));
    }
  }
  flushInline();
  return out;
}

async function docToDocx(file) {
  const dom = parseDocument(file.html || '');
  const children = blocksFrom(dom.children);
  const document = new docx.Document({
    creator: 'Common Ground',
    title: file.title,
    numbering: {
      config: [
        {
          reference: 'cg-numbers',
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: docx.LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: docx.AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children: children.length ? children : [new docx.Paragraph('')] }],
  });
  return docx.Packer.toBuffer(document);
}

// ---------------------------------------------------------------- Word import
async function docxToHtml(buffer) {
  const result = await mammoth.convertToHtml(
    { buffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        const b64 = await image.read('base64');
        // Keep small pictures inline; big ones would bloat the shared document
        if (b64.length > 200 * 1024) return { src: '', alt: 'Image too large to import' };
        return { src: `data:${image.contentType};base64,${b64}` };
      }),
    }
  );
  return result.value;
}

// ---------------------------------------------------------------- Image sizes (PNG/JPEG/GIF only)
function imageSize(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), type: 'png' };
  if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'GIF') return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8), type: 'gif' };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7), type: 'jpeg' };
      }
      i += 2 + len;
    }
  }
  return null;
}

function hexNoHash(hex, fallback) {
  return /^#[0-9a-fA-F]{6}$/.test(String(hex || '')) ? hex.slice(1) : fallback;
}

// ---------------------------------------------------------------- PowerPoint export
async function deckToPptx(file, uploadsDir) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9'; // 10 x 5.625 in
  pptx.title = file.title;
  pptx.company = 'Common Ground';
  for (const s of file.slides || []) {
    const slide = pptx.addSlide();
    slide.background = { color: hexNoHash(s.bg, 'FFFFFF') };
    const color = hexNoHash(s.color, '1F2937');
    const accent = hexNoHash(s.accent, 'F39C12');
    const bullets = (text) =>
      String(text || '')
        .split('\n')
        .filter((l) => l.trim())
        .map((line) => ({ text: line.replace(/^[-*•]\s*/, ''), options: { bullet: true, breakLine: true } }));

    let image = null;
    if (s.imageUrl && s.imageUrl.startsWith('/uploads/') && uploadsDir) {
      try {
        const data = await fsp.readFile(path.join(uploadsDir, path.basename(s.imageUrl)));
        const size = imageSize(data);
        if (size) image = { data: `image/${size.type};base64,${data.toString('base64')}`, ...size };
      } catch {}
    }
    const placeImage = (x, y, w, h) => {
      if (!image) return;
      const scale = Math.min(w / image.w, h / image.h);
      const iw = image.w * scale;
      const ih = image.h * scale;
      slide.addImage({ data: image.data, x: x + (w - iw) / 2, y: y + (h - ih) / 2, w: iw, h: ih });
    };

    if (s.layout === 'title') {
      slide.addShape(pptx.ShapeType.rect, { x: 0.6, y: 3.05, w: 1.2, h: 0.08, fill: { color: accent }, line: { color: accent } });
      slide.addText(s.title || '', { x: 0.6, y: 1.4, w: 8.8, h: 1.5, fontSize: 40, bold: true, color, valign: 'bottom' });
      slide.addText(s.body || '', { x: 0.6, y: 3.25, w: 8.8, h: 1.2, fontSize: 20, color, valign: 'top' });
      placeImage(7.2, 0.3, 2.5, 1.2);
    } else if (s.layout === 'quote') {
      slide.addText(`“${s.body || s.title || ''}”`, { x: 1, y: 1, w: 8, h: 2.8, fontSize: 30, italic: true, color, align: 'center', valign: 'middle' });
      if (s.title && s.body) slide.addText(`— ${s.title}`, { x: 1, y: 3.9, w: 8, h: 0.6, fontSize: 18, color: accent, align: 'center' });
    } else {
      slide.addText(s.title || '', { x: 0.5, y: 0.3, w: 9, h: 0.9, fontSize: 28, bold: true, color });
      slide.addShape(pptx.ShapeType.rect, { x: 0.5, y: 1.15, w: 0.9, h: 0.06, fill: { color: accent }, line: { color: accent } });
      if (s.layout === 'two') {
        slide.addText(bullets(s.body), { x: 0.5, y: 1.4, w: 4.3, h: 3.8, fontSize: 18, color, valign: 'top' });
        slide.addText(bullets(s.body2), { x: 5.2, y: 1.4, w: 4.3, h: 3.8, fontSize: 18, color, valign: 'top' });
      } else if (s.layout === 'image') {
        slide.addText(bullets(s.body), { x: 0.5, y: 1.4, w: 4.2, h: 3.8, fontSize: 18, color, valign: 'top' });
        placeImage(5, 1.4, 4.5, 3.8);
      } else {
        slide.addText(bullets(s.body), { x: 0.5, y: 1.4, w: image ? 5.6 : 9, h: 3.8, fontSize: 20, color, valign: 'top' });
        placeImage(6.4, 1.4, 3.1, 3.8);
      }
    }
    if (s.notes) slide.addNotes(s.notes);
  }
  return pptx.write({ outputType: 'nodebuffer' });
}

// ---------------------------------------------------------------- PowerPoint import
function xmlText(fragment) {
  const paragraphs = [];
  const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
  let m;
  while ((m = pRe.exec(fragment))) {
    const text = Array.from(m[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g), (t) => decodeEntities(t[1])).join('');
    if (text.trim()) paragraphs.push(text);
  }
  return paragraphs;
}

async function pptxToSlides(buffer, uploadsDir) {
  const zip = await JSZip.loadAsync(buffer);
  const slideFiles = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]))
    .slice(0, 120);
  const slides = [];
  for (const name of slideFiles) {
    const xml = await zip.file(name).async('string');
    let title = '';
    const bodyLines = [];
    for (const sp of xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) || []) {
      const lines = xmlText(sp);
      if (!lines.length) continue;
      const isTitle = /<p:ph[^>]*type="(title|ctrTitle)"/.test(sp);
      if (isTitle && !title) title = lines.join(' ');
      else bodyLines.push(...lines);
    }
    // Notes and first picture, via the slide's relationships file
    let notes = '';
    let imageUrl = '';
    const relsName = name.replace('slides/', 'slides/_rels/') + '.rels';
    const rels = zip.file(relsName) ? await zip.file(relsName).async('string') : '';
    const notesTarget = /Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/.exec(rels);
    if (notesTarget && zip.file(`ppt/notesSlides/${notesTarget[1]}`)) {
      const nx = await zip.file(`ppt/notesSlides/${notesTarget[1]}`).async('string');
      notes = (nx.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) || [])
        .filter((sp) => /<p:ph[^>]*type="body"/.test(sp))
        .flatMap(xmlText)
        .join('\n');
    }
    const picRel = /<a:blip r:embed="([^"]+)"/.exec(xml);
    if (picRel && uploadsDir) {
      const target = new RegExp(`Id="${picRel[1]}"[^>]*Target="\\.\\./media/([^"]+)"`).exec(rels) || new RegExp(`Target="\\.\\./media/([^"]+)"[^>]*Id="${picRel[1]}"`).exec(rels);
      const media = target && zip.file(`ppt/media/${target[1]}`);
      if (media) {
        const data = await media.async('nodebuffer');
        const size = imageSize(data);
        if (size && data.length < 8 * 1024 * 1024) {
          const stored = `${crypto.randomUUID().slice(0, 12)}_slide.${size.type === 'jpeg' ? 'jpg' : size.type}`;
          await fsp.mkdir(uploadsDir, { recursive: true });
          await fsp.writeFile(path.join(uploadsDir, stored), data);
          imageUrl = `/uploads/${stored}`;
        }
      }
    }
    slides.push({
      layout: slides.length === 0 && bodyLines.length <= 2 ? 'title' : imageUrl ? 'image' : 'content',
      title: title || (bodyLines.shift() || ''),
      body: bodyLines.join('\n'),
      notes,
      imageUrl,
      bg: slides.length === 0 ? '#1f2937' : '#ffffff',
      color: slides.length === 0 ? '#ffffff' : '#1f2937',
    });
  }
  return slides;
}

module.exports = { docToDocx, docxToHtml, deckToPptx, pptxToSlides, imageSize };
