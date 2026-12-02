// Mailspring veritabanından thread/mesaj verisini Claude'a gönderilecek düz metne çevirir.
const {
  DatabaseStore,
  Message,
  Thread,
  AccountStore,
  CategoryStore,
  QuotedHTMLTransformer,
} = require('mailspring-exports');

const MAX_MSG_CHARS = 8000;
const MAX_THREAD_CHARS = 60000;

function htmlToText(html) {
  if (!html) return '';
  let cleaned = html;
  try {
    cleaned = QuotedHTMLTransformer.removeQuotedHTML(html);
  } catch (e) {
    // alıntı temizleme başarısızsa ham HTML ile devam et
  }
  const doc = new DOMParser().parseFromString(cleaned, 'text/html');
  doc.querySelectorAll('style, script, head').forEach(n => n.remove());
  doc.querySelectorAll('br').forEach(n => n.replaceWith('\n'));
  doc.querySelectorAll('p, div, li, tr, h1, h2, h3, h4').forEach(n => n.append('\n'));
  return (doc.body.textContent || '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function contact(c) {
  if (!c) return '';
  return c.name && c.name !== c.email ? `${c.name} <${c.email}>` : c.email;
}

function fmtDate(d) {
  if (!d) return '';
  const date = d instanceof Date ? d : new Date(d);
  return date.toLocaleString('tr-TR');
}

async function loadMessages(thread) {
  const messages = await DatabaseStore.findAll(Message, { threadId: thread.id })
    .include(Message.attributes.body)
    .order(Message.attributes.date.ascending());
  return messages.filter(m => !m.isHidden());
}

async function threadAsText(thread) {
  const account = AccountStore.accountForId(thread.accountId);
  const messages = await loadMessages(thread);
  const parts = [
    `KONU: ${thread.subject || '(konu yok)'}`,
    `HESAP (kullanıcı): ${account ? account.emailAddress : ''}`,
    `MESAJ SAYISI: ${messages.length}`,
    '',
  ];
  for (const m of messages) {
    let body = htmlToText(m.body);
    if (body.length > MAX_MSG_CHARS) body = body.slice(0, MAX_MSG_CHARS) + '\n[...kısaltıldı]';
    const files = (m.files || []).map(f => f.filename).filter(Boolean);
    parts.push(
      '-----',
      `Kimden: ${(m.from || []).map(contact).join(', ')}`,
      `Kime: ${(m.to || []).map(contact).join(', ')}`,
      m.cc && m.cc.length ? `Cc: ${m.cc.map(contact).join(', ')}` : null,
      `Tarih: ${fmtDate(m.date)}`,
      files.length ? `Ekler: ${files.join(', ')}` : null,
      '',
      body,
      ''
    );
  }
  let text = parts.filter(p => p !== null).join('\n');
  if (text.length > MAX_THREAD_CHARS) {
    // en yeni mesajlar daha önemli: baştan kırp
    text = '[...eski mesajlar kısaltıldı]\n' + text.slice(text.length - MAX_THREAD_CHARS);
  }
  return { text, messages };
}

function threadMeta(thread) {
  const account = AccountStore.accountForId(thread.accountId);
  const cats = [...(thread.folders || []), ...(thread.labels || [])]
    .map(c => c.displayName || c.role)
    .filter(Boolean);
  return {
    id: thread.id,
    account: account ? account.emailAddress : '',
    subject: thread.subject || '',
    participants: (thread.participants || []).slice(0, 5).map(contact),
    snippet: (thread.snippet || '').slice(0, 300),
    date: fmtDate(thread.lastMessageReceivedTimestamp || thread.lastMessageSentTimestamp),
    unread: !!thread.unread,
    starred: !!thread.starred,
    hasAttachments: (thread.attachmentCount || 0) > 0,
    categories: cats,
  };
}

function searchContext() {
  const accounts = AccountStore.accounts().map(a => a.emailAddress);
  const labels = new Set();
  for (const a of AccountStore.accounts()) {
    for (const c of CategoryStore.userCategories(a)) labels.add(c.displayName);
  }
  return { accounts, labels: [...labels].slice(0, 150) };
}

async function refreshThreads(threads) {
  return DatabaseStore.modelify(
    Thread,
    threads.map(t => t.id)
  );
}

module.exports = { threadAsText, threadMeta, searchContext, refreshThreads, htmlToText };
