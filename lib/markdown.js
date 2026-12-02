// Küçük, güvenli Markdown çevirici: doğrudan React öğeleri üretir, asla innerHTML kullanmaz.
// Claude'un çıktısı mail içeriğinden türediği için (güvenilmez veri) ham HTML hiç yorumlanmaz;
// HTML etiketleri düz metin olarak görünür. Linkler yalnızca http(s) ise ve sistem tarayıcısında açılır.
// Desteklenenler: başlık (#), madde (-, *, +) ve numaralı liste (iç içe), alıntı (>), kod bloğu (```),
// tablo (| a | b |), yatay çizgi (---), satır içi **kalın**, *italik*, `kod`, ~~üstü çizili~~, [link](url).
const { React } = require('mailspring-exports');
const { shell } = require('electron');

const h = React.createElement;

function openLink(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

// ---------- satır içi ----------
const INLINE = [
  { re: /`([^`\n]+)`/, render: (m, k) => h('code', { key: k }, m[1]) },
  { re: /\*\*([^*\n]+?)\*\*/, render: (m, k, rec) => h('strong', { key: k }, rec(m[1])) },
  { re: /__([^_\n]+?)__/, render: (m, k, rec) => h('strong', { key: k }, rec(m[1])) },
  { re: /~~([^~\n]+?)~~/, render: (m, k, rec) => h('del', { key: k }, rec(m[1])) },
  { re: /\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/, render: (m, k, rec) => link(m[2], rec(m[1]), k) },
  { re: /(?<![\w*])\*([^*\n]+?)\*(?![\w*])/, render: (m, k, rec) => h('em', { key: k }, rec(m[1])) },
  { re: /(?<![\w_])_([^_\n]+?)_(?![\w_])/, render: (m, k, rec) => h('em', { key: k }, rec(m[1])) },
  { re: /\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/, render: (m, k) => link(m[0], m[0], k) },
];

function link(url, children, key) {
  if (!/^https?:\/\//i.test(url)) return h('span', { key }, children);
  return h(
    'a',
    {
      key,
      href: '#',
      title: url,
      onClick: e => {
        e.preventDefault();
        openLink(url);
      },
    },
    children
  );
}

function inline(text, depth = 0) {
  const out = [];
  let rest = text;
  let k = 0;
  const rec = t => (depth > 4 ? t : inline(t, depth + 1));
  while (rest) {
    let best = null;
    for (const rule of INLINE) {
      const m = rule.re.exec(rest);
      if (m && (best === null || m.index < best.m.index)) best = { m, rule };
    }
    if (!best) {
      out.push(rest);
      break;
    }
    if (best.m.index > 0) out.push(rest.slice(0, best.m.index));
    out.push(best.rule.render(best.m, `i${depth}-${k++}`, rec));
    rest = rest.slice(best.m.index + best.m[0].length);
  }
  return out;
}

// ---------- bloklar ----------
const RE_LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RE_HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RE_HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const RE_TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(c => c.trim());
}

function renderList(lines, key) {
  // lines: [{indent, ordered, text}] -> iç içe ul/ol
  const root = { children: [], ordered: lines[0].ordered, indent: lines[0].indent };
  const stack = [root];
  for (const l of lines) {
    while (stack.length > 1 && l.indent < stack[stack.length - 1].indent) stack.pop();
    let top = stack[stack.length - 1];
    if (l.indent > top.indent && top.children.length) {
      const parentItem = top.children[top.children.length - 1];
      const sub = { children: [], ordered: l.ordered, indent: l.indent };
      parentItem.sub = sub;
      stack.push(sub);
      top = sub;
    }
    top.children.push({ text: l.text });
  }
  const build = (node, k) =>
    h(
      node.ordered ? 'ol' : 'ul',
      { key: k },
      node.children.map((it, i) => h('li', { key: i }, inline(it.text), it.sub ? build(it.sub, `${k}-${i}`) : null))
    );
  return build(root, key);
}

function renderMarkdown(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // kod bloğu
    if (/^\s*```/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push(h('pre', { key: key++ }, h('code', null, buf.join('\n'))));
      continue;
    }

    // başlık
    const hm = RE_HEADING.exec(line);
    if (hm) {
      const level = Math.min(6, hm[1].length + 2); // # -> h3, ## -> h4 ...
      blocks.push(h(`h${level}`, { key: key++, className: 'md-heading' }, inline(hm[2])));
      i++;
      continue;
    }

    // yatay çizgi
    if (RE_HR.test(line)) {
      blocks.push(h('hr', { key: key++ }));
      i++;
      continue;
    }

    // tablo
    if (line.includes('|') && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]));
      blocks.push(
        h(
          'div',
          { key: key++, className: 'md-table-wrap' },
          h(
            'table',
            null,
            h('thead', null, h('tr', null, head.map((c, j) => h('th', { key: j }, inline(c))))),
            h('tbody', null, rows.map((r, ri) => h('tr', { key: ri }, head.map((_, j) => h('td', { key: j }, inline(r[j] || ''))))))
          )
        )
      );
      continue;
    }

    // alıntı
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push(h('blockquote', { key: key++ }, renderMarkdown(buf.join('\n'))));
      continue;
    }

    // liste
    if (RE_LIST.test(line)) {
      const items = [];
      while (i < lines.length) {
        const m = RE_LIST.exec(lines[i]);
        // aynı seviyede madde <-> numaralı geçişi yeni liste başlatır
        if (m && items.length && m[1].length <= items[0].indent && /\d/.test(m[2]) !== items[0].ordered) break;
        if (m) {
          items.push({ indent: m[1].replace(/\t/g, '  ').length, ordered: /\d/.test(m[2]), text: m[3] });
          i++;
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
          items[items.length - 1].text += ` ${lines[i].trim()}`; // devam satırı
          i++;
        } else break;
      }
      blocks.push(renderList(items, key++));
      continue;
    }

    // paragraf
    const buf = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !RE_LIST.test(lines[i]) &&
      !RE_HEADING.test(lines[i]) &&
      !/^\s*(```|>)/.test(lines[i]) &&
      !RE_HR.test(lines[i])
    ) {
      buf.push(lines[i++]);
    }
    const parts = [];
    buf.forEach((l, j) => {
      if (j) parts.push(h('br', { key: `br${j}` }));
      parts.push(...inline(l.trim()));
    });
    blocks.push(h('p', { key: key++ }, parts));
  }
  return blocks;
}

function Markdown({ text, className = '' }) {
  return h('div', { className: `ca-markdown ${className}` }, renderMarkdown(text));
}

module.exports = { Markdown, renderMarkdown };
